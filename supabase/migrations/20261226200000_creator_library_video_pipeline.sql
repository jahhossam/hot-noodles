-- Durable Creator Library upload, processing and catalogue records.
-- This is branch-only schema work. It does not create Storage buckets or apply
-- policies to the hosted project. Final media references the canonical
-- public.media_objects registry; this is not a parallel object registry.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_creator_library_worker') THEN
    CREATE ROLE private_media_creator_library_worker NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
ALTER ROLE private_media_creator_library_worker NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT USAGE ON SCHEMA private_media TO private_media_creator_library_worker;

CREATE TABLE private_media.creator_library_upload_sessions (
  id uuid PRIMARY KEY,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  staging_bucket text NOT NULL DEFAULT 'creator-library-staging'
    CHECK (staging_bucket = 'creator-library-staging'),
  staging_object_key text NOT NULL,
  expected_content_type text NOT NULL
    CHECK (expected_content_type LIKE 'video/%'),
  expected_size_bytes bigint NOT NULL CHECK (expected_size_bytes > 0),
  expected_sha256 text CHECK (
    expected_sha256 IS NULL OR expected_sha256 ~ '^[0-9a-f]{64}
    CHECK (state IN (
      'created', 'uploading', 'uploaded', 'processing',
      'processed', 'rejected', 'cancelled', 'expired'
    )),
  expires_at timestamptz NOT NULL,
  failure_code text CHECK (failure_code IS NULL OR length(failure_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  uploaded_at timestamptz,
  processed_at timestamptz,
  CHECK (created_by = creator_id),
  CHECK (expires_at > created_at),
  CHECK (staging_object_key LIKE creator_id::text || '/' || id::text || '/%'),
  CHECK ((state IN ('uploaded', 'processing', 'processed') AND uploaded_at IS NOT NULL)
      OR (state NOT IN ('uploaded', 'processing', 'processed'))),
  CHECK ((state = 'processed' AND processed_at IS NOT NULL)
      OR (state <> 'processed' AND processed_at IS NULL))
);

CREATE UNIQUE INDEX creator_library_upload_sessions_staging_key_idx
  ON private_media.creator_library_upload_sessions (staging_bucket, staging_object_key);
CREATE INDEX creator_library_upload_sessions_creator_idx
  ON private_media.creator_library_upload_sessions (creator_id, created_at DESC);
CREATE INDEX creator_library_upload_sessions_expiry_idx
  ON private_media.creator_library_upload_sessions (expires_at)
  WHERE state IN ('created', 'uploading', 'uploaded');


CREATE OR REPLACE FUNCTION private_media.guard_creator_library_upload_session_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.staging_bucket IS DISTINCT FROM OLD.staging_bucket
     OR NEW.staging_object_key IS DISTINCT FROM OLD.staging_object_key
     OR NEW.expected_content_type IS DISTINCT FROM OLD.expected_content_type
     OR NEW.expected_size_bytes IS DISTINCT FROM OLD.expected_size_bytes
     OR NEW.expected_sha256 IS DISTINCT FROM OLD.expected_sha256
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Creator Library upload identity and expected object metadata are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.uploaded_sha256 IS DISTINCT FROM OLD.uploaded_sha256 AND NOT (
       OLD.state IN ('created', 'uploading')
       AND NEW.state = 'uploaded'
       AND NEW.uploaded_sha256 IS NOT NULL
       AND (NEW.expected_sha256 IS NULL OR NEW.expected_sha256 = NEW.uploaded_sha256)
  ) THEN
    RAISE EXCEPTION 'Verified upload checksum can only be recorded during upload completion'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.state = 'uploaded' AND NEW.uploaded_sha256 IS NULL THEN
    RAISE EXCEPTION 'A completed Creator Library upload must have a verified SHA-256 digest'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'created' AND NEW.state IN ('uploading', 'uploaded', 'cancelled', 'expired'))
    OR (OLD.state = 'uploading' AND NEW.state IN ('uploaded', 'cancelled', 'expired'))
    OR (OLD.state = 'uploaded' AND NEW.state IN ('processing', 'rejected', 'cancelled', 'expired'))
    OR (OLD.state = 'processing' AND NEW.state IN ('processed', 'rejected'))
  ) THEN
    RAISE EXCEPTION 'Invalid Creator Library upload session state transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_upload_session_transition()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
DROP TRIGGER IF EXISTS creator_library_upload_session_transition_guard
  ON private_media.creator_library_upload_sessions;
CREATE TRIGGER creator_library_upload_session_transition_guard
  BEFORE UPDATE ON private_media.creator_library_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_upload_session_transition();

CREATE TABLE private_media.creator_library_processing_jobs (
  id uuid PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  heartbeat_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (
    (state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
    OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL)
  ),
  CHECK ((state = 'completed' AND completed_at IS NOT NULL)
      OR (state <> 'completed' AND completed_at IS NULL))
);

CREATE INDEX creator_library_processing_jobs_ready_idx
  ON private_media.creator_library_processing_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX creator_library_processing_jobs_lease_idx
  ON private_media.creator_library_processing_jobs (leased_until)
  WHERE state = 'processing';

CREATE TABLE private_media.creator_library_assets (
  id uuid PRIMARY KEY,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE RESTRICT,
  video_media_id uuid NOT NULL UNIQUE
    REFERENCES public.media_objects(id) ON DELETE RESTRICT,
  poster_media_id uuid UNIQUE
    REFERENCES public.media_objects(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
  duration_seconds numeric(10,3) NOT NULL CHECK (duration_seconds > 0),
  lifecycle text NOT NULL DEFAULT 'draft'
    CHECK (lifecycle IN ('draft', 'pending_review', 'published', 'rejected', 'archived', 'removed')),
  downloads_enabled boolean NOT NULL DEFAULT false,
  rights_attested_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  rights_attested_at timestamptz,
  moderation_status text NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('pending', 'approved', 'rejected')),
  moderation_reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  moderation_reviewed_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CHECK ((rights_attested_by IS NULL AND rights_attested_at IS NULL)
      OR (rights_attested_by = creator_id AND rights_attested_at IS NOT NULL)),
  CHECK ((moderation_status = 'pending' AND moderation_reviewed_by IS NULL AND moderation_reviewed_at IS NULL)
      OR (moderation_status <> 'pending' AND moderation_reviewed_by IS NOT NULL AND moderation_reviewed_at IS NOT NULL)),
  CHECK ((lifecycle = 'published' AND published_at IS NOT NULL)
      OR (lifecycle <> 'published' AND published_at IS NULL)),
  CHECK ((lifecycle = 'removed' AND removed_at IS NOT NULL)
      OR (lifecycle <> 'removed' AND removed_at IS NULL))
);

CREATE INDEX creator_library_assets_creator_lifecycle_idx
  ON private_media.creator_library_assets (creator_id, lifecycle, created_at DESC);
CREATE INDEX creator_library_assets_published_idx
  ON private_media.creator_library_assets (creator_id, published_at DESC)
  WHERE lifecycle = 'published';

-- Enforce that a catalogue row can only point at ready media owned by the
-- same creator and stored in the dedicated private final-media bucket.
CREATE OR REPLACE FUNCTION private_media.guard_creator_library_asset_media()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private_media
AS $function$
DECLARE
  video_owner uuid;
  video_bucket text;
  video_provider text;
  video_connection uuid;
  video_status text;
  video_mime text;
  poster_owner uuid;
  poster_bucket text;
  poster_provider text;
  poster_connection uuid;
  poster_status text;
  poster_mime text;
BEGIN
  SELECT owner_id, bucket_name, storage_provider, storage_connection_id, status, mime_type
    INTO video_owner, video_bucket, video_provider, video_connection, video_status, video_mime
  FROM public.media_objects WHERE id = NEW.video_media_id;
  IF NOT FOUND OR video_owner <> NEW.creator_id OR video_bucket <> 'creator-library-private'
     OR video_provider <> 'supabase' OR video_connection IS NOT NULL
     OR video_status <> 'ready' OR video_mime <> 'video/mp4' THEN
    RAISE EXCEPTION 'Creator Library video must reference ready creator-owned private MP4 media'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.poster_media_id IS NOT NULL THEN
    SELECT owner_id, bucket_name, storage_provider, storage_connection_id, status, mime_type
      INTO poster_owner, poster_bucket, poster_provider, poster_connection, poster_status, poster_mime
    FROM public.media_objects WHERE id = NEW.poster_media_id;
    IF NOT FOUND OR poster_owner <> NEW.creator_id OR poster_bucket <> 'creator-library-private'
       OR poster_provider <> 'supabase' OR poster_connection IS NOT NULL
       OR poster_status <> 'ready' OR poster_mime NOT IN ('image/jpeg', 'image/webp', 'image/png') THEN
      RAISE EXCEPTION 'Creator Library poster must reference ready creator-owned private image media'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS creator_library_asset_media_guard ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_media_guard
  BEFORE INSERT OR UPDATE OF creator_id, video_media_id, poster_media_id
  ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_asset_media();

-- Ordinary gateway updates cannot publish or set a moderator decision.
-- Publication requires a later, separately-authorized database function.
CREATE OR REPLACE FUNCTION private_media.guard_creator_library_asset_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private_media
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.lifecycle <> 'draft' OR NEW.moderation_status <> 'pending'
       OR NEW.moderation_reviewed_by IS NOT NULL OR NEW.moderation_reviewed_at IS NOT NULL
       OR NEW.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'Creator Library assets must begin as unreviewed drafts'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
       OR NEW.moderation_reviewed_by IS DISTINCT FROM OLD.moderation_reviewed_by
       OR NEW.moderation_reviewed_at IS DISTINCT FROM OLD.moderation_reviewed_at
       OR NEW.published_at IS DISTINCT FROM OLD.published_at
       OR NEW.lifecycle IN ('published', 'rejected', 'removed') AND NEW.lifecycle IS DISTINCT FROM OLD.lifecycle THEN
      RAISE EXCEPTION 'Creator Library moderation and publication require the protected review function'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.lifecycle IS DISTINCT FROM OLD.lifecycle AND NOT (
         (OLD.lifecycle = 'draft' AND NEW.lifecycle = 'pending_review')
      OR (OLD.lifecycle IN ('draft', 'pending_review', 'published') AND NEW.lifecycle = 'archived')
    ) THEN
      RAISE EXCEPTION 'Creator Library lifecycle transition requires an allowed creator action or protected review function'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.upload_session_id IS DISTINCT FROM OLD.upload_session_id
       OR NEW.video_media_id IS DISTINCT FROM OLD.video_media_id
       OR NEW.poster_media_id IS DISTINCT FROM OLD.poster_media_id THEN
      RAISE EXCEPTION 'Creator Library asset ownership and media references are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_asset_media() FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
REVOKE ALL ON FUNCTION private_media.guard_creator_library_asset_lifecycle() FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;

DROP TRIGGER IF EXISTS creator_library_asset_lifecycle_guard ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_lifecycle_guard
  BEFORE INSERT OR UPDATE ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_asset_lifecycle();

ALTER TABLE private_media.creator_library_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_upload_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_processing_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_assets FORCE ROW LEVEL SECURITY;

CREATE POLICY creator_library_upload_sessions_gateway_select
  ON private_media.creator_library_upload_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_upload_sessions_gateway_insert
  ON private_media.creator_library_upload_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_upload_sessions_gateway_update
  ON private_media.creator_library_upload_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_upload_sessions_worker_select
  ON private_media.creator_library_upload_sessions FOR SELECT TO private_media_creator_library_worker USING (true);
CREATE POLICY creator_library_upload_sessions_worker_update
  ON private_media.creator_library_upload_sessions FOR UPDATE TO private_media_creator_library_worker
  USING (state IN ('uploaded', 'processing'))
  WITH CHECK (state IN ('processing', 'processed', 'rejected'));

CREATE POLICY creator_library_processing_jobs_gateway_insert
  ON private_media.creator_library_processing_jobs FOR INSERT TO private_media_gateway
  WITH CHECK (state = 'queued' AND attempts = 0 AND lease_token IS NULL);
CREATE POLICY creator_library_processing_jobs_worker_select
  ON private_media.creator_library_processing_jobs FOR SELECT TO private_media_creator_library_worker USING (true);
CREATE POLICY creator_library_processing_jobs_worker_update
  ON private_media.creator_library_processing_jobs FOR UPDATE TO private_media_creator_library_worker USING (true) WITH CHECK (true);

CREATE POLICY creator_library_assets_gateway_select
  ON private_media.creator_library_assets FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_assets_gateway_update
  ON private_media.creator_library_assets FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_assets_worker_insert
  ON private_media.creator_library_assets FOR INSERT TO private_media_creator_library_worker WITH CHECK (lifecycle = 'draft');

REVOKE ALL ON TABLE
  private_media.creator_library_upload_sessions,
  private_media.creator_library_processing_jobs,
  private_media.creator_library_assets
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;

GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_upload_sessions TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_upload_sessions TO private_media_creator_library_worker;
GRANT UPDATE (state, failure_code, updated_at, processed_at)
  ON TABLE private_media.creator_library_upload_sessions TO private_media_creator_library_worker;
GRANT INSERT ON TABLE private_media.creator_library_processing_jobs TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_processing_jobs TO private_media_creator_library_worker;
GRANT UPDATE (state, attempts, available_at, lease_token, leased_until, heartbeat_at,
              last_error_code, updated_at, completed_at)
  ON TABLE private_media.creator_library_processing_jobs TO private_media_creator_library_worker;
GRANT SELECT, UPDATE ON TABLE private_media.creator_library_assets TO private_media_gateway;
GRANT INSERT ON TABLE private_media.creator_library_assets TO private_media_creator_library_worker;

COMMENT ON TABLE private_media.creator_library_upload_sessions IS
  'Durable creator-owned TUS upload sessions for long-form Creator Library videos.';
COMMENT ON TABLE private_media.creator_library_processing_jobs IS
  'Lease-fenced Creator Library video processing jobs; separate from the View Once queue.';
COMMENT ON TABLE private_media.creator_library_assets IS
  'Creator Library catalogue metadata referencing canonical public.media_objects rows.';

  ),
  uploaded_sha256 text CHECK (
    uploaded_sha256 IS NULL OR uploaded_sha256 ~ '^[0-9a-f]{64}
    CHECK (state IN (
      'created', 'uploading', 'uploaded', 'processing',
      'processed', 'rejected', 'cancelled', 'expired'
    )),
  expires_at timestamptz NOT NULL,
  failure_code text CHECK (failure_code IS NULL OR length(failure_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  uploaded_at timestamptz,
  processed_at timestamptz,
  CHECK (created_by = creator_id),
  CHECK (expires_at > created_at),
  CHECK (staging_object_key LIKE creator_id::text || '/' || id::text || '/%'),
  CHECK ((state IN ('uploaded', 'processing', 'processed') AND uploaded_at IS NOT NULL)
      OR (state NOT IN ('uploaded', 'processing', 'processed'))),
  CHECK ((state = 'processed' AND processed_at IS NOT NULL)
      OR (state <> 'processed' AND processed_at IS NULL))
);

CREATE UNIQUE INDEX creator_library_upload_sessions_staging_key_idx
  ON private_media.creator_library_upload_sessions (staging_bucket, staging_object_key);
CREATE INDEX creator_library_upload_sessions_creator_idx
  ON private_media.creator_library_upload_sessions (creator_id, created_at DESC);
CREATE INDEX creator_library_upload_sessions_expiry_idx
  ON private_media.creator_library_upload_sessions (expires_at)
  WHERE state IN ('created', 'uploading', 'uploaded');


CREATE OR REPLACE FUNCTION private_media.guard_creator_library_upload_session_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.staging_bucket IS DISTINCT FROM OLD.staging_bucket
     OR NEW.staging_object_key IS DISTINCT FROM OLD.staging_object_key
     OR NEW.expected_content_type IS DISTINCT FROM OLD.expected_content_type
     OR NEW.expected_size_bytes IS DISTINCT FROM OLD.expected_size_bytes
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Creator Library upload identity and expected object metadata are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'created' AND NEW.state IN ('uploading', 'uploaded', 'cancelled', 'expired'))
    OR (OLD.state = 'uploading' AND NEW.state IN ('uploaded', 'cancelled', 'expired'))
    OR (OLD.state = 'uploaded' AND NEW.state IN ('processing', 'rejected', 'cancelled', 'expired'))
    OR (OLD.state = 'processing' AND NEW.state IN ('processed', 'rejected'))
  ) THEN
    RAISE EXCEPTION 'Invalid Creator Library upload session state transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_upload_session_transition()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
