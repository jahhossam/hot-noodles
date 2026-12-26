-- Durable Creator Library staging-object cleanup queue.
-- Gateway cancellation/expiry revokes browser TUS access immediately; a separate
-- exact-object cleanup worker removes the orphaned staging object asynchronously.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_creator_library_cleanup_worker') THEN
    CREATE ROLE private_media_creator_library_cleanup_worker NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
ALTER ROLE private_media_creator_library_cleanup_worker NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT private_media_creator_library_cleanup_worker TO authenticator;
GRANT USAGE ON SCHEMA storage, private_media, auth TO private_media_creator_library_cleanup_worker;
GRANT EXECUTE ON FUNCTION auth.jwt() TO private_media_creator_library_cleanup_worker;
GRANT EXECUTE ON FUNCTION storage.allow_only_operation(text) TO private_media_creator_library_cleanup_worker;
GRANT SELECT, DELETE ON TABLE storage.objects TO private_media_creator_library_cleanup_worker;
GRANT SELECT ON TABLE storage.buckets TO private_media_creator_library_cleanup_worker;
GRANT USAGE ON SCHEMA private_media TO private_media_creator_library_cleanup_worker;

-- Existing restrictive Storage policies are evaluated for every role. These
-- View Once helpers must remain callable and return false for this role.
GRANT EXECUTE ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  TO private_media_creator_library_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.view_once_cleanup_storage_delete_allows(text, text)
  TO private_media_creator_library_cleanup_worker;

CREATE TABLE private_media.creator_library_upload_cleanup_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  staging_bucket text NOT NULL CHECK (staging_bucket = 'creator-library-staging'),
  staging_object_key text NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  heartbeat_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (staging_object_key = creator_id::text || '/' || upload_session_id::text || '/source'),
  CHECK (
    (state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
    OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL)
  ),
  CHECK ((state = 'completed' AND completed_at IS NOT NULL)
      OR (state <> 'completed' AND completed_at IS NULL))
);

CREATE INDEX creator_library_upload_cleanup_ready_idx
  ON private_media.creator_library_upload_cleanup_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX creator_library_upload_cleanup_lease_idx
  ON private_media.creator_library_upload_cleanup_jobs (leased_until)
  WHERE state = 'processing';

ALTER TABLE private_media.creator_library_upload_cleanup_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_upload_cleanup_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY creator_library_upload_cleanup_gateway_select
  ON private_media.creator_library_upload_cleanup_jobs
  FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_upload_cleanup_gateway_insert
  ON private_media.creator_library_upload_cleanup_jobs
  FOR INSERT TO private_media_gateway
  WITH CHECK (state = 'queued' AND attempts = 0 AND lease_token IS NULL);
CREATE POLICY creator_library_upload_cleanup_worker_select
  ON private_media.creator_library_upload_cleanup_jobs
  FOR SELECT TO private_media_creator_library_cleanup_worker USING (true);
CREATE POLICY creator_library_upload_cleanup_worker_update
  ON private_media.creator_library_upload_cleanup_jobs
  FOR UPDATE TO private_media_creator_library_cleanup_worker USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE private_media.creator_library_upload_cleanup_jobs
  FROM PUBLIC, anon, authenticated, service_role,
       private_media_gateway, private_media_creator_library_cleanup_worker;
GRANT SELECT, INSERT ON TABLE private_media.creator_library_upload_cleanup_jobs TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_upload_cleanup_jobs
  TO private_media_creator_library_cleanup_worker;
GRANT UPDATE (state, attempts, available_at, lease_token, leased_until,
              heartbeat_at, last_error_code, updated_at, completed_at)
  ON TABLE private_media.creator_library_upload_cleanup_jobs
  TO private_media_creator_library_cleanup_worker;

