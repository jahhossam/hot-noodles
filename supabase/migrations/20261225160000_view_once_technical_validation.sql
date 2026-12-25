-- Independent technical validation stage after processing and before moderation.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_validator') THEN
    CREATE ROLE private_media_validator NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$roles$;
ALTER ROLE private_media_validator NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT USAGE ON SCHEMA private_media TO private_media_validator;

ALTER TABLE private_media.view_once_upload_sessions
  ADD COLUMN validated_at timestamptz,
  ADD COLUMN validation_profile text,
  ADD COLUMN validation_manifest_sha256 text
    CHECK (validation_manifest_sha256 IS NULL OR validation_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN validation_job_id uuid,
  ADD COLUMN validation_lease_token uuid;

ALTER TABLE private_media.view_once_upload_sessions
  ADD CONSTRAINT view_once_validation_evidence_check CHECK (
    (state <> 'validated' OR
      (validated_at IS NOT NULL AND validation_profile IS NOT NULL AND
       validation_profile = 'hn-view-once-v1' AND validation_manifest_sha256 IS NOT NULL AND
       validation_job_id IS NOT NULL))
    AND (validation_lease_token IS NULL OR state = 'processed')
  );

CREATE TABLE private_media.view_once_validation_jobs (
  id uuid PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.view_once_upload_sessions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  lease_token uuid,
  leased_until timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  completed_at timestamptz,
  CHECK ((state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
      OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL))
);
CREATE INDEX view_once_validation_jobs_ready_idx
  ON private_media.view_once_validation_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX view_once_validation_jobs_lease_idx
  ON private_media.view_once_validation_jobs (leased_until)
  WHERE state = 'processing';

ALTER TABLE private_media.view_once_validation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_validation_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY view_once_validation_jobs_processor_insert
  ON private_media.view_once_validation_jobs FOR INSERT TO private_media_worker
  WITH CHECK (state = 'queued' AND attempts = 0 AND lease_token IS NULL);
CREATE POLICY view_once_validation_jobs_validator_select
  ON private_media.view_once_validation_jobs FOR SELECT TO private_media_validator USING (true);
CREATE POLICY view_once_validation_jobs_validator_update
  ON private_media.view_once_validation_jobs FOR UPDATE TO private_media_validator USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE private_media.view_once_validation_jobs
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator;
GRANT INSERT ON TABLE private_media.view_once_validation_jobs TO private_media_worker;
GRANT SELECT ON TABLE private_media.view_once_validation_jobs TO private_media_validator;
GRANT UPDATE (state, attempts, available_at, lease_token, leased_until, last_error_code, updated_at, completed_at)
  ON TABLE private_media.view_once_validation_jobs TO private_media_validator;

CREATE POLICY view_once_upload_sessions_validator_select
  ON private_media.view_once_upload_sessions FOR SELECT TO private_media_validator
  USING (state IN ('processed', 'validated') AND EXISTS (
    SELECT 1 FROM private_media.view_once_validation_jobs j
    WHERE j.upload_session_id = view_once_upload_sessions.id AND j.state = 'processing'
  ));
CREATE POLICY view_once_upload_sessions_validator_update
  ON private_media.view_once_upload_sessions FOR UPDATE TO private_media_validator
  USING (state = 'processed' AND EXISTS (
    SELECT 1 FROM private_media.view_once_validation_jobs j
    WHERE j.upload_session_id = view_once_upload_sessions.id AND j.state = 'processing'
  ))
  WITH CHECK (state = 'validated' AND EXISTS (
    SELECT 1 FROM private_media.view_once_validation_jobs j
    WHERE j.upload_session_id = view_once_upload_sessions.id AND j.state = 'processing'
  ));
GRANT SELECT (
  id, owner_id, state, expires_at, rights_attested_at, rights_attested_by,
  processed_object_key, poster_object_key, processed_size, processed_sha256,
  poster_size, poster_sha256, processed_duration_ms, validation_job_id
) ON private_media.view_once_upload_sessions TO private_media_validator;
GRANT UPDATE (
  state, validated_at, validation_profile, validation_manifest_sha256,
  validation_job_id, validation_lease_token, updated_at
) ON private_media.view_once_upload_sessions TO private_media_validator;

CREATE FUNCTION private_media.enforce_view_once_technical_validation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF NEW.state = 'validated' AND OLD.state IS DISTINCT FROM 'validated' THEN
    IF OLD.state <> 'processed' OR current_user <> 'private_media_validator' OR
       NEW.moderation_status IS DISTINCT FROM 'pending_review' OR
       NEW.moderation_reviewed_at IS NOT NULL OR NEW.moderation_reviewed_by IS NOT NULL OR
       NEW.validation_job_id IS NULL OR NEW.validation_lease_token IS NULL OR
       NEW.validated_at IS NOT NULL OR
       NEW.validation_profile IS DISTINCT FROM 'hn-view-once-v1' OR
       NEW.validation_manifest_sha256 IS NULL OR
       NEW.rights_attested_by IS DISTINCT FROM NEW.owner_id OR
       NEW.rights_attested_at IS NULL OR
       NEW.expires_at <= statement_timestamp() OR
       NOT EXISTS (
         SELECT 1 FROM private_media.view_once_validation_jobs j
         WHERE j.id = NEW.validation_job_id
           AND j.upload_session_id = NEW.id
           AND j.state = 'processing'
           AND j.lease_token = NEW.validation_lease_token
           AND j.leased_until > statement_timestamp()
       ) THEN
      RAISE EXCEPTION 'View Once technical validation lease or evidence is invalid'
        USING ERRCODE = '23514';
    END IF;
    NEW.validated_at := statement_timestamp();
    NEW.validation_lease_token := NULL;
  ELSIF OLD.state = 'validated' AND (
      NEW.validated_at IS DISTINCT FROM OLD.validated_at OR
      NEW.validation_profile IS DISTINCT FROM OLD.validation_profile OR
      NEW.validation_manifest_sha256 IS DISTINCT FROM OLD.validation_manifest_sha256 OR
      NEW.validation_job_id IS DISTINCT FROM OLD.validation_job_id
  ) THEN
    RAISE EXCEPTION 'View Once technical validation evidence is immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.enforce_view_once_technical_validation()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator;
CREATE TRIGGER view_once_technical_validation_guard
  BEFORE UPDATE ON private_media.view_once_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.enforce_view_once_technical_validation();

COMMENT ON TABLE private_media.view_once_validation_jobs IS
  'Independent technical validation queue; distinct from media processing and human moderation.';
COMMENT ON COLUMN private_media.view_once_upload_sessions.validation_manifest_sha256 IS
  'SHA-256 of canonical validator evidence for the processed rendition and poster.';