DROP TRIGGER IF EXISTS creator_library_upload_session_transition_guard
  ON private_media.creator_library_upload_sessions;
CREATE TRIGGER creator_library_upload_session_transition_guard
  BEFORE UPDATE ON private_media.creator_library_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_upload_session_transition();

CREATE TABLE private_media.creator_library_processing_jobs (
  id uuid PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  heartbeat_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (
    (state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
    OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL)
  ),
  CHECK ((state = 'completed' AND completed_at IS NOT NULL)
      OR (state <> 'completed' AND completed_at IS NULL))
);

CREATE INDEX creator_library_processing_jobs_ready_idx
  ON private_media.creator_library_processing_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX creator_library_processing_jobs_lease_idx
  ON private_media.creator_library_processing_jobs (leased_until)
  WHERE state = 'processing';

CREATE TABLE private_media.creator_library_assets (
  id uuid PRIMARY KEY,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE RESTRICT,
  video_media_id uuid NOT NULL UNIQUE
    REFERENCES public.media_objects(id) ON DELETE RESTRICT,
  poster_media_id uuid UNIQUE
    REFERENCES public.media_objects(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
  duration_seconds numeric(10,3) NOT NULL CHECK (duration_seconds > 0),
  lifecycle text NOT NULL DEFAULT 'draft'
    CHECK (lifecycle IN ('draft', 'pending_review', 'published', 'rejected', 'archived', 'removed')),
  downloads_enabled boolean NOT NULL DEFAULT false,
  rights_attested_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  rights_attested_at timestamptz,
  moderation_status text NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('pending', 'approved', 'rejected')),
  moderation_reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  moderation_reviewed_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CHECK ((rights_attested_by IS NULL AND rights_attested_at IS NULL)
      OR (rights_attested_by = creator_id AND rights_attested_at IS NOT NULL)),
  CHECK ((moderation_status = 'pending' AND moderation_reviewed_by IS NULL AND moderation_reviewed_at IS NULL)
      OR (moderation_status <> 'pending' AND moderation_reviewed_by IS NOT NULL AND moderation_reviewed_at IS NOT NULL)),
  CHECK ((lifecycle = 'published' AND published_at IS NOT NULL)
      OR (lifecycle <> 'published' AND published_at IS NULL)),
  CHECK ((lifecycle = 'removed' AND removed_at IS NOT NULL)
      OR (lifecycle <> 'removed' AND removed_at IS NULL))
);

