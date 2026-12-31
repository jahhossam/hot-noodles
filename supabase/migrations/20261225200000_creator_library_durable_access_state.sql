-- Durable Creator Library access grants and audit events.
-- This migration does not invent a media catalogue. Asset IDs remain opaque text
-- until the existing Creator Library media lifecycle is mapped to canonical data.

CREATE TABLE IF NOT EXISTS private_media.creator_library_download_grants (
  id uuid PRIMARY KEY,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  asset_id text NOT NULL CHECK (length(btrim(asset_id)) BETWEEN 1 AND 200),
  state text NOT NULL CHECK (state IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  expired_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'revoked' AND revoked_at IS NOT NULL)
      OR (state <> 'revoked' AND revoked_at IS NULL)),
  CHECK ((state = 'expired' AND expired_at IS NOT NULL)
      OR (state <> 'expired' AND expired_at IS NULL))
);

CREATE INDEX IF NOT EXISTS creator_library_download_grants_viewer_asset_idx
  ON private_media.creator_library_download_grants (viewer_id, asset_id, state, expires_at);
CREATE INDEX IF NOT EXISTS creator_library_download_grants_creator_asset_idx
  ON private_media.creator_library_download_grants (creator_id, asset_id, state);

CREATE TABLE IF NOT EXISTS private_media.creator_library_access_audit (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  creator_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  asset_id text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (length(btrim(action)) BETWEEN 1 AND 80),
  decision text NOT NULL CHECK (decision IN ('allow', 'deny')),
  reason_code text NOT NULL CHECK (length(btrim(reason_code)) BETWEEN 1 AND 100),
  http_status smallint NOT NULL CHECK (http_status BETWEEN 100 AND 599),
  method text NOT NULL CHECK (method IN ('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE')),
  range_requested boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS creator_library_access_audit_creator_cursor_idx
  ON private_media.creator_library_access_audit (creator_id, sequence DESC);
CREATE INDEX IF NOT EXISTS creator_library_access_audit_asset_cursor_idx
  ON private_media.creator_library_access_audit (asset_id, sequence DESC)
  WHERE asset_id IS NOT NULL;

ALTER TABLE private_media.creator_library_download_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_download_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_access_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_access_audit FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS creator_library_download_grants_gateway_select ON private_media.creator_library_download_grants;
DROP POLICY IF EXISTS creator_library_download_grants_gateway_insert ON private_media.creator_library_download_grants;
DROP POLICY IF EXISTS creator_library_download_grants_gateway_update ON private_media.creator_library_download_grants;
DROP POLICY IF EXISTS creator_library_access_audit_gateway_select ON private_media.creator_library_access_audit;
DROP POLICY IF EXISTS creator_library_access_audit_gateway_insert ON private_media.creator_library_access_audit;

CREATE POLICY creator_library_download_grants_gateway_select
  ON private_media.creator_library_download_grants FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_download_grants_gateway_insert
  ON private_media.creator_library_download_grants FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_download_grants_gateway_update
  ON private_media.creator_library_download_grants FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);

CREATE POLICY creator_library_access_audit_gateway_select
  ON private_media.creator_library_access_audit FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_access_audit_gateway_insert
  ON private_media.creator_library_access_audit FOR INSERT TO private_media_gateway WITH CHECK (true);

REVOKE ALL ON TABLE
  private_media.creator_library_download_grants,
  private_media.creator_library_access_audit
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;

GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_download_grants TO private_media_gateway;
GRANT SELECT, INSERT ON TABLE private_media.creator_library_access_audit TO private_media_gateway;
GRANT USAGE, SELECT ON SEQUENCE private_media.creator_library_access_audit_sequence_seq TO private_media_gateway;

COMMENT ON TABLE private_media.creator_library_download_grants IS
  'Durable short-lived viewer-, creator- and asset-bound Creator Library download authorizations.';
COMMENT ON TABLE private_media.creator_library_access_audit IS
  'Append-only Creator Library access decision log; gateway has no UPDATE or DELETE privilege.';
