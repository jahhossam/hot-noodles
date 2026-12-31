-- Durable owner-scoped View Once upload sessions.
-- Object bytes remain in private Storage; this table stores only server-side
-- staging/final object keys and validated upload metadata.

-- The existing private-media bucket currently permits image MIME types only.
-- View Once stores validated MP4 clips there, so add video/mp4 without
-- removing any existing allowed image types or changing the 50 MB limit.
UPDATE storage.buckets
SET allowed_mime_types = CASE
  WHEN allowed_mime_types IS NULL THEN ARRAY['video/mp4']::text[]
  WHEN 'video/mp4' = ANY(allowed_mime_types) THEN allowed_mime_types
  ELSE array_append(allowed_mime_types, 'video/mp4')
END
WHERE id = 'private-media';

CREATE TABLE private_media.view_once_upload_sessions (
  id uuid PRIMARY KEY,
  asset_id uuid NOT NULL UNIQUE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status_id uuid NOT NULL,
  expected_size bigint NOT NULL CHECK (expected_size BETWEEN 1 AND 52428800),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 1 AND 10000),
  content_type text NOT NULL CHECK (content_type = 'video/mp4'),
  staging_object_key text NOT NULL UNIQUE CHECK (
    staging_object_key LIKE 'staging/view-once/%' AND left(staging_object_key, 1) <> '/' AND
    staging_object_key !~ '(^|/)\.\.?(/|$)'
  ),
  cover_staging_object_key text UNIQUE CHECK (
    cover_staging_object_key IS NULL OR (
      cover_staging_object_key LIKE 'staging/view-once-covers/%' AND left(cover_staging_object_key, 1) <> '/' AND
      cover_staging_object_key !~ '(^|/)\.\.?(/|$)'
    )
  ),
  final_object_key text UNIQUE CHECK (
    final_object_key IS NULL OR (
      final_object_key LIKE 'private/view-once/%' AND left(final_object_key, 1) <> '/' AND
      final_object_key !~ '(^|/)\.\.?(/|$)'
    )
  ),
  cover_object_key text UNIQUE CHECK (
    cover_object_key IS NULL OR (
      cover_object_key LIKE 'private/view-once-covers/%' AND left(cover_object_key, 1) <> '/' AND
      cover_object_key !~ '(^|/)\.\.?(/|$)'
    )
  ),
  uploaded_size bigint,
  actual_sha256 text CHECK (actual_sha256 IS NULL OR actual_sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (
    state IN ('created', 'receiving', 'uploaded', 'finalizing', 'finalized', 'validated', 'published', 'rejected', 'expired', 'cancelled')
  ),
  published_clip_id uuid REFERENCES private_media.view_once_clips(clip_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  finalized_at timestamptz,
  published_at timestamptz,
  updated_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK (
    state NOT IN ('uploaded', 'finalizing', 'finalized', 'validated', 'published') OR
    (uploaded_size = expected_size AND actual_sha256 = expected_sha256)
  ),
  CHECK (
    state NOT IN ('finalized', 'validated', 'published') OR
    (final_object_key IS NOT NULL AND finalized_at IS NOT NULL)
  ),
  CHECK (
    state <> 'published' OR
    (published_clip_id = asset_id AND published_at IS NOT NULL)
  ),
  FOREIGN KEY (status_id, owner_id)
    REFERENCES private_media.view_once_statuses(id, owner_id) ON DELETE CASCADE
);

CREATE INDEX view_once_upload_sessions_owner_state_idx
  ON private_media.view_once_upload_sessions (owner_id, state, expires_at);

CREATE INDEX view_once_upload_sessions_expiry_idx
  ON private_media.view_once_upload_sessions (expires_at)
  WHERE state IN ('created', 'receiving', 'uploaded', 'finalized', 'validated');

ALTER TABLE private_media.view_once_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_upload_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY view_once_upload_sessions_gateway_select
  ON private_media.view_once_upload_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY view_once_upload_sessions_gateway_insert
  ON private_media.view_once_upload_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY view_once_upload_sessions_gateway_update
  ON private_media.view_once_upload_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE private_media.view_once_upload_sessions
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
GRANT SELECT, INSERT, UPDATE ON TABLE private_media.view_once_upload_sessions
  TO private_media_gateway;