CREATE INDEX creator_library_assets_creator_lifecycle_idx
  ON private_media.creator_library_assets (creator_id, lifecycle, created_at DESC);
CREATE INDEX creator_library_assets_published_idx
  ON private_media.creator_library_assets (creator_id, published_at DESC)
  WHERE lifecycle = 'published';

-- Enforce that a catalogue row can only point at ready media owned by the
-- same creator and stored in the dedicated private final-media bucket.
CREATE OR REPLACE FUNCTION private_media.guard_creator_library_asset_media()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private_media
AS $function$
DECLARE
  video_owner uuid;
  video_bucket text;
  video_provider text;
  video_connection uuid;
  video_status text;
  video_mime text;
  poster_owner uuid;
  poster_bucket text;
  poster_provider text;
  poster_connection uuid;
  poster_status text;
  poster_mime text;
BEGIN
  SELECT owner_id, bucket_name, storage_provider, storage_connection_id, status, mime_type
    INTO video_owner, video_bucket, video_provider, video_connection, video_status, video_mime
  FROM public.media_objects WHERE id = NEW.video_media_id;
  IF NOT FOUND OR video_owner <> NEW.creator_id OR video_bucket <> 'creator-library-private'
     OR video_provider <> 'supabase' OR video_connection IS NOT NULL
     OR video_status <> 'ready' OR video_mime <> 'video/mp4' THEN
    RAISE EXCEPTION 'Creator Library video must reference ready creator-owned private MP4 media'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.poster_media_id IS NOT NULL THEN
    SELECT owner_id, bucket_name, storage_provider, storage_connection_id, status, mime_type
      INTO poster_owner, poster_bucket, poster_provider, poster_connection, poster_status, poster_mime
    FROM public.media_objects WHERE id = NEW.poster_media_id;
    IF NOT FOUND OR poster_owner <> NEW.creator_id OR poster_bucket <> 'creator-library-private'
       OR poster_provider <> 'supabase' OR poster_connection IS NOT NULL
       OR poster_status <> 'ready' OR poster_mime NOT IN ('image/jpeg', 'image/webp', 'image/png') THEN
      RAISE EXCEPTION 'Creator Library poster must reference ready creator-owned private image media'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS creator_library_asset_media_guard ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_media_guard
  BEFORE INSERT OR UPDATE OF creator_id, video_media_id, poster_media_id
  ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_asset_media();

