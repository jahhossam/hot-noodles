-- Keep moderator decisions behind the preview-audited database function.
-- The gateway may update upload lifecycle fields, but never moderation decision fields.
REVOKE UPDATE ON TABLE private_media.view_once_upload_sessions FROM private_media_gateway;
GRANT UPDATE (
  state, updated_at, uploaded_size, actual_sha256, cover_staging_object_key,
  final_object_key, cover_object_key, finalized_at, published_clip_id, published_at,
  processed_object_key, poster_object_key, processed_size, processed_sha256,
  poster_size, poster_sha256, processed_duration_ms, rights_attested_by
) ON TABLE private_media.view_once_upload_sessions TO private_media_gateway;

CREATE FUNCTION private_media.require_recent_view_once_moderator_preview()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status THEN
    IF OLD.moderation_status <> 'pending_review' OR
       NEW.moderation_status NOT IN ('approved', 'rejected') OR
       NEW.moderation_reviewed_by IS NULL OR
       NOT EXISTS (
         SELECT 1 FROM private_media.view_once_moderators m
         WHERE m.user_id = NEW.moderation_reviewed_by AND m.active
       ) OR
       NOT EXISTS (
         SELECT 1 FROM private_media.view_once_moderation_previews p
         WHERE p.moderator_id = NEW.moderation_reviewed_by
           AND p.session_id = NEW.id
           AND p.previewed_at > statement_timestamp() - interval '30 minutes'
       ) THEN
      RAISE EXCEPTION 'A recent completed private preview by the active moderator is required'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.require_recent_view_once_moderator_preview()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;
CREATE TRIGGER view_once_moderation_preview_required_guard
  BEFORE UPDATE ON private_media.view_once_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.require_recent_view_once_moderator_preview();

COMMENT ON FUNCTION private_media.require_recent_view_once_moderator_preview() IS
  'Prevents direct moderation status updates without a recent audited preview by the active reviewer.';
