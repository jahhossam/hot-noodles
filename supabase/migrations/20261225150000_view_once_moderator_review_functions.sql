-- Narrow, server-only entry points for the View Once moderator review workflow.
-- The gateway verifies the Supabase access token before passing the authenticated
-- actor ID. App/API roles never receive direct table access or object keys.

CREATE FUNCTION private_media.list_view_once_moderation_queue(
  p_moderator_id uuid,
  p_limit integer DEFAULT 30
)
RETURNS TABLE (
  session_id uuid,
  asset_id uuid,
  owner_id uuid,
  submitted_at timestamptz,
  duration_ms integer,
  processed_size bigint,
  poster_size bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF p_moderator_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'Invalid moderator queue request' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private_media.view_once_moderators m
    WHERE m.user_id = p_moderator_id AND m.active
  ) THEN
    RAISE EXCEPTION 'Active moderator access is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id, s.asset_id, s.owner_id, s.finalized_at,
         s.duration_ms, s.processed_size, s.poster_size
  FROM private_media.view_once_upload_sessions s
  WHERE s.state = 'validated'
    AND s.moderation_status = 'pending_review'
    AND s.owner_id <> p_moderator_id
    AND s.rights_attested_at IS NOT NULL
    AND s.rights_attested_by = s.owner_id
    AND s.processed_object_key IS NOT NULL
    AND s.poster_object_key IS NOT NULL
  ORDER BY s.finalized_at ASC NULLS LAST, s.id ASC
  LIMIT p_limit;
END
$function$;

CREATE FUNCTION private_media.get_view_once_moderation_media(
  p_moderator_id uuid,
  p_session_id uuid
)
RETURNS TABLE (
  session_id uuid,
  asset_id uuid,
  rendition_object_key text,
  poster_object_key text,
  content_type text,
  duration_ms integer,
  byte_size bigint,
  sha256 text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF p_moderator_id IS NULL OR p_session_id IS NULL THEN
    RAISE EXCEPTION 'Moderator and session are required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private_media.view_once_moderators m
    WHERE m.user_id = p_moderator_id AND m.active
  ) THEN
    RAISE EXCEPTION 'Active moderator access is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id, s.asset_id, s.processed_object_key, s.poster_object_key,
         s.content_type, s.processed_duration_ms, s.processed_size, s.processed_sha256
  FROM private_media.view_once_upload_sessions s
  WHERE s.id = p_session_id
    AND s.state = 'validated'
    AND s.moderation_status = 'pending_review'
    AND s.owner_id <> p_moderator_id
    AND s.rights_attested_at IS NOT NULL
    AND s.rights_attested_by = s.owner_id
    AND s.processed_object_key IS NOT NULL
    AND s.poster_object_key IS NOT NULL;
END
$function$;