CREATE OR REPLACE FUNCTION private_media.creator_library_cleanup_storage_delete_allows(
  p_bucket_id text,
  p_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(
    auth.jwt() ->> 'storage_operation' = 'delete'
    AND p_bucket_id = 'creator-library-staging'
    AND p_bucket_id = auth.jwt() ->> 'storage_bucket'
    AND p_name = auth.jwt() ->> 'storage_object_key'
    AND EXISTS (
      SELECT 1
      FROM private_media.creator_library_upload_cleanup_jobs AS j
      JOIN private_media.creator_library_upload_sessions AS s
        ON s.id = j.upload_session_id
      WHERE j.id::text = auth.jwt() ->> 'creator_library_cleanup_job_id'
        AND j.upload_session_id::text = auth.jwt() ->> 'creator_library_upload_session_id'
        AND j.creator_id::text = auth.jwt() ->> 'creator_id'
        AND j.staging_bucket = p_bucket_id
        AND j.staging_object_key = p_name
        AND j.state = 'processing'
        AND j.lease_token::text = auth.jwt() ->> 'creator_library_cleanup_lease_token'
        AND j.leased_until > statement_timestamp()
        AND s.creator_id = j.creator_id
        AND s.staging_bucket = j.staging_bucket
        AND s.staging_object_key = j.staging_object_key
        AND s.state IN ('cancelled', 'expired')
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_cleanup_storage_delete_allows(text, text)
  FROM PUBLIC, anon, authenticated, service_role,
       private_media_gateway, private_media_creator_library_worker,
       private_media_creator_library_storage_worker;
-- Safe for policy evaluation: only a live server-signed job+lease capability
-- for one cancelled/expired session and its exact staging object returns true.
GRANT EXECUTE ON FUNCTION private_media.creator_library_cleanup_storage_delete_allows(text, text)
  TO PUBLIC;

DROP POLICY IF EXISTS creator_library_cleanup_worker_bucket_select ON storage.buckets;
CREATE POLICY creator_library_cleanup_worker_bucket_select
  ON storage.buckets FOR SELECT TO private_media_creator_library_cleanup_worker
  USING (id = 'creator-library-staging');

DROP POLICY IF EXISTS creator_library_cleanup_worker_bucket_select_guard ON storage.buckets;
CREATE POLICY creator_library_cleanup_worker_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_creator_library_cleanup_worker
  USING (id = 'creator-library-staging');

-- Supabase Storage DELETE first reads the target object. The worker's
-- SELECT is therefore available only for the same exact live delete lease.
DROP POLICY IF EXISTS creator_library_cleanup_worker_select_for_delete ON storage.objects;
CREATE POLICY creator_library_cleanup_worker_select_for_delete
  ON storage.objects FOR SELECT TO private_media_creator_library_cleanup_worker
  USING (
    storage.allow_only_operation('storage.object.delete')
    AND private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
  );

DROP POLICY IF EXISTS creator_library_cleanup_worker_select_guard ON storage.objects;
CREATE POLICY creator_library_cleanup_worker_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_creator_library_cleanup_worker
  USING (
    storage.allow_only_operation('storage.object.delete')
    AND private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
  );

-- Extend the TUS SELECT guard so it permits only this cleanup worker's
-- exact leased object during a Storage DELETE operation.
DROP POLICY IF EXISTS creator_library_tus_select_guard ON storage.objects;
CREATE POLICY creator_library_tus_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_storage_worker'
        THEN private_media.creator_library_storage_worker_allows(bucket_id, name)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_cleanup_worker'
        THEN private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_cleanup_worker_delete_exact ON storage.objects;
CREATE POLICY creator_library_cleanup_worker_delete_exact
  ON storage.objects FOR DELETE TO private_media_creator_library_cleanup_worker
  USING (
    storage.allow_any_operation(ARRAY['storage.object.delete'])
    AND private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
  );

-- Extend the existing restrictive DELETE guard without widening browser access.
DROP POLICY IF EXISTS creator_library_tus_delete_guard ON storage.objects;
CREATE POLICY creator_library_tus_delete_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, '{}'::jsonb)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_cleanup_worker'
        THEN private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
      ELSE false
    END
  );

COMMENT ON TABLE private_media.creator_library_upload_cleanup_jobs IS
  'Lease-fenced exact-object deletion jobs for cancelled or expired Creator Library staging uploads.';
