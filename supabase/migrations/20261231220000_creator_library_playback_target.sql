-- Playback target lookup is gateway-only and returns one exact ready private video.
-- The gateway verifies the Supabase user first. Storage RLS independently repeats
-- membership/publication checks for every streamed object/range request.
CREATE OR REPLACE FUNCTION private_media.get_creator_library_playback_target(
  p_creator_id uuid,
  p_asset_id uuid,
  p_viewer_id uuid
)
RETURNS TABLE (
  asset_id uuid,
  creator_id uuid,
  upload_session_id uuid,
  object_key text,
  mime_type text,
  size_bytes bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT a.id, a.creator_id, a.upload_session_id, m.object_key, m.mime_type, m.size_bytes
  FROM private_media.creator_library_assets AS a
  JOIN public.media_objects AS m ON m.id = a.video_media_id
  WHERE a.id = p_asset_id
    AND a.creator_id = p_creator_id
    AND m.owner_id = a.creator_id
    AND m.storage_provider = 'supabase'
    AND m.storage_account_ref IS NULL
    AND m.storage_project_ref = current_setting('app.settings.supabase_project_ref', true)
    AND m.bucket_name = 'creator-library-private'
    AND m.object_key = a.creator_id::text || '/' || a.upload_session_id::text || '/video.mp4'
    AND m.mime_type = 'video/mp4'
    AND m.status = 'ready'
    AND m.storage_connection_id IS NULL
    AND (
      (p_viewer_id = a.creator_id AND a.lifecycle <> 'removed')
      OR
      (
        p_viewer_id <> a.creator_id
        AND a.lifecycle = 'published'
        AND a.moderation_status = 'approved'
        AND EXISTS (
          SELECT 1
          FROM private_media.creator_library_memberships AS membership
          WHERE membership.creator_id = a.creator_id
            AND membership.member_id = p_viewer_id
            AND membership.state = 'active'
            AND membership.starts_at <= statement_timestamp()
            AND (membership.ends_at IS NULL OR membership.ends_at > statement_timestamp())
        )
      )
    )
  LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION private_media.get_creator_library_playback_target(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role,
       private_media_creator_library_worker,
       private_media_creator_library_storage_worker,
       private_media_creator_library_cleanup_worker,
       private_media_creator_library_processing_storage_worker,
       private_media_creator_library_delivery_worker;
GRANT USAGE ON SCHEMA public TO private_media_gateway;
GRANT EXECUTE ON FUNCTION private_media.get_creator_library_playback_target(uuid, uuid, uuid)
  TO private_media_gateway;

COMMENT ON FUNCTION private_media.get_creator_library_playback_target(uuid, uuid, uuid) IS
  'Gateway-only lookup for one ready private video. Member access requires active, unexpired membership and published moderation approval.';