CREATE TABLE private_media.view_once_moderation_previews (
  moderator_id uuid NOT NULL REFERENCES private_media.view_once_moderators(user_id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES private_media.view_once_upload_sessions(id) ON DELETE CASCADE,
  previewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (moderator_id, session_id)
);
ALTER TABLE private_media.view_once_moderation_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_moderation_previews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private_media.view_once_moderation_previews
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_cleanup_worker;

CREATE FUNCTION private_media.record_view_once_moderation_preview(
  p_moderator_id uuid,
  p_session_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  recorded_at timestamptz;
BEGIN
  IF p_moderator_id IS NULL OR p_session_id IS NULL OR
     NOT EXISTS (
       SELECT 1 FROM private_media.view_once_moderators m
       WHERE m.user_id = p_moderator_id AND m.active
     ) THEN
    RAISE EXCEPTION 'Active moderator access is required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private_media.view_once_upload_sessions s
    WHERE s.id = p_session_id
      AND s.state = 'validated'
      AND s.moderation_status = 'pending_review'
      AND s.owner_id <> p_moderator_id
      AND s.rights_attested_at IS NOT NULL
      AND s.rights_attested_by = s.owner_id
      AND s.processed_object_key IS NOT NULL
      AND s.poster_object_key IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Upload is not eligible for preview' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private_media.view_once_moderation_previews (moderator_id, session_id, previewed_at)
  VALUES (p_moderator_id, p_session_id, statement_timestamp())
  ON CONFLICT (moderator_id, session_id)
  DO UPDATE SET previewed_at = EXCLUDED.previewed_at
  RETURNING previewed_at INTO recorded_at;
  RETURN recorded_at;
END
$function$;

CREATE FUNCTION private_media.decide_view_once_moderation(
  p_moderator_id uuid,
  p_session_id uuid,
  p_decision text,
  p_decision_note text DEFAULT NULL
)
RETURNS TABLE (
  session_id uuid,
  moderation_status text,
  reviewed_at timestamptz,
  reviewed_by uuid,
  decision_note text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  target private_media.view_once_upload_sessions%ROWTYPE;
  normalized_note text := NULLIF(btrim(p_decision_note), '');
BEGIN
  IF p_moderator_id IS NULL OR p_session_id IS NULL OR p_decision IS NULL OR
     p_decision NOT IN ('approved', 'rejected') OR
     (normalized_note IS NOT NULL AND length(normalized_note) > 1000) THEN
    RAISE EXCEPTION 'Invalid moderation decision' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private_media.view_once_moderators m
    WHERE m.user_id = p_moderator_id AND m.active
  ) THEN
    RAISE EXCEPTION 'Active moderator access is required' USING ERRCODE = '42501';
  END IF;

  SELECT s.* INTO target
  FROM private_media.view_once_upload_sessions s
  WHERE s.id = p_session_id
  FOR UPDATE;

  IF NOT FOUND OR target.state <> 'validated' OR
     target.moderation_status <> 'pending_review' OR
     target.owner_id = p_moderator_id OR
     target.rights_attested_at IS NULL OR
     target.rights_attested_by <> target.owner_id OR
     target.processed_object_key IS NULL OR target.poster_object_key IS NULL OR
     NOT EXISTS (
       SELECT 1 FROM private_media.view_once_moderation_previews p
       WHERE p.moderator_id = p_moderator_id
         AND p.session_id = p_session_id
         AND p.previewed_at > statement_timestamp() - interval '30 minutes'
     ) THEN
    RAISE EXCEPTION 'Upload is not eligible for moderation' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE private_media.view_once_upload_sessions s
  SET moderation_status = p_decision,
      moderation_reviewed_by = p_moderator_id,
      moderation_decision_note = normalized_note,
      updated_at = statement_timestamp()
  WHERE s.id = p_session_id
    AND s.state = 'validated'
    AND s.moderation_status = 'pending_review'
  RETURNING s.id, s.moderation_status, s.moderation_reviewed_at,
            s.moderation_reviewed_by, s.moderation_decision_note;
END
$function$;

REVOKE ALL ON FUNCTION private_media.list_view_once_moderation_queue(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, private_media_worker,
       private_media_cleanup_worker;
REVOKE ALL ON FUNCTION private_media.get_view_once_moderation_media(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, private_media_worker,
       private_media_cleanup_worker;
REVOKE ALL ON FUNCTION private_media.record_view_once_moderation_preview(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, private_media_worker,
       private_media_cleanup_worker;
REVOKE ALL ON FUNCTION private_media.decide_view_once_moderation(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, private_media_worker,
       private_media_cleanup_worker;

GRANT EXECUTE ON FUNCTION private_media.list_view_once_moderation_queue(uuid, integer)
  TO private_media_gateway;
GRANT EXECUTE ON FUNCTION private_media.get_view_once_moderation_media(uuid, uuid)
  TO private_media_gateway;
GRANT EXECUTE ON FUNCTION private_media.record_view_once_moderation_preview(uuid, uuid)
  TO private_media_gateway;
GRANT EXECUTE ON FUNCTION private_media.decide_view_once_moderation(uuid, uuid, text, text)
  TO private_media_gateway;