-- Ordinary gateway updates cannot publish or set a moderator decision.
-- Publication requires a later, separately-authorized database function.
CREATE OR REPLACE FUNCTION private_media.guard_creator_library_asset_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private_media
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.lifecycle <> 'draft' OR NEW.moderation_status <> 'pending'
       OR NEW.moderation_reviewed_by IS NOT NULL OR NEW.moderation_reviewed_at IS NOT NULL
       OR NEW.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'Creator Library assets must begin as unreviewed drafts'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
       OR NEW.moderation_reviewed_by IS DISTINCT FROM OLD.moderation_reviewed_by
       OR NEW.moderation_reviewed_at IS DISTINCT FROM OLD.moderation_reviewed_at
       OR NEW.published_at IS DISTINCT FROM OLD.published_at
       OR NEW.lifecycle IN ('published', 'rejected', 'removed') AND NEW.lifecycle IS DISTINCT FROM OLD.lifecycle THEN
      RAISE EXCEPTION 'Creator Library moderation and publication require the protected review function'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.lifecycle IS DISTINCT FROM OLD.lifecycle AND NOT (
         (OLD.lifecycle = 'draft' AND NEW.lifecycle = 'pending_review')
      OR (OLD.lifecycle IN ('draft', 'pending_review', 'published') AND NEW.lifecycle = 'archived')
    ) THEN
      RAISE EXCEPTION 'Creator Library lifecycle transition requires an allowed creator action or protected review function'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.upload_session_id IS DISTINCT FROM OLD.upload_session_id
       OR NEW.video_media_id IS DISTINCT FROM OLD.video_media_id
       OR NEW.poster_media_id IS DISTINCT FROM OLD.poster_media_id THEN
      RAISE EXCEPTION 'Creator Library asset ownership and media references are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_asset_media() FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
