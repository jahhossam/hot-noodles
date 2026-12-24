-- Durable View Once status, clip, per-viewer claim and private reply state.
-- The gateway role is the only role permitted to access these tables.

CREATE TABLE private_media.view_once_statuses (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'ended', 'removed')),
  UNIQUE (id, owner_id)
);

CREATE UNIQUE INDEX view_once_one_active_status_per_owner_idx
  ON private_media.view_once_statuses (owner_id)
  WHERE state = 'active';

CREATE TABLE private_media.view_once_clips (
  clip_id uuid PRIMARY KEY,
  status_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  object_key text NOT NULL CHECK (
    object_key <> '' AND left(object_key, 1) <> '/' AND
    object_key !~ '(^|/)\.\.?(/|$)'
  ),
  cover_object_key text,
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 1 AND 10000),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  content_type text NOT NULL,
  published_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('published', 'removed')),
  removed_at timestamptz,
  CHECK (expires_at = published_at + interval '12 hours'),
  UNIQUE (status_id, clip_id),
  UNIQUE (clip_id, owner_id),
  FOREIGN KEY (status_id, owner_id)
    REFERENCES private_media.view_once_statuses(id, owner_id) ON DELETE CASCADE
);

CREATE INDEX view_once_clips_status_expiry_idx
  ON private_media.view_once_clips (status_id, expires_at)
  WHERE state = 'published';

CREATE TABLE private_media.view_once_claims (
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  clip_id uuid NOT NULL REFERENCES private_media.view_once_clips(clip_id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('available', 'reserved', 'completed')),
  lease_id uuid,
  cookie_token_hash bytea,
  claimed_at timestamptz,
  playback_started_at timestamptz,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  released_at timestamptz,
  PRIMARY KEY (viewer_id, clip_id),
  UNIQUE (lease_id),
  UNIQUE (cookie_token_hash),
  CHECK (
    (state = 'reserved' AND lease_id IS NOT NULL AND cookie_token_hash IS NOT NULL AND
      octet_length(cookie_token_hash) = 32 AND claimed_at IS NOT NULL AND
      lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR
    (state = 'completed' AND lease_id IS NULL AND cookie_token_hash IS NULL AND
      lease_expires_at IS NULL AND playback_started_at IS NOT NULL AND completed_at IS NOT NULL)
    OR
    (state = 'available' AND lease_id IS NULL AND cookie_token_hash IS NULL AND
      lease_expires_at IS NULL AND playback_started_at IS NULL AND completed_at IS NULL)
  )
);

CREATE INDEX view_once_claims_clip_state_idx
  ON private_media.view_once_claims (clip_id, state);

CREATE TABLE private_media.view_once_replies (
  id uuid PRIMARY KEY,
  clip_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL,
  CHECK (owner_id <> sender_id),
  FOREIGN KEY (clip_id, owner_id)
    REFERENCES private_media.view_once_clips(clip_id, owner_id) ON DELETE CASCADE
);

CREATE INDEX view_once_replies_clip_created_idx
  ON private_media.view_once_replies (clip_id, created_at);

ALTER TABLE private_media.view_once_statuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_statuses FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_clips ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_clips FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_replies FORCE ROW LEVEL SECURITY;

CREATE POLICY view_once_statuses_gateway_select
  ON private_media.view_once_statuses FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY view_once_statuses_gateway_insert
  ON private_media.view_once_statuses FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY view_once_statuses_gateway_update
  ON private_media.view_once_statuses FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);

CREATE POLICY view_once_clips_gateway_select
  ON private_media.view_once_clips FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY view_once_clips_gateway_insert
  ON private_media.view_once_clips FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY view_once_clips_gateway_update
  ON private_media.view_once_clips FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);

CREATE POLICY view_once_claims_gateway_select
  ON private_media.view_once_claims FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY view_once_claims_gateway_insert
  ON private_media.view_once_claims FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY view_once_claims_gateway_update
  ON private_media.view_once_claims FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);

CREATE POLICY view_once_replies_gateway_select
  ON private_media.view_once_replies FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY view_once_replies_gateway_insert
  ON private_media.view_once_replies FOR INSERT TO private_media_gateway WITH CHECK (true);
REVOKE ALL ON TABLE
  private_media.view_once_statuses,
  private_media.view_once_clips,
  private_media.view_once_claims,
  private_media.view_once_replies
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
GRANT SELECT, INSERT, UPDATE ON TABLE
  private_media.view_once_statuses,
  private_media.view_once_clips,
  private_media.view_once_claims
TO private_media_gateway;
GRANT SELECT, INSERT ON TABLE private_media.view_once_replies TO private_media_gateway;
