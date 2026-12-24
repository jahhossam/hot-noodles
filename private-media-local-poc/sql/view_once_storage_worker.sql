-- Reference-only Supabase Storage role and exact-object policies.
-- Apply only after confirming the project's supported JWT signing-key mechanism.
-- The backend token issuer must mint a <=60-second JWT per operation with:
-- role=private_media_storage_worker
-- storage_operation=select|insert
-- storage_bucket=<configured private bucket id>
-- storage_object_key=<one exact object key>
-- Never put a service-role/secret API key in this worker.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_storage_worker') THEN
    CREATE ROLE private_media_storage_worker;
  END IF;
END
$role$;
ALTER ROLE private_media_storage_worker NOLOGIN INHERIT NOBYPASSRLS;

-- Supabase custom-role pattern: authenticator may assume this role; it inherits
-- anon's baseline API grants. RLS below still restricts the actual object rows.
GRANT anon TO private_media_storage_worker;
GRANT private_media_storage_worker TO authenticator;
GRANT USAGE ON SCHEMA storage TO private_media_storage_worker;
GRANT SELECT, INSERT ON TABLE storage.objects TO private_media_storage_worker;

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