REVOKE ALL ON FUNCTION private_media.guard_creator_library_asset_lifecycle() FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;

DROP TRIGGER IF EXISTS creator_library_asset_lifecycle_guard ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_lifecycle_guard
  BEFORE INSERT OR UPDATE ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_asset_lifecycle();

ALTER TABLE private_media.creator_library_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_upload_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_processing_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_assets FORCE ROW LEVEL SECURITY;

CREATE POLICY creator_library_upload_sessions_gateway_select
  ON private_media.creator_library_upload_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_upload_sessions_gateway_insert
  ON private_media.creator_library_upload_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_upload_sessions_gateway_update
  ON private_media.creator_library_upload_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_upload_sessions_worker_select
  ON private_media.creator_library_upload_sessions FOR SELECT TO private_media_creator_library_worker USING (true);
CREATE POLICY creator_library_upload_sessions_worker_update
  ON private_media.creator_library_upload_sessions FOR UPDATE TO private_media_creator_library_worker
  USING (state IN ('uploaded', 'processing'))
  WITH CHECK (state IN ('processing', 'processed', 'rejected'));

CREATE POLICY creator_library_processing_jobs_gateway_insert
  ON private_media.creator_library_processing_jobs FOR INSERT TO private_media_gateway
  WITH CHECK (state = 'queued' AND attempts = 0 AND lease_token IS NULL);
CREATE POLICY creator_library_processing_jobs_worker_select
  ON private_media.creator_library_processing_jobs FOR SELECT TO private_media_creator_library_worker USING (true);
