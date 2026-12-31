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

-- Bucket metadata is RLS-protected. Permit lookup of only the staging bucket
-- used by this exact-object verification worker.
GRANT SELECT ON TABLE storage.buckets TO private_media_creator_library_storage_worker;

DROP POLICY IF EXISTS creator_library_storage_worker_bucket_select ON storage.buckets;
CREATE POLICY creator_library_storage_worker_bucket_select
  ON storage.buckets FOR SELECT TO private_media_creator_library_storage_worker
  USING (id = 'creator-library-staging');

DROP POLICY IF EXISTS creator_library_storage_worker_bucket_select_guard ON storage.buckets;
CREATE POLICY creator_library_storage_worker_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_creator_library_storage_worker
  USING (id = 'creator-library-staging');

GRANT USAGE ON SCHEMA private_media TO private_media_creator_library_storage_worker;
-- Storage evaluates existing View Once restrictive policies for every bucket.
-- These boolean helpers return false for this worker's non-owner subject and
-- non-delete operation, but must be executable so unrelated bucket policies
-- do not block the Creator Library staging read.
GRANT EXECUTE ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  TO private_media_creator_library_storage_worker;
GRANT EXECUTE ON FUNCTION private_media.view_once_cleanup_storage_delete_allows(text, text)
  TO private_media_creator_library_storage_worker;

CREATE OR REPLACE FUNCTION private_media.creator_library_storage_worker_allows(
  p_bucket_id text,
  p_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(
    auth.jwt() ->> 'storage_operation' = 'select'
    AND p_bucket_id = 'creator-library-staging'
    AND p_bucket_id = auth.jwt() ->> 'storage_bucket'
    AND p_name = auth.jwt() ->> 'storage_object_key'
    AND EXISTS (
      SELECT 1
      FROM private_media.creator_library_upload_sessions AS s
      WHERE s.id::text = auth.jwt() ->> 'creator_library_upload_session_id'
        AND s.creator_id::text = auth.jwt() ->> 'creator_id'
        AND s.staging_bucket = p_bucket_id
        AND s.staging_object_key = p_name
        AND p_name = s.creator_id::text || '/' || s.id::text || '/source'
        AND s.state IN ('created', 'uploading')
        AND s.expires_at > statement_timestamp()
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_storage_worker_allows(text, text)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway, private_media_creator_library_worker;
-- Safe for PUBLIC policy evaluation: the helper returns true only for a
-- server-signed JWT carrying the exact creator/session/object read capability.
GRANT EXECUTE ON FUNCTION private_media.creator_library_storage_worker_allows(text, text)
  TO PUBLIC;

DROP POLICY IF EXISTS creator_library_storage_worker_select_exact ON storage.objects;
CREATE POLICY creator_library_storage_worker_select_exact
ON storage.objects FOR SELECT TO private_media_creator_library_storage_worker
USING (
  storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
  AND private_media.creator_library_storage_worker_allows(bucket_id, name)
);

DROP POLICY IF EXISTS creator_library_storage_worker_select_guard ON storage.objects;
CREATE POLICY creator_library_storage_worker_select_guard
ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_creator_library_storage_worker
USING (
  storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
  AND private_media.creator_library_storage_worker_allows(bucket_id, name)
);
