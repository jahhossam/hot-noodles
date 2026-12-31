-- Durable, viewer-bound native playback sessions for Creator Library.
-- Cookie values are random secrets; only SHA-256 hashes are persisted.
CREATE TABLE IF NOT EXISTS private_media.creator_library_playback_sessions (
  id uuid PRIMARY KEY,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES private_media.creator_library_assets(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  state text NOT NULL CHECK (state IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  expired_at timestamptz,
  CHECK (idle_expires_at <= absolute_expires_at),
  CHECK (absolute_expires_at > created_at),
  CHECK ((state = 'revoked' AND revoked_at IS NOT NULL) OR (state <> 'revoked' AND revoked_at IS NULL)),
  CHECK ((state = 'expired' AND expired_at IS NOT NULL) OR (state <> 'expired' AND expired_at IS NULL))
);
CREATE INDEX IF NOT EXISTS creator_library_playback_sessions_viewer_asset_idx
  ON private_media.creator_library_playback_sessions (viewer_id, creator_id, asset_id)
  WHERE state = 'active';
CREATE INDEX IF NOT EXISTS creator_library_playback_sessions_expiry_idx
  ON private_media.creator_library_playback_sessions (idle_expires_at)
  WHERE state = 'active';

ALTER TABLE private_media.creator_library_playback_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_playback_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS creator_library_playback_sessions_gateway_select
  ON private_media.creator_library_playback_sessions;
DROP POLICY IF EXISTS creator_library_playback_sessions_gateway_insert
  ON private_media.creator_library_playback_sessions;
DROP POLICY IF EXISTS creator_library_playback_sessions_gateway_update
  ON private_media.creator_library_playback_sessions;
CREATE POLICY creator_library_playback_sessions_gateway_select
  ON private_media.creator_library_playback_sessions FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_playback_sessions_gateway_insert
  ON private_media.creator_library_playback_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_playback_sessions_gateway_update
  ON private_media.creator_library_playback_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE private_media.creator_library_playback_sessions
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_playback_sessions TO private_media_gateway;

-- Session creation is bound to the authenticated viewer and currently playable asset.
CREATE OR REPLACE FUNCTION private_media.create_creator_library_playback_session(
  p_id uuid, p_viewer_id uuid, p_creator_id uuid, p_asset_id uuid, p_token_hash bytea,
  p_now timestamptz, p_idle_expires_at timestamptz, p_absolute_expires_at timestamptz,
  p_project_ref text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  allowed boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM private_media.creator_library_assets a
    JOIN public.media_objects m ON m.id = a.video_media_id
    WHERE a.id = p_asset_id AND a.creator_id = p_creator_id
      AND m.owner_id = a.creator_id AND m.storage_provider = 'supabase'
      AND m.storage_account_ref IS NULL AND m.storage_project_ref = p_project_ref
      AND m.bucket_name = 'creator-library-private' AND m.storage_connection_id IS NULL
      AND m.object_key = a.creator_id::text || '/' || a.upload_session_id::text || '/video.mp4'
      AND m.mime_type = 'video/mp4' AND m.status = 'ready'
      AND (
        (p_viewer_id = p_creator_id AND a.lifecycle <> 'removed')
        OR (p_viewer_id <> p_creator_id AND a.lifecycle = 'published'
          AND a.moderation_status = 'approved'
          AND EXISTS (SELECT 1 FROM private_media.creator_library_memberships mm
            WHERE mm.creator_id = p_creator_id AND mm.member_id = p_viewer_id
              AND mm.state = 'active' AND mm.starts_at <= p_now
              AND (mm.ends_at IS NULL OR mm.ends_at > p_now)))
      )
  ) INTO allowed;
  IF NOT allowed THEN RETURN false; END IF;
  INSERT INTO private_media.creator_library_playback_sessions
    (id, viewer_id, creator_id, asset_id, token_hash, state, created_at,
     last_activity_at, idle_expires_at, absolute_expires_at)
  VALUES (p_id, p_viewer_id, p_creator_id, p_asset_id, p_token_hash, 'active',
          p_now, p_now, LEAST(p_idle_expires_at, p_absolute_expires_at), p_absolute_expires_at);
  RETURN true;
END
$function$;

-- Each native GET/HEAD/Range request atomically renews idle expiry and rechecks membership.
CREATE OR REPLACE FUNCTION private_media.authorize_creator_library_playback_session(
  p_token_hash bytea, p_creator_id uuid, p_asset_id uuid, p_now timestamptz,
  p_idle_seconds integer DEFAULT 120
) RETURNS TABLE(viewer_id uuid, session_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  RETURN QUERY
  UPDATE private_media.creator_library_playback_sessions s
  SET last_activity_at = p_now,
      idle_expires_at = LEAST(p_now + make_interval(secs => p_idle_seconds), s.absolute_expires_at)
  WHERE s.token_hash = p_token_hash AND s.creator_id = p_creator_id AND s.asset_id = p_asset_id
    AND s.state = 'active' AND s.idle_expires_at > p_now AND s.absolute_expires_at > p_now
    AND (
      s.viewer_id = s.creator_id
      OR EXISTS (SELECT 1 FROM private_media.creator_library_memberships mm
        WHERE mm.creator_id = s.creator_id AND mm.member_id = s.viewer_id
          AND mm.state = 'active' AND mm.starts_at <= p_now
          AND (mm.ends_at IS NULL OR mm.ends_at > p_now))
    )
    AND EXISTS (SELECT 1 FROM private_media.creator_library_assets a
      WHERE a.id = s.asset_id AND a.creator_id = s.creator_id
        AND ((s.viewer_id = s.creator_id AND a.lifecycle <> 'removed')
          OR (s.viewer_id <> s.creator_id AND a.lifecycle = 'published'
              AND a.moderation_status = 'approved')))
  RETURNING s.viewer_id, s.id;
  UPDATE private_media.creator_library_playback_sessions s
  SET state = 'expired', expired_at = p_now
  WHERE s.token_hash = p_token_hash AND s.state = 'active'
    AND (s.idle_expires_at <= p_now OR s.absolute_expires_at <= p_now);

  -- Expiry or deletion of a membership permanently invalidates its old cookie.
  UPDATE private_media.creator_library_playback_sessions s
  SET state = 'revoked', revoked_at = p_now
  WHERE s.token_hash = p_token_hash AND s.state = 'active'
    AND s.viewer_id <> s.creator_id
    AND NOT EXISTS (
      SELECT 1 FROM private_media.creator_library_memberships mm
      WHERE mm.creator_id = s.creator_id AND mm.member_id = s.viewer_id
        AND mm.state = 'active' AND mm.starts_at <= p_now
        AND (mm.ends_at IS NULL OR mm.ends_at > p_now)
    );
END
$function$;

CREATE OR REPLACE FUNCTION private_media.revoke_creator_library_playback_session(
  p_token_hash bytea, p_viewer_id uuid, p_creator_id uuid, p_asset_id uuid, p_now timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE changed integer;
BEGIN
  UPDATE private_media.creator_library_playback_sessions
  SET state = 'revoked', revoked_at = p_now
  WHERE token_hash = p_token_hash AND viewer_id = p_viewer_id
    AND creator_id = p_creator_id AND asset_id = p_asset_id AND state = 'active';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END
$function$;

REVOKE ALL ON FUNCTION private_media.create_creator_library_playback_session(uuid,uuid,uuid,uuid,bytea,timestamptz,timestamptz,timestamptz,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private_media.authorize_creator_library_playback_session(bytea,uuid,uuid,timestamptz,integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private_media.revoke_creator_library_playback_session(bytea,uuid,uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private_media.create_creator_library_playback_session(uuid,uuid,uuid,uuid,bytea,timestamptz,timestamptz,timestamptz,text)
  TO private_media_gateway;
GRANT EXECUTE ON FUNCTION private_media.authorize_creator_library_playback_session(bytea,uuid,uuid,timestamptz,integer)
  TO private_media_gateway;
GRANT EXECUTE ON FUNCTION private_media.revoke_creator_library_playback_session(bytea,uuid,uuid,uuid,timestamptz)
  TO private_media_gateway;

-- A suspension/cancellation permanently revokes the viewer's sessions.
-- Reinstatement never resurrects an old browser cookie.
CREATE OR REPLACE FUNCTION private_media.revoke_creator_library_sessions_on_membership_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_creator_id uuid;
  target_member_id uuid;
  should_revoke boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_creator_id := OLD.creator_id;
    target_member_id := OLD.member_id;
    should_revoke := true;
  ELSE
    target_creator_id := NEW.creator_id;
    target_member_id := NEW.member_id;
    should_revoke := NEW.state <> 'active'
      OR NEW.starts_at > statement_timestamp()
      OR (NEW.ends_at IS NOT NULL AND NEW.ends_at <= statement_timestamp());
  END IF;

  IF should_revoke THEN
    UPDATE private_media.creator_library_playback_sessions
    SET state = 'revoked', revoked_at = statement_timestamp()
    WHERE creator_id = target_creator_id AND viewer_id = target_member_id AND state = 'active';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION private_media.revoke_creator_library_sessions_on_membership_change()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
DROP TRIGGER IF EXISTS creator_library_membership_revoke_playback_sessions
  ON private_media.creator_library_memberships;
CREATE TRIGGER creator_library_membership_revoke_playback_sessions
  AFTER UPDATE OR DELETE ON private_media.creator_library_memberships
  FOR EACH ROW EXECUTE FUNCTION private_media.revoke_creator_library_sessions_on_membership_change();


-- Removing, archiving, rejecting or unapproving an asset permanently revokes its sessions.
CREATE OR REPLACE FUNCTION private_media.revoke_creator_library_sessions_on_asset_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.lifecycle <> 'published' OR NEW.moderation_status <> 'approved' THEN
    UPDATE private_media.creator_library_playback_sessions
    SET state = 'revoked', revoked_at = statement_timestamp()
    WHERE asset_id = NEW.id AND state = 'active';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION private_media.revoke_creator_library_sessions_on_asset_change()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
DROP TRIGGER IF EXISTS creator_library_asset_revoke_playback_sessions
  ON private_media.creator_library_assets;
CREATE TRIGGER creator_library_asset_revoke_playback_sessions
  AFTER UPDATE OF lifecycle, moderation_status ON private_media.creator_library_assets
  FOR EACH ROW EXECUTE FUNCTION private_media.revoke_creator_library_sessions_on_asset_change();

COMMENT ON TABLE private_media.creator_library_playback_sessions IS
  'Durable viewer-bound native video sessions. Only hashes of HttpOnly cookie secrets are stored; every media request rechecks membership and asset publication.';