CREATE POLICY creator_library_processing_jobs_worker_update
  ON private_media.creator_library_processing_jobs FOR UPDATE TO private_media_creator_library_worker USING (true) WITH CHECK (true);

CREATE POLICY creator_library_assets_gateway_select
  ON private_media.creator_library_assets FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_assets_gateway_update
  ON private_media.creator_library_assets FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_assets_worker_insert
  ON private_media.creator_library_assets FOR INSERT TO private_media_creator_library_worker WITH CHECK (lifecycle = 'draft');

REVOKE ALL ON TABLE
  private_media.creator_library_upload_sessions,
  private_media.creator_library_processing_jobs,
  private_media.creator_library_assets
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;

GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_upload_sessions TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_upload_sessions TO private_media_creator_library_worker;
GRANT UPDATE (state, failure_code, updated_at, processed_at)
  ON TABLE private_media.creator_library_upload_sessions TO private_media_creator_library_worker;
GRANT INSERT ON TABLE private_media.creator_library_processing_jobs TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_processing_jobs TO private_media_creator_library_worker;
GRANT UPDATE (state, attempts, available_at, lease_token, leased_until, heartbeat_at,
              last_error_code, updated_at, completed_at)
  ON TABLE private_media.creator_library_processing_jobs TO private_media_creator_library_worker;
GRANT SELECT, UPDATE ON TABLE private_media.creator_library_assets TO private_media_gateway;
GRANT INSERT ON TABLE private_media.creator_library_assets TO private_media_creator_library_worker;

COMMENT ON TABLE private_media.creator_library_upload_sessions IS
  'Durable creator-owned TUS upload sessions for long-form Creator Library videos.';
COMMENT ON TABLE private_media.creator_library_processing_jobs IS
  'Lease-fenced Creator Library video processing jobs; separate from the View Once queue.';
COMMENT ON TABLE private_media.creator_library_assets IS
  'Creator Library catalogue metadata referencing canonical public.media_objects rows.';

  ),
  state text NOT NULL DEFAULT 'created'
    CHECK (state IN (
      'created', 'uploading', 'uploaded', 'processing',
      'processed', 'rejected', 'cancelled', 'expired'
    )),
  expires_at timestamptz NOT NULL,
  failure_code text CHECK (failure_code IS NULL OR length(failure_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  uploaded_at timestamptz,
  processed_at timestamptz,
  CHECK (created_by = creator_id),
  CHECK (expires_at > created_at),
  CHECK (staging_object_key LIKE creator_id::text || '/' || id::text || '/%'),
  CHECK ((state IN ('uploaded', 'processing', 'processed') AND uploaded_at IS NOT NULL)
      OR (state NOT IN ('uploaded', 'processing', 'processed'))),
  CHECK ((state = 'processed' AND processed_at IS NOT NULL)
      OR (state <> 'processed' AND processed_at IS NULL))
);

CREATE UNIQUE INDEX creator_library_upload_sessions_staging_key_idx
  ON private_media.creator_library_upload_sessions (staging_bucket, staging_object_key);
CREATE INDEX creator_library_upload_sessions_creator_idx
  ON private_media.creator_library_upload_sessions (creator_id, created_at DESC);
CREATE INDEX creator_library_upload_sessions_expiry_idx
  ON private_media.creator_library_upload_sessions (expires_at)
  WHERE state IN ('created', 'uploading', 'uploaded');


CREATE OR REPLACE FUNCTION private_media.guard_creator_library_upload_session_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.staging_bucket IS DISTINCT FROM OLD.staging_bucket
     OR NEW.staging_object_key IS DISTINCT FROM OLD.staging_object_key
     OR NEW.expected_content_type IS DISTINCT FROM OLD.expected_content_type
     OR NEW.expected_size_bytes IS DISTINCT FROM OLD.expected_size_bytes
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Creator Library upload identity and expected object metadata are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'created' AND NEW.state IN ('uploading', 'uploaded', 'cancelled', 'expired'))
    OR (OLD.state = 'uploading' AND NEW.state IN ('uploaded', 'cancelled', 'expired'))
    OR (OLD.state = 'uploaded' AND NEW.state IN ('processing', 'rejected', 'cancelled', 'expired'))
    OR (OLD.state = 'processing' AND NEW.state IN ('processed', 'rejected'))
  ) THEN
    RAISE EXCEPTION 'Invalid Creator Library upload session state transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_upload_session_transition()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
DROP TRIGGER IF EXISTS creator_library_upload_session_transition_guard
  ON private_media.creator_library_upload_sessions;
CREATE TRIGGER creator_library_upload_session_transition_guard
  BEFORE UPDATE ON private_media.creator_library_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_upload_session_transition();

CREATE TABLE private_media.creator_library_processing_jobs (
  id uuid PRIMARY KEY,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'processing', 'completed', 'dead', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  heartbeat_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (
    (state = 'processing' AND lease_token IS NOT NULL AND leased_until IS NOT NULL)
    OR (state <> 'processing' AND lease_token IS NULL AND leased_until IS NULL)
  ),
  CHECK ((state = 'completed' AND completed_at IS NOT NULL)
      OR (state <> 'completed' AND completed_at IS NULL))
);

