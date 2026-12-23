-- REFERENCE / TEST SCRIPT ONLY. NOT A PRODUCTION MIGRATION.
-- Supabase-specific private-media access tables.
-- Requires execution by the project database owner (normally postgres).
-- The gateway role is a NOLOGIN, NOBYPASSRLS privilege group. A separate
-- backend-only LOGIN role must be provisioned securely and granted this role.
-- Never use postgres or service_role credentials for the media gateway.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_gateway') THEN
    CREATE ROLE private_media_gateway NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
ALTER ROLE private_media_gateway NOLOGIN NOINHERIT NOBYPASSRLS;

CREATE SCHEMA IF NOT EXISTS private_media AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA private_media FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA private_media TO private_media_gateway;

-- Supabase projects can have permissive defaults for objects created by postgres.
-- Make objects created in this internal schema opt-in and gateway-only.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private_media
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private_media
  REVOKE ALL ON TABLES FROM private_media_gateway;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private_media
  GRANT SELECT, INSERT, UPDATE ON TABLES TO private_media_gateway;

CREATE TABLE IF NOT EXISTS private_media.creator_memberships (
  member_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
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
  id uuid PRIMARY KEY,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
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
DROP POLICY IF EXISTS private_media_gateway_memberships_select ON private_media.creator_memberships;
DROP POLICY IF EXISTS private_media_gateway_memberships_insert ON private_media.creator_memberships;
DROP POLICY IF EXISTS private_media_gateway_memberships_update ON private_media.creator_memberships;
DROP POLICY IF EXISTS private_media_gateway_playback_sessions ON private_media.playback_sessions;
DROP POLICY IF EXISTS private_media_gateway_sessions_select ON private_media.playback_sessions;
DROP POLICY IF EXISTS private_media_gateway_sessions_insert ON private_media.playback_sessions;
DROP POLICY IF EXISTS private_media_gateway_sessions_update ON private_media.playback_sessions;

CREATE POLICY private_media_gateway_memberships_select
  ON private_media.creator_memberships FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY private_media_gateway_memberships_insert
  ON private_media.creator_memberships FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY private_media_gateway_memberships_update
  ON private_media.creator_memberships FOR UPDATE TO private_media_gateway
  USING (true) WITH CHECK (true);

CREATE POLICY private_media_gateway_sessions_select
  ON private_media.playback_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY private_media_gateway_sessions_insert
  ON private_media.playback_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY private_media_gateway_sessions_update
  ON private_media.playback_sessions FOR UPDATE TO private_media_gateway
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE
  private_media.creator_memberships,
  private_media.playback_sessions
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
GRANT SELECT, INSERT, UPDATE ON TABLE
  private_media.creator_memberships,
  private_media.playback_sessions
TO private_media_gateway;

-- No DELETE, TRUNCATE, REFERENCES, TRIGGER, or MAINTAIN privileges are granted.
-- No client-role policies or grants are created. No SECURITY DEFINER functions
-- are needed: the trusted gateway performs the authorization transaction.
