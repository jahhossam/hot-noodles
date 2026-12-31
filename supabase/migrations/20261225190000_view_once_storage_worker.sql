-- Exact-object Storage access for the isolated View Once processing, validation and moderator-preview workers.
-- Tokens are minted server-side for one operation and one object key, with a maximum
-- lifetime of 60 seconds. No service-role key or Storage signed URL is used.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_storage_worker') THEN
    CREATE ROLE private_media_storage_worker;
  END IF;
END
$role$;
ALTER ROLE private_media_storage_worker NOLOGIN NOINHERIT NOBYPASSRLS;

-- This role deliberately does not inherit anon's broad Storage table grants.
-- Its direct SELECT/INSERT grants and restrictive policies bound it to one signed object.
GRANT private_media_storage_worker TO authenticator;
GRANT USAGE ON SCHEMA storage TO private_media_storage_worker;
GRANT SELECT, INSERT ON TABLE storage.objects TO private_media_storage_worker;

-- Bucket metadata is RLS-protected too. The worker needs to resolve only
-- the private-media bucket when serving exact-object operations.
GRANT SELECT ON TABLE storage.buckets TO private_media_storage_worker;

DROP POLICY IF EXISTS view_once_storage_worker_bucket_select ON storage.buckets;
CREATE POLICY view_once_storage_worker_bucket_select
  ON storage.buckets FOR SELECT TO private_media_storage_worker
  USING (id = 'private-media');

DROP POLICY IF EXISTS view_once_storage_worker_bucket_select_guard ON storage.buckets;
CREATE POLICY view_once_storage_worker_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_storage_worker
  USING (id = 'private-media');

DROP POLICY IF EXISTS view_once_worker_select_exact_object ON storage.objects;
CREATE POLICY view_once_worker_select_exact_object
ON storage.objects FOR SELECT TO private_media_storage_worker
USING (
  storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
  AND auth.jwt() ->> 'storage_operation' = 'select'
  AND bucket_id = auth.jwt() ->> 'storage_bucket'
  AND name = auth.jwt() ->> 'storage_object_key'
);

-- Restrictive guards AND with every permissive policy, including existing PUBLIC policies.
DROP POLICY IF EXISTS view_once_worker_select_scope_guard ON storage.objects;
CREATE POLICY view_once_worker_select_scope_guard
ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_storage_worker
USING (
  storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
  AND auth.jwt() ->> 'storage_operation' = 'select'
  AND bucket_id = auth.jwt() ->> 'storage_bucket'
  AND name = auth.jwt() ->> 'storage_object_key'
);

DROP POLICY IF EXISTS view_once_worker_insert_exact_object ON storage.objects;
CREATE POLICY view_once_worker_insert_exact_object
ON storage.objects FOR INSERT TO private_media_storage_worker
WITH CHECK (
  storage.allow_only_operation('storage.object.upload')
  AND auth.jwt() ->> 'storage_operation' = 'insert'
  AND bucket_id = auth.jwt() ->> 'storage_bucket'
  AND name = auth.jwt() ->> 'storage_object_key'
);

DROP POLICY IF EXISTS view_once_worker_insert_scope_guard ON storage.objects;
CREATE POLICY view_once_worker_insert_scope_guard
ON storage.objects AS RESTRICTIVE FOR INSERT TO private_media_storage_worker
WITH CHECK (
  storage.allow_only_operation('storage.object.upload')
  AND auth.jwt() ->> 'storage_operation' = 'insert'
  AND bucket_id = auth.jwt() ->> 'storage_bucket'
  AND name = auth.jwt() ->> 'storage_object_key'
);