CREATE INDEX creator_library_processing_jobs_ready_idx
  ON private_media.creator_library_processing_jobs (available_at, created_at)
  WHERE state = 'queued';
CREATE INDEX creator_library_processing_jobs_lease_idx
  ON private_media.creator_library_processing_jobs (leased_until)
  WHERE state = 'processing';

CREATE TABLE private_media.creator_library_assets (
  id uuid PRIMARY KEY,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  upload_session_id uuid NOT NULL UNIQUE
    REFERENCES private_media.creator_library_upload_sessions(id) ON DELETE RESTRICT,
  video_media_id uuid NOT NULL UNIQUE
    REFERENCES public.media_objects(id) ON DELETE RESTRICT,
  poster_media_id uuid UNIQUE
    REFERENCES public.media_objects(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
  duration_seconds numeric(10,3) NOT NULL CHECK (duration_seconds > 0),
  lifecycle text NOT NULL DEFAULT 'draft'
    CHECK (lifecycle IN ('draft', 'pending_review', 'published', 'rejected', 'archived', 'removed')),
  downloads_enabled boolean NOT NULL DEFAULT false,
  rights_attested_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  rights_attested_at timestamptz,
  moderation_status text NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('pending', 'approved', 'rejected')),
  moderation_reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  moderation_reviewed_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CHECK ((rights_attested_by IS NULL AND rights_attested_at IS NULL)
      OR (rights_attested_by = creator_id AND rights_attested_at IS NOT NULL)),
  CHECK ((moderation_status = 'pending' AND moderation_reviewed_by IS NULL AND moderation_reviewed_at IS NULL)
      OR (moderation_status <> 'pending' AND moderation_reviewed_by IS NOT NULL AND moderation_reviewed_at IS NOT NULL)),
  CHECK ((lifecycle = 'published' AND published_at IS NOT NULL)
      OR (lifecycle <> 'published' AND published_at IS NULL)),
  CHECK ((lifecycle = 'removed' AND removed_at IS NOT NULL)
      OR (lifecycle <> 'removed' AND removed_at IS NULL))
);

CREATE INDEX creator_library_assets_creator_lifecycle_idx
  ON private_media.creator_library_assets (creator_id, lifecycle, created_at DESC);
CREATE INDEX creator_library_assets_published_idx
  ON private_media.creator_library_assets (creator_id, published_at DESC)
  WHERE lifecycle = 'published';

-- Enforce that a catalogue row can only point at ready media owned by the
-- same creator and stored in the dedicated private final-media bucket.
CREATE OR REPLACE FUNCTION private_media.guard_creator_library_asset_media()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private_media
AS $function$
DECLARE
  video_owner uuid;
  video_bucket text;
  video_provider text;
  video_connection uuid;
  video_status text;
  video_mime text;
  poster_owner uuid;
  poster_bucket text;
  poster_provider text;
  poster_connection uuid;
  poster_status text;
  poster_mime text;
BEGIN
  SELECT owner_id, bucket_name, storage_provider, storage_connection_id, status, mime_type
    INTO video_owner, video_bucket, video_provider, video_connection, video_status, video_mime
  FROM public.media_objects WHERE id = NEW.video_media_id;
  IF NOT FOUND OR video_owner <> NEW.creator_id OR video_bucket <> 'creator-library-private'
     OR video_provider <> 'supabase' OR video_connection IS NOT NULL
     OR video_status <> 'ready' OR video_mime <> 'video/mp4' THEN
    RAISE EXCEPTION 'Creator Library video must reference ready creator-owned private MP4 media'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.poster_media_id IS NOT NULL THEN
    SELECT owner_id, bucket_name, storage_provider, storage_connection_id, status, mime_type
      INTO poster_owner, poster_bucket, poster_provider, poster_connection, poster_status, poster_mime
    FROM public.media_objects WHERE id = NEW.poster_media_id;
    IF NOT FOUND OR poster_owner <> NEW.creator_id OR poster_bucket <> 'creator-library-private'
       OR poster_provider <> 'supabase' OR poster_connection IS NOT NULL
       OR poster_status <> 'ready' OR poster_mime NOT IN ('image/jpeg', 'image/webp', 'image/png') THEN
      RAISE EXCEPTION 'Creator Library poster must reference ready creator-owned private image media'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS creator_library_asset_media_guard ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_media_guard
  BEFORE INSERT OR UPDATE OF creator_id, video_media_id, poster_media_id
  ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_asset_media();

