-- Dedicated exact-object read capability for Creator Library upload verification.
-- This role can read only the staging object belonging to the session and creator
-- named in a <=60-second server-signed JWT. It cannot write or delete Storage.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_creator_library_storage_worker') THEN
    CREATE ROLE private_media_creator_library_storage_worker NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
ALTER ROLE private_media_creator_library_storage_worker NOLOGIN NOINHERIT NOBYPASSRLS;

GRANT private_media_creator_library_storage_worker TO authenticator;
GRANT USAGE ON SCHEMA storage TO private_media_creator_library_storage_worker;
GRANT SELECT ON TABLE storage.objects TO private_media_creator_library_storage_worker;

DROP POLICY IF EXISTS creator_library_storage_worker_select_exact ON storage.objects;
CREATE POLICY creator_library_storage_worker_select_exact
ON storage.objects FOR SELECT TO private_media_creator_library_storage_worker
USING (
  storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
  AND auth.jwt() ->> 'storage_operation' = 'select'
  AND bucket_id = 'creator-library-staging'
  AND bucket_id = auth.jwt() ->> 'storage_bucket'
  AND name = auth.jwt() ->> 'storage_object_key'
  AND EXISTS (
    SELECT 1
    FROM private_media.creator_library_upload_sessions AS s
    WHERE s.id::text = auth.jwt() ->> 'creator_library_upload_session_id'
      AND s.creator_id::text = auth.jwt() ->> 'creator_id'
      AND s.creator_id = (auth.jwt() ->> 'creator_id')::uuid
      AND s.staging_bucket = bucket_id
      AND s.staging_object_key = name
      AND name = s.creator_id::text || '/' || s.id::text || '/source'
      AND s.state IN ('created', 'uploading')
      AND s.expires_at > statement_timestamp()
  )
);

DROP POLICY IF EXISTS creator_library_storage_worker_select_guard ON storage.objects;
CREATE POLICY creator_library_storage_worker_select_guard
ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_creator_library_storage_worker
USING (
  storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
  AND auth.jwt() ->> 'storage_operation' = 'select'
  AND bucket_id = 'creator-library-staging'
  AND bucket_id = auth.jwt() ->> 'storage_bucket'
  AND name = auth.jwt() ->> 'storage_object_key'
  AND EXISTS (
    SELECT 1
    FROM private_media.creator_library_upload_sessions AS s
    WHERE s.id::text = auth.jwt() ->> 'creator_library_upload_session_id'
      AND s.creator_id::text = auth.jwt() ->> 'creator_id'
      AND s.creator_id = (auth.jwt() ->> 'creator_id')::uuid
      AND s.staging_bucket = bucket_id
      AND s.staging_object_key = name
      AND name = s.creator_id::text || '/' || s.id::text || '/source'
      AND s.state IN ('created', 'uploading')
      AND s.expires_at > statement_timestamp()
  )
);
