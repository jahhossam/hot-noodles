-- Durable View Once processing jobs with a separate worker database role.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_worker') THEN
    CREATE ROLE private_media_worker NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$roles$;
ALTER ROLE private_media_worker NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT USAGE ON SCHEMA private_media TO private_media_worker;

CREATE TABLE private_media.view_once_processing_jobs (
  id uuid PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.view_once_upload_sessions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  heartbeat_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (
    (state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
    OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL)
  )
);

CREATE INDEX view_once_processing_jobs_ready_idx
  ON private_media.view_once_processing_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX view_once_processing_jobs_lease_idx
  ON private_media.view_once_processing_jobs (leased_until)
  WHERE state = 'processing';

ALTER TABLE private_media.view_once_processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_processing_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY view_once_jobs_gateway_insert
  ON private_media.view_once_processing_jobs
  FOR INSERT TO private_media_gateway
  WITH CHECK (state = 'queued' AND attempts = 0 AND lease_token IS NULL);
CREATE POLICY view_once_jobs_worker_select
  ON private_media.view_once_processing_jobs
  FOR SELECT TO private_media_worker USING (true);
CREATE POLICY view_once_jobs_worker_update
  ON private_media.view_once_processing_jobs
  FOR UPDATE TO private_media_worker USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE private_media.view_once_processing_jobs
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_worker;
GRANT INSERT ON TABLE private_media.view_once_processing_jobs TO private_media_gateway;
GRANT SELECT, UPDATE ON TABLE private_media.view_once_processing_jobs TO private_media_worker;
\n-- Upload-session processing state is defined in the next migration:\n-- supabase/migrations/20261224143000_view_once_processed_state.sql\n