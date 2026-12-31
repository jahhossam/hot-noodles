-- Exact-object Storage DELETE authorization for the independent upload-cleanup worker.
-- A short-lived JWT is insufficient by itself: every DELETE must also match
-- a currently leased database cleanup job and its exact captured staging key.

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_cleanup_storage_worker') THEN
    CREATE ROLE private_media_cleanup_storage_worker;
  END IF;
END
$role$;
ALTER ROLE private_media_cleanup_storage_worker NOLOGIN INHERIT NOBYPASSRLS;
-- Supabase Storage's authenticator role pattern requires inheriting anon's
-- baseline API grants. Restrictive RLS policies below deny every non-delete
-- object operation for this role.
GRANT anon TO private_media_cleanup_storage_worker;
GRANT private_media_cleanup_storage_worker TO authenticator;
GRANT USAGE ON SCHEMA storage, private_media, auth TO private_media_cleanup_storage_worker;
GRANT EXECUTE ON FUNCTION auth.jwt() TO private_media_cleanup_storage_worker;
GRANT EXECUTE ON FUNCTION storage.allow_only_operation(text) TO private_media_cleanup_storage_worker;
GRANT SELECT ON TABLE storage.buckets TO private_media_cleanup_storage_worker;

-- Storage's bucket lookup is also protected by RLS. Expose only the
-- private-media bucket required for exact-object cleanup requests.
DROP POLICY IF EXISTS view_once_cleanup_worker_bucket_select ON storage.buckets;
CREATE POLICY view_once_cleanup_worker_bucket_select
  ON storage.buckets FOR SELECT TO private_media_cleanup_storage_worker
  USING (id = 'private-media');

DROP POLICY IF EXISTS view_once_cleanup_worker_bucket_select_guard ON storage.buckets;
CREATE POLICY view_once_cleanup_worker_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_cleanup_storage_worker
  USING (id = 'private-media');
GRANT DELETE ON TABLE storage.objects TO private_media_cleanup_storage_worker;
-- The Storage API may select the target row while executing DELETE. RLS
-- limits that SELECT to the exact active cleanup lease and delete operation.
GRANT SELECT ON TABLE storage.objects TO private_media_cleanup_storage_worker;

CREATE OR REPLACE FUNCTION private_media.view_once_cleanup_storage_delete_allows(
  p_bucket_id text,
  p_name text
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(
    p_bucket_id = 'private-media'
    AND (SELECT auth.jwt() ->> 'role') = 'private_media_cleanup_storage_worker'
    AND (SELECT auth.jwt() ->> 'storage_operation') = 'delete'
    AND (SELECT auth.jwt() ->> 'storage_bucket') = p_bucket_id
    AND (SELECT auth.jwt() ->> 'storage_object_key') = p_name
    AND (SELECT auth.jwt() ->> 'cleanup_job_id') IS NOT NULL
    AND (SELECT auth.jwt() ->> 'cleanup_lease_token') IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM private_media.view_once_upload_cleanup_jobs AS j
      WHERE j.id::text = (SELECT auth.jwt() ->> 'cleanup_job_id')
        AND j.state = 'processing'
        AND j.lease_token::text = (SELECT auth.jwt() ->> 'cleanup_lease_token')
        AND j.leased_until > statement_timestamp()
        AND (
          j.staging_object_key = p_name
          OR j.cover_staging_object_key = p_name
        )
    ),
    false
  );
$function$;

-- The helper only reveals whether the current JWT matches one active lease.
-- It cannot read or mutate the cleanup queue.
REVOKE ALL ON FUNCTION private_media.view_once_cleanup_storage_delete_allows(text, text)
  FROM anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.view_once_cleanup_storage_delete_allows(text, text)
  TO PUBLIC;
GRANT EXECUTE ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  TO private_media_cleanup_storage_worker;

DROP POLICY IF EXISTS view_once_cleanup_select_for_delete ON storage.objects;
CREATE POLICY view_once_cleanup_select_for_delete
  ON storage.objects FOR SELECT TO private_media_cleanup_storage_worker
  USING (
    storage.allow_only_operation('storage.object.delete')
    AND private_media.view_once_cleanup_storage_delete_allows(bucket_id, name)
  );

DROP POLICY IF EXISTS view_once_cleanup_select_scope_guard ON storage.objects;
CREATE POLICY view_once_cleanup_select_scope_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_cleanup_storage_worker
  USING (
    storage.allow_only_operation('storage.object.delete')
    AND private_media.view_once_cleanup_storage_delete_allows(bucket_id, name)
  );

DROP POLICY IF EXISTS view_once_cleanup_insert_scope_guard ON storage.objects;
CREATE POLICY view_once_cleanup_insert_scope_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO private_media_cleanup_storage_worker
  WITH CHECK (false);

DROP POLICY IF EXISTS view_once_cleanup_update_scope_guard ON storage.objects;
CREATE POLICY view_once_cleanup_update_scope_guard
  ON storage.objects AS RESTRICTIVE FOR UPDATE TO private_media_cleanup_storage_worker
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS view_once_cleanup_delete_exact_object ON storage.objects;
CREATE POLICY view_once_cleanup_delete_exact_object
  ON storage.objects FOR DELETE TO private_media_cleanup_storage_worker
  USING (
    storage.allow_only_operation('storage.object.delete')
    AND (SELECT auth.jwt() ->> 'storage_operation') = 'delete'
    AND bucket_id = 'private-media'
    AND bucket_id = (SELECT auth.jwt() ->> 'storage_bucket')
    AND name = (SELECT auth.jwt() ->> 'storage_object_key')
    AND private_media.view_once_cleanup_storage_delete_allows(bucket_id, name)
  );

-- A DELETE operation also needs SELECT on storage.objects. The earlier
-- TUS restrictive SELECT guard only allowed active upload sessions, so it
-- must explicitly recognize the same exact active cleanup lease.
DROP POLICY IF EXISTS view_once_authenticated_tus_select_guard ON storage.objects;
CREATE POLICY view_once_authenticated_tus_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    bucket_id <> 'private-media'
    OR (
      name NOT LIKE 'staging/view-once/%'
      AND name NOT LIKE 'staging/view-once-covers/%'
    )
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
    OR private_media.view_once_cleanup_storage_delete_allows(bucket_id, name)
  );

DROP POLICY IF EXISTS view_once_cleanup_delete_scope_guard ON storage.objects;
CREATE POLICY view_once_cleanup_delete_scope_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO private_media_cleanup_storage_worker
  USING (
    storage.allow_only_operation('storage.object.delete')
    AND private_media.view_once_cleanup_storage_delete_allows(bucket_id, name)
  );

-- Existing broad PUBLIC policies must not bypass the active-session or
-- active-cleanup-lease checks for either View Once staging prefix.
DROP POLICY IF EXISTS view_once_authenticated_tus_delete_guard ON storage.objects;
CREATE POLICY view_once_authenticated_tus_delete_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO public
  USING (
    bucket_id <> 'private-media'
    OR (
      name NOT LIKE 'staging/view-once/%'
      AND name NOT LIKE 'staging/view-once-covers/%'
    )
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
    OR private_media.view_once_cleanup_storage_delete_allows(bucket_id, name)
  );