-- Ordinary gateway updates cannot publish or set a moderator decision.
-- Publication requires a later, separately-authorized database function.
CREATE OR REPLACE FUNCTION private_media.guard_creator_library_asset_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private_media
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.lifecycle <> 'draft' OR NEW.moderation_status <> 'pending'
       OR NEW.moderation_reviewed_by IS NOT NULL OR NEW.moderation_reviewed_at IS NOT NULL
       OR NEW.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'Creator Library assets must begin as unreviewed drafts'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
       OR NEW.moderation_reviewed_by IS DISTINCT FROM OLD.moderation_reviewed_by
       OR NEW.moderation_reviewed_at IS DISTINCT FROM OLD.moderation_reviewed_at
       OR NEW.published_at IS DISTINCT FROM OLD.published_at
       OR NEW.lifecycle IN ('published', 'rejected', 'removed') AND NEW.lifecycle IS DISTINCT FROM OLD.lifecycle THEN
      RAISE EXCEPTION 'Creator Library moderation and publication require the protected review function'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.lifecycle IS DISTINCT FROM OLD.lifecycle AND NOT (
         (OLD.lifecycle = 'draft' AND NEW.lifecycle = 'pending_review')
      OR (OLD.lifecycle IN ('draft', 'pending_review', 'published') AND NEW.lifecycle = 'archived')
    ) THEN
      RAISE EXCEPTION 'Creator Library lifecycle transition requires an allowed creator action or protected review function'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.upload_session_id IS DISTINCT FROM OLD.upload_session_id
       OR NEW.video_media_id IS DISTINCT FROM OLD.video_media_id
       OR NEW.poster_media_id IS DISTINCT FROM OLD.poster_media_id THEN
      RAISE EXCEPTION 'Creator Library asset ownership and media references are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_asset_media() FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
REVOKE ALL ON FUNCTION private_media.guard_creator_library_asset_lifecycle() FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;

DROP TRIGGER IF EXISTS creator_library_asset_lifecycle_guard ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_lifecycle_guard
  BEFORE INSERT OR UPDATE ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_asset_lifecycle();

ALTER TABLE private_media.creator_library_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_upload_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_processing_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_assets FORCE ROW LEVEL SECURITY;

CREATE POLICY creator_library_upload_sessions_gateway_select
  ON private_media.creator_library_upload_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_upload_sessions_gateway_insert
  ON private_media.creator_library_upload_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_upload_sessions_gateway_update
  ON private_media.creator_library_upload_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_upload_sessions_worker_select
  ON private_media.creator_library_upload_sessions FOR SELECT TO private_media_creator_library_worker USING (true);
CREATE POLICY creator_library_upload_sessions_worker_update
  ON private_media.creator_library_upload_sessions FOR UPDATE TO private_media_creator_library_worker
  USING (state IN ('uploaded', 'processing'))
  WITH CHECK (state IN ('processing', 'processed', 'rejected'));

CREATE POLICY creator_library_processing_jobs_gateway_insert
  ON private_media.creator_library_processing_jobs FOR INSERT TO private_media_gateway
  WITH CHECK (state = 'queued' AND attempts = 0 AND lease_token IS NULL);
CREATE POLICY creator_library_processing_jobs_worker_select
  ON private_media.creator_library_processing_jobs FOR SELECT TO private_media_creator_library_worker USING (true);
CREATE POLICY creator_library_processing_jobs_worker_update
  ON private_media.creator_library_processing_jobs FOR UPDATE TO private_media_creator_library_worker USING (true) WITH CHECK (true);

CREATE POLICY creator_library_assets_gateway_select
  ON private_media.creator_library_assets FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_assets_gateway_update
  ON private_media.creator_library_assets FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_assets_worker_insert
  ON private_media.creator_library_assets FOR INSERT TO private_media_creator_library_worker WITH CHECK (lifecycle = 'draft');

REVOKE ALL ON TABLE
  private_media.creator_library_upload_sessions,
  private_media.creator_library_processing_jobs,
  private_media.creator_library_assets
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;

GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_upload_sessions TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_upload_sessions TO private_media_creator_library_worker;
GRANT UPDATE (state, failure_code, updated_at, processed_at)
  ON TABLE private_media.creator_library_upload_sessions TO private_media_creator_library_worker;
GRANT INSERT ON TABLE private_media.creator_library_processing_jobs TO private_media_gateway;
GRANT SELECT ON TABLE private_media.creator_library_processing_jobs TO private_media_creator_library_worker;
GRANT UPDATE (state, attempts, available_at, lease_token, leased_until, heartbeat_at,
              last_error_code, updated_at, completed_at)
  ON TABLE private_media.creator_library_processing_jobs TO private_media_creator_library_worker;
GRANT SELECT, UPDATE ON TABLE private_media.creator_library_assets TO private_media_gateway;
GRANT INSERT ON TABLE private_media.creator_library_assets TO private_media_creator_library_worker;

COMMENT ON TABLE private_media.creator_library_upload_sessions IS
  'Durable creator-owned TUS upload sessions for long-form Creator Library videos.';
COMMENT ON TABLE private_media.creator_library_processing_jobs IS
  'Lease-fenced Creator Library video processing jobs; separate from the View Once queue.';
COMMENT ON TABLE private_media.creator_library_assets IS
  'Creator Library catalogue metadata referencing canonical public.media_objects rows.';
