-- LOCAL POC ONLY. This is not a production migration.
-- Apply manually to a disposable PostgreSQL 17 database before enabling
-- ACCESS_REPOSITORY=postgres in the local private-media gateway.

CREATE SCHEMA IF NOT EXISTS private_media;

CREATE TABLE IF NOT EXISTS private_media.creator_memberships (
  member_id text NOT NULL,
  creator_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'revoked')),
  started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  suspended_at timestamptz,
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, creator_id),
  CHECK (expires_at > started_at)
);

CREATE TABLE IF NOT EXISTS private_media.playback_sessions (
  id text PRIMARY KEY,
  viewer_id text NOT NULL,
  creator_id text NOT NULL,
  asset_id text NOT NULL,
  cookie_token_hash bytea NOT NULL CHECK (octet_length(cookie_token_hash) = 32),
  state text NOT NULL CHECK (state IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  expired_at timestamptz,
  CHECK (idle_expires_at <= absolute_expires_at),
  CHECK (absolute_expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS playback_sessions_viewer_creator_active_idx
  ON private_media.playback_sessions (viewer_id, creator_id)
  WHERE state = 'active';

CREATE INDEX IF NOT EXISTS playback_sessions_asset_active_idx
  ON private_media.playback_sessions (asset_id)
  WHERE state = 'active';
