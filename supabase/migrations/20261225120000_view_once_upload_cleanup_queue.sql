-- Dedicated durable cleanup queue for abandoned View Once staging uploads.
-- This queue is intentionally independent of upload-session/account foreign keys
-- and the media-processing queue. Jobs retain only immutable server-generated keys.

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_cleanup_worker') THEN
    CREATE ROLE private_media_cleanup_worker NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$roles$;
ALTER ROLE private_media_cleanup_worker NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT USAGE ON SCHEMA private_media TO private_media_cleanup_worker;

CREATE TABLE private_media.view_once_upload_cleanup_jobs (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  upload_session_id uuid NOT NULL UNIQUE,
  bucket_id text NOT NULL DEFAULT 'private-media' CHECK (bucket_id = 'private-media'),
  staging_object_key text NOT NULL CHECK (
    staging_object_key LIKE 'staging/view-once/%'
    AND left(staging_object_key, 1) <> '/'
    AND staging_object_key !~ '(^|/)\.\.?(/|$)'
  ),
  cover_staging_object_key text CHECK (
    cover_staging_object_key IS NULL OR (
      cover_staging_object_key LIKE 'staging/view-once-covers/%'
      AND left(cover_staging_object_key, 1) <> '/'
      AND cover_staging_object_key !~ '(^|/)\.\.?(/|$)'
    )
  ),
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  lease_token uuid,
  leased_until timestamptz,
  heartbeat_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z0-9_]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  completed_at timestamptz,
  CHECK (
    (state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
    OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL)
  )
);

CREATE INDEX view_once_upload_cleanup_ready_idx
  ON private_media.view_once_upload_cleanup_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX view_once_upload_cleanup_lease_idx
  ON private_media.view_once_upload_cleanup_jobs (leased_until)
  WHERE state = 'processing';

ALTER TABLE private_media.view_once_upload_cleanup_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_upload_cleanup_jobs FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private_media.view_once_upload_cleanup_jobs
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_cleanup_worker;
-- All queue operations go through narrowly-scoped SECURITY DEFINER functions.
-- The cleanup worker cannot directly read or mutate queue rows.

