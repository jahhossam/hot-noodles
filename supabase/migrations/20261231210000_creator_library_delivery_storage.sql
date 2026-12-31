-- Separate, read-only Storage delivery capability for Creator Library playback.
-- The gateway signs short-lived tokens for one asset/object/viewer. Storage RLS
-- re-checks publication and membership state on every authenticated object read.
-- This role cannot upload, update, delete, or list arbitrary private media.

DO $role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'private_media_creator_library_delivery_worker'
  ) THEN
    CREATE ROLE private_media_creator_library_delivery_worker
      NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
ALTER ROLE private_media_creator_library_delivery_worker
  NOLOGIN NOINHERIT NOBYPASSRLS;

GRANT private_media_creator_library_delivery_worker TO authenticator;
GRANT USAGE ON SCHEMA storage, private_media, public, auth
  TO private_media_creator_library_delivery_worker;
GRANT SELECT ON TABLE storage.objects, storage.buckets
  TO private_media_creator_library_delivery_worker;
GRANT EXECUTE ON FUNCTION auth.jwt()
  TO private_media_creator_library_delivery_worker;
GRANT EXECUTE ON FUNCTION storage.allow_any_operation(text[])
  TO private_media_creator_library_delivery_worker;
GRANT EXECUTE ON FUNCTION storage.allow_only_operation(text)
  TO private_media_creator_library_delivery_worker;

-- Existing restrictive View Once helpers must remain callable and fail closed
-- for this unrelated custom role.
GRANT EXECUTE ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  TO private_media_creator_library_delivery_worker;
GRANT EXECUTE ON FUNCTION private_media.view_once_cleanup_storage_delete_allows(text, text)
  TO private_media_creator_library_delivery_worker;

CREATE OR REPLACE FUNCTION private_media.creator_library_delivery_storage_allows(
  p_bucket_id text,
  p_name text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(
    auth.jwt() ->> 'role' = 'private_media_creator_library_delivery_worker'
    AND auth.jwt() ->> 'storage_operation' = 'select'
    AND p_bucket_id = 'creator-library-private'
    AND p_bucket_id = auth.jwt() ->> 'storage_bucket'
    AND p_name = auth.jwt() ->> 'storage_object_key'
    AND auth.jwt() ->> 'storage_project_ref' = current_setting('app.settings.project_ref', true)
    AND EXISTS (
      SELECT 1
      FROM private_media.creator_library_assets AS a
      JOIN public.media_objects AS m
        ON m.id = a.video_media_id
      WHERE a.id::text = auth.jwt() ->> 'creator_library_asset_id'
        AND a.creator_id::text = auth.jwt() ->> 'creator_id'
        AND m.owner_id = a.creator_id
        AND m.storage_provider = 'supabase'
        AND m.storage_account_ref IS NULL
        AND m.storage_project_ref = auth.jwt() ->> 'storage_project_ref'
        AND m.bucket_name = p_bucket_id
        AND m.object_key = p_name
        AND m.mime_type = 'video/mp4'
        AND m.status = 'ready'
        AND m.storage_connection_id IS NULL
        AND (
          (
            auth.jwt() ->> 'viewer_id' = a.creator_id::text
            AND a.lifecycle <> 'removed'
          )
          OR
          (
            auth.jwt() ->> 'viewer_id' <> a.creator_id::text
            AND a.lifecycle = 'published'
            AND a.moderation_status = 'approved'
            AND EXISTS (
              SELECT 1
              FROM private_media.creator_library_memberships AS membership
              WHERE membership.creator_id = a.creator_id
                AND membership.member_id::text = auth.jwt() ->> 'viewer_id'
                AND membership.state = 'active'
                AND membership.starts_at <= statement_timestamp()
                AND (membership.ends_at IS NULL OR membership.ends_at > statement_timestamp())
            )
          )
        )
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_delivery_storage_allows(text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_creator_library_worker, private_media_creator_library_storage_worker,
       private_media_creator_library_cleanup_worker,
       private_media_creator_library_processing_storage_worker;
GRANT EXECUTE ON FUNCTION private_media.creator_library_delivery_storage_allows(text, text, jsonb)
  TO PUBLIC;

DROP POLICY IF EXISTS creator_library_delivery_bucket_select
  ON storage.buckets;
CREATE POLICY creator_library_delivery_bucket_select
  ON storage.buckets FOR SELECT TO private_media_creator_library_delivery_worker
  USING (id = 'creator-library-private');

DROP POLICY IF EXISTS creator_library_delivery_bucket_select_guard
  ON storage.buckets;
CREATE POLICY creator_library_delivery_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_creator_library_delivery_worker
  USING (id = 'creator-library-private');

DROP POLICY IF EXISTS creator_library_delivery_video_select
  ON storage.objects;
CREATE POLICY creator_library_delivery_video_select
  ON storage.objects FOR SELECT TO private_media_creator_library_delivery_worker
  USING (
    storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
    AND private_media.creator_library_delivery_storage_allows(bucket_id, name, metadata)
  );

-- Replace the existing final-media guard without widening any other role.
DROP POLICY IF EXISTS creator_library_final_media_select_guard
  ON storage.objects;
CREATE POLICY creator_library_final_media_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-private' THEN true
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_delivery_worker'
        THEN private_media.creator_library_delivery_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

COMMENT ON FUNCTION private_media.creator_library_delivery_storage_allows(text, text, jsonb) IS
  'Per-request exact-object Creator Library playback authorization; creator previews are owner-scoped and member reads require currently active membership plus published moderation approval.';
