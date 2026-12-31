-- LOCAL POC ONLY. This is not a production migration.
-- Apply manually to a disposable PostgreSQL 17 database before enabling
-- ACCESS_REPOSITORY=postgres in the local private-media gateway.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_gateway') THEN
    CREATE ROLE private_media_gateway NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
-- Give the migration/bootstrap login the explicit role membership it needs
-- for local fixture setup. Runtime gateway logins still SET ROLE per transaction.
GRANT private_media_gateway TO CURRENT_USER;

CREATE SCHEMA IF NOT EXISTS private_media;
REVOKE ALL ON SCHEMA private_media FROM PUBLIC;
GRANT USAGE ON SCHEMA private_media TO private_media_gateway;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private_media
  REVOKE ALL ON TABLES FROM PUBLIC, private_media_gateway;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private_media
  GRANT SELECT, INSERT, UPDATE ON TABLES TO private_media_gateway;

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

ALTER TABLE private_media.creator_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.playback_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.playback_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS private_media_gateway_memberships ON private_media.creator_memberships;
DROP POLICY IF EXISTS private_media_gateway_memberships_insert ON private_media.creator_memberships;
DROP POLICY IF EXISTS private_media_gateway_memberships_update ON private_media.creator_memberships;
DROP POLICY IF EXISTS private_media_gateway_playback_sessions ON private_media.playback_sessions;
DROP POLICY IF EXISTS private_media_gateway_playback_sessions_insert ON private_media.playback_sessions;
DROP POLICY IF EXISTS private_media_gateway_playback_sessions_update ON private_media.playback_sessions;
CREATE POLICY private_media_gateway_memberships
  ON private_media.creator_memberships FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY private_media_gateway_memberships_insert
  ON private_media.creator_memberships FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY private_media_gateway_memberships_update
  ON private_media.creator_memberships FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY private_media_gateway_playback_sessions
  ON private_media.playback_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY private_media_gateway_playback_sessions_insert
  ON private_media.playback_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY private_media_gateway_playback_sessions_update
  ON private_media.playback_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE private_media.creator_memberships, private_media.playback_sessions FROM PUBLIC, private_media_gateway;
GRANT SELECT, INSERT, UPDATE
  ON private_media.creator_memberships, private_media.playback_sessions
  TO private_media_gateway;