CREATE OR REPLACE FUNCTION private_media.enqueue_expired_view_once_upload_cleanup(
  p_now timestamptz,
  p_batch_size integer
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  v_session record;
  v_count integer := 0;
BEGIN
  IF p_now IS NULL OR p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 500 THEN
    RAISE EXCEPTION 'invalid_cleanup_batch';
  END IF;

  FOR v_session IN
    SELECT s.id, s.staging_object_key, s.cover_staging_object_key
    FROM private_media.view_once_upload_sessions AS s
    WHERE s.expires_at <= p_now
      AND s.state IN ('created', 'receiving', 'uploaded')
    ORDER BY s.expires_at, s.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE private_media.view_once_upload_sessions
    SET state = 'expired', updated_at = p_now
    WHERE id = v_session.id
      AND state IN ('created', 'receiving', 'uploaded');

    IF FOUND THEN
      INSERT INTO private_media.view_once_upload_cleanup_jobs
        (upload_session_id, bucket_id, staging_object_key, cover_staging_object_key,
         state, attempts, available_at, created_at, updated_at)
      VALUES
        (v_session.id, 'private-media', v_session.staging_object_key,
         v_session.cover_staging_object_key, 'queued', 0, p_now, p_now, p_now)
      ON CONFLICT (upload_session_id) DO NOTHING;
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END
$function$;

CREATE OR REPLACE FUNCTION private_media.claim_view_once_upload_cleanup(
  p_now timestamptz,
  p_lease_ms integer
) RETURNS TABLE (
  id uuid,
  upload_session_id uuid,
  bucket_id text,
  staging_object_key text,
  cover_staging_object_key text,
  lease_token uuid,
  leased_until timestamptz,
  attempts integer,
  max_attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  v_job_id uuid;
  v_token uuid;
BEGIN
  IF p_now IS NULL OR p_lease_ms IS NULL OR p_lease_ms < 15000 OR p_lease_ms > 600000 THEN
    RAISE EXCEPTION 'invalid_cleanup_lease';
  END IF;

  UPDATE private_media.view_once_upload_cleanup_jobs AS j
  SET state = 'dead', lease_token = NULL, leased_until = NULL,
      last_error_code = COALESCE(j.last_error_code, 'lease_exhausted'), updated_at = p_now
  WHERE j.state = 'processing' AND j.leased_until <= p_now
    AND j.attempts >= j.max_attempts;

  SELECT j.id INTO v_job_id
  FROM private_media.view_once_upload_cleanup_jobs AS j
  WHERE j.attempts < j.max_attempts
    AND ((j.state = 'queued' AND j.available_at <= p_now)
      OR (j.state = 'processing' AND j.leased_until <= p_now))
  ORDER BY j.available_at, j.created_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_job_id IS NULL THEN
    RETURN;
  END IF;

  v_token := pg_catalog.gen_random_uuid();
  RETURN QUERY
  UPDATE private_media.view_once_upload_cleanup_jobs AS j
  SET state = 'processing', attempts = j.attempts + 1,
      lease_token = v_token,
      leased_until = p_now + (p_lease_ms * interval '1 millisecond'),
      heartbeat_at = p_now, updated_at = p_now
  WHERE j.id = v_job_id
  RETURNING j.id, j.upload_session_id, j.bucket_id, j.staging_object_key,
            j.cover_staging_object_key, j.lease_token, j.leased_until,
            j.attempts, j.max_attempts;
END
$function$;

CREATE OR REPLACE FUNCTION private_media.heartbeat_view_once_upload_cleanup(
  p_job_id uuid,
  p_lease_token uuid,
  p_now timestamptz,
  p_lease_ms integer
) RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  v_until timestamptz;
BEGIN
  IF p_now IS NULL OR p_lease_ms IS NULL OR p_lease_ms < 15000 OR p_lease_ms > 600000 THEN
    RAISE EXCEPTION 'invalid_cleanup_lease';
  END IF;
  UPDATE private_media.view_once_upload_cleanup_jobs
  SET heartbeat_at = p_now,
      leased_until = p_now + (p_lease_ms * interval '1 millisecond'),
      updated_at = p_now
  WHERE id = p_job_id AND state = 'processing'
    AND lease_token = p_lease_token AND leased_until > p_now
  RETURNING leased_until INTO v_until;
  RETURN v_until;
END
$function$;

CREATE OR REPLACE FUNCTION private_media.complete_view_once_upload_cleanup(
  p_job_id uuid,
  p_lease_token uuid,
  p_now timestamptz
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF p_now IS NULL THEN RAISE EXCEPTION 'invalid_cleanup_timestamp'; END IF;
  UPDATE private_media.view_once_upload_cleanup_jobs
  SET state = 'completed', lease_token = NULL, leased_until = NULL,
      completed_at = p_now, updated_at = p_now
  WHERE id = p_job_id AND state = 'processing'
    AND lease_token = p_lease_token AND leased_until > p_now;
  RETURN FOUND;
END
$function$;

CREATE OR REPLACE FUNCTION private_media.fail_view_once_upload_cleanup(
  p_job_id uuid,
  p_lease_token uuid,
  p_now timestamptz,
  p_error_code text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  v_state text;
BEGIN
  IF p_now IS NULL OR p_error_code IS NULL OR p_error_code !~ '^[a-z0-9_]{1,64}$' THEN
    RAISE EXCEPTION 'invalid_cleanup_failure';
  END IF;
  UPDATE private_media.view_once_upload_cleanup_jobs
  SET state = CASE WHEN attempts >= max_attempts OR left(p_error_code, 10) = 'permanent_' THEN 'dead' ELSE 'queued' END,
      available_at = CASE WHEN attempts >= max_attempts OR left(p_error_code, 10) = 'permanent_' THEN available_at
        ELSE p_now + LEAST(300, pg_catalog.power(2, GREATEST(attempts - 1, 0))) * interval '1 second' END,
      lease_token = NULL, leased_until = NULL,
      last_error_code = p_error_code, updated_at = p_now
  WHERE id = p_job_id AND state = 'processing'
    AND lease_token = p_lease_token AND leased_until > p_now
  RETURNING state INTO v_state;
  RETURN v_state;
END
$function$;

REVOKE ALL ON FUNCTION private_media.enqueue_expired_view_once_upload_cleanup(timestamptz, integer)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_worker;
REVOKE ALL ON FUNCTION private_media.claim_view_once_upload_cleanup(timestamptz, integer)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_worker;
REVOKE ALL ON FUNCTION private_media.heartbeat_view_once_upload_cleanup(uuid, uuid, timestamptz, integer)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_worker;
REVOKE ALL ON FUNCTION private_media.complete_view_once_upload_cleanup(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_worker;
REVOKE ALL ON FUNCTION private_media.fail_view_once_upload_cleanup(uuid, uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_worker;

GRANT EXECUTE ON FUNCTION private_media.enqueue_expired_view_once_upload_cleanup(timestamptz, integer)
  TO private_media_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.claim_view_once_upload_cleanup(timestamptz, integer)
  TO private_media_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.heartbeat_view_once_upload_cleanup(uuid, uuid, timestamptz, integer)
  TO private_media_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.complete_view_once_upload_cleanup(uuid, uuid, timestamptz)
  TO private_media_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.fail_view_once_upload_cleanup(uuid, uuid, timestamptz, text)
  TO private_media_cleanup_worker;
