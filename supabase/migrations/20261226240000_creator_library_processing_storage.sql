-- Private final-media bucket and exact-lease processing-worker Storage capability.
-- The processing role may read one staging source and create/read only the
-- deterministic final video/poster objects for its current database lease.
-- It cannot update or delete Storage objects.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'creator-library-private',
  'creator-library-private',
  false,
  2000000000,
  ARRAY['video/mp4', 'image/jpeg']::text[]
)
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DO $role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'private_media_creator_library_processing_storage_worker'
  ) THEN
    CREATE ROLE private_media_creator_library_processing_storage_worker
      NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$role$;
ALTER ROLE private_media_creator_library_processing_storage_worker
  NOLOGIN NOINHERIT NOBYPASSRLS;

GRANT private_media_creator_library_processing_storage_worker TO authenticator;
GRANT USAGE ON SCHEMA storage, private_media, auth
  TO private_media_creator_library_processing_storage_worker;
GRANT SELECT, INSERT ON TABLE storage.objects
  TO private_media_creator_library_processing_storage_worker;
GRANT SELECT ON TABLE storage.buckets
  TO private_media_creator_library_processing_storage_worker;
GRANT EXECUTE ON FUNCTION auth.jwt()
  TO private_media_creator_library_processing_storage_worker;
GRANT EXECUTE ON FUNCTION storage.allow_any_operation(text[])
  TO private_media_creator_library_processing_storage_worker;
GRANT EXECUTE ON FUNCTION storage.allow_only_operation(text)
  TO private_media_creator_library_processing_storage_worker;

-- Existing restrictive Storage policies evaluate their helper functions for
-- every bucket. These View Once helpers return false for this dedicated role;
-- the grants allow those unrelated policies to fail closed without errors.
GRANT EXECUTE ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  TO private_media_creator_library_processing_storage_worker;
GRANT EXECUTE ON FUNCTION private_media.view_once_cleanup_storage_delete_allows(text, text)
  TO private_media_creator_library_processing_storage_worker;

CREATE OR REPLACE FUNCTION private_media.creator_library_processing_storage_allows(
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
    auth.jwt() ->> 'role' = 'private_media_creator_library_processing_storage_worker'
    AND auth.jwt() ->> 'storage_operation' IN ('select', 'insert')
    AND p_bucket_id = auth.jwt() ->> 'storage_bucket'
    AND p_name = auth.jwt() ->> 'storage_object_key'
    AND EXISTS (
      SELECT 1
      FROM private_media.creator_library_upload_sessions AS s
      JOIN private_media.creator_library_processing_jobs AS j
        ON j.upload_session_id = s.id
      WHERE s.id::text = auth.jwt() ->> 'creator_library_upload_session_id'
        AND s.creator_id::text = auth.jwt() ->> 'creator_id'
        AND j.id::text = auth.jwt() ->> 'creator_library_processing_job_id'
        AND j.lease_token::text = auth.jwt() ->> 'creator_library_processing_lease_token'
        AND j.state = 'processing'
        AND j.leased_until > statement_timestamp()
        AND s.state = 'processing'
        AND CASE
          WHEN p_bucket_id = 'creator-library-staging' THEN
            auth.jwt() ->> 'storage_operation' = 'select'
            AND p_name = s.staging_object_key
            AND auth.jwt() ->> 'storage_content_type' = s.expected_content_type
            AND auth.jwt() ->> 'storage_expected_size_bytes' = s.expected_size_bytes::text
            AND auth.jwt() ->> 'storage_expected_sha256' = s.uploaded_sha256
          WHEN p_bucket_id = 'creator-library-private' THEN
            (
              (p_name = s.creator_id::text || '/' || s.id::text || '/video.mp4'
                AND auth.jwt() ->> 'storage_content_type' = 'video/mp4')
              OR
              (p_name = s.creator_id::text || '/' || s.id::text || '/poster.jpg'
                AND auth.jwt() ->> 'storage_content_type' = 'image/jpeg')
            )
            AND auth.jwt() ->> 'storage_expected_sha256' ~ '^[0-9a-f]{64}$'
            AND (
              auth.jwt() ->> 'storage_operation' = 'select'
              OR (
                auth.jwt() ->> 'storage_operation' = 'insert'
                AND (
                  NOT COALESCE(p_metadata ? 'mimetype', false)
                  OR p_metadata ->> 'mimetype' = auth.jwt() ->> 'storage_content_type'
                )
                AND (
                  NOT COALESCE(p_metadata ? 'size', false)
                  OR CASE
                    WHEN (p_metadata ->> 'size') ~ '^[0-9]+$'
                      THEN (p_metadata ->> 'size')::bigint =
                        (auth.jwt() ->> 'storage_expected_size_bytes')::bigint
                    ELSE false
                  END
                )
              )
            )
          ELSE false
        END
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_processing_storage_allows(text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_creator_library_worker, private_media_creator_library_storage_worker,
       private_media_creator_library_cleanup_worker;
-- Safe boolean policy helper: only the exact live processing lease and
-- deterministic source/output object paths can return true.
GRANT EXECUTE ON FUNCTION private_media.creator_library_processing_storage_allows(text, text, jsonb)
  TO PUBLIC;

DROP POLICY IF EXISTS creator_library_processing_worker_bucket_select ON storage.buckets;
CREATE POLICY creator_library_processing_worker_bucket_select
  ON storage.buckets FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (id IN ('creator-library-staging', 'creator-library-private'));

DROP POLICY IF EXISTS creator_library_processing_worker_bucket_select_guard ON storage.buckets;
CREATE POLICY creator_library_processing_worker_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (id IN ('creator-library-staging', 'creator-library-private'));

DROP POLICY IF EXISTS creator_library_processing_worker_select_exact ON storage.objects;
CREATE POLICY creator_library_processing_worker_select_exact
  ON storage.objects FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (
    storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
    AND auth.jwt() ->> 'storage_operation' = 'select'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_processing_worker_select_guard ON storage.objects;
CREATE POLICY creator_library_processing_worker_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (
    storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
    AND auth.jwt() ->> 'storage_operation' = 'select'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_processing_worker_insert_exact ON storage.objects;
CREATE POLICY creator_library_processing_worker_insert_exact
  ON storage.objects FOR INSERT TO private_media_creator_library_processing_storage_worker
  WITH CHECK (
    storage.allow_only_operation('storage.object.upload')
    AND auth.jwt() ->> 'storage_operation' = 'insert'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_processing_worker_insert_guard ON storage.objects;
CREATE POLICY creator_library_processing_worker_insert_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO private_media_creator_library_processing_storage_worker
  WITH CHECK (
    storage.allow_only_operation('storage.object.upload')
    AND auth.jwt() ->> 'storage_operation' = 'insert'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

-- Add the processing worker to the existing staging read guard. Its capability
-- is still limited by the helper to the current processing lease.
DROP POLICY IF EXISTS creator_library_tus_select_guard ON storage.objects;
CREATE POLICY creator_library_tus_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_storage_worker'
        THEN private_media.creator_library_storage_worker_allows(bucket_id, name)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_cleanup_worker'
        THEN private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

-- Final media is private to the processing worker during its exact active job.
-- There is no browser read policy and no Storage update/delete capability.
DROP POLICY IF EXISTS creator_library_final_media_select_guard ON storage.objects;
CREATE POLICY creator_library_final_media_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-private' THEN true
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_final_media_insert_guard ON storage.objects;
CREATE POLICY creator_library_final_media_insert_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO public
  WITH CHECK (
    CASE
      WHEN bucket_id <> 'creator-library-private' THEN true
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_final_media_update_guard ON storage.objects;
CREATE POLICY creator_library_final_media_update_guard
  ON storage.objects AS RESTRICTIVE FOR UPDATE TO public
  USING (bucket_id <> 'creator-library-private')
  WITH CHECK (bucket_id <> 'creator-library-private');

DROP POLICY IF EXISTS creator_library_final_media_delete_guard ON storage.objects;
CREATE POLICY creator_library_final_media_delete_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO public
  USING (bucket_id <> 'creator-library-private');

COMMENT ON FUNCTION private_media.creator_library_processing_storage_allows(text, text, jsonb) IS
  'Exact active Creator Library processing lease authorization for one staging source or deterministic final video/poster object.';

            AND (
              auth.jwt() ->> 'storage_operation' IN ('select', 'insert')
              AND (
                auth.jwt() ->> 'storage_operation' = 'select'
                OR auth.jwt() ->> 'storage_operation' = 'insert'
              )
            )
            AND (
              auth.jwt() ->> 'storage_operation' = 'select'
              OR (
                auth.jwt() ->> 'storage_operation' = 'insert'
                AND (
                  NOT COALESCE(p_metadata ? 'mimetype', false)
                  OR p_metadata ->> 'mimetype' = auth.jwt() ->> 'storage_content_type'
                )
                AND (
                  NOT COALESCE(p_metadata ? 'size', false)
                  OR CASE
                    WHEN (p_metadata ->> 'size') ~ '^[0-9]+$'
                      THEN (p_metadata ->> 'size')::bigint =
                        (auth.jwt() ->> 'storage_expected_size_bytes')::bigint
                    ELSE false
                  END
                )
              )
            )
          ELSE false
        END
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_processing_storage_allows(text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_creator_library_worker, private_media_creator_library_storage_worker,
       private_media_creator_library_cleanup_worker;
-- Safe boolean policy helper: only the exact live processing lease and
-- deterministic source/output object paths can return true.
GRANT EXECUTE ON FUNCTION private_media.creator_library_processing_storage_allows(text, text, jsonb)
  TO PUBLIC;

DROP POLICY IF EXISTS creator_library_processing_worker_bucket_select ON storage.buckets;
CREATE POLICY creator_library_processing_worker_bucket_select
  ON storage.buckets FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (id IN ('creator-library-staging', 'creator-library-private'));

DROP POLICY IF EXISTS creator_library_processing_worker_bucket_select_guard ON storage.buckets;
CREATE POLICY creator_library_processing_worker_bucket_select_guard
  ON storage.buckets AS RESTRICTIVE FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (id IN ('creator-library-staging', 'creator-library-private'));

DROP POLICY IF EXISTS creator_library_processing_worker_select_exact ON storage.objects;
CREATE POLICY creator_library_processing_worker_select_exact
  ON storage.objects FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (
    storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
    AND auth.jwt() ->> 'storage_operation' = 'select'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_processing_worker_select_guard ON storage.objects;
CREATE POLICY creator_library_processing_worker_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (
    storage.allow_any_operation(ARRAY['storage.object.get_authenticated', 'storage.object.get_authenticated_info'])
    AND auth.jwt() ->> 'storage_operation' = 'select'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_processing_worker_insert_exact ON storage.objects;
CREATE POLICY creator_library_processing_worker_insert_exact
  ON storage.objects FOR INSERT TO private_media_creator_library_processing_storage_worker
  WITH CHECK (
    storage.allow_only_operation('storage.object.upload')
    AND auth.jwt() ->> 'storage_operation' = 'insert'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_processing_worker_insert_guard ON storage.objects;
CREATE POLICY creator_library_processing_worker_insert_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO private_media_creator_library_processing_storage_worker
  WITH CHECK (
    storage.allow_only_operation('storage.object.upload')
    AND auth.jwt() ->> 'storage_operation' = 'insert'
    AND private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
  );

-- Add the processing worker to the existing staging read guard. Its capability
-- is still limited by the helper to the current processing lease.
DROP POLICY IF EXISTS creator_library_tus_select_guard ON storage.objects;
CREATE POLICY creator_library_tus_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_storage_worker'
        THEN private_media.creator_library_storage_worker_allows(bucket_id, name)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_cleanup_worker'
        THEN private_media.creator_library_cleanup_storage_delete_allows(bucket_id, name)
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

-- Final media is private to the processing worker during its exact active job.
-- There is no browser read policy and no Storage update/delete capability.
DROP POLICY IF EXISTS creator_library_final_media_select_guard ON storage.objects;
CREATE POLICY creator_library_final_media_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-private' THEN true
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_final_media_insert_guard ON storage.objects;
CREATE POLICY creator_library_final_media_insert_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO public
  WITH CHECK (
    CASE
      WHEN bucket_id <> 'creator-library-private' THEN true
      WHEN (SELECT auth.role()) = 'private_media_creator_library_processing_storage_worker'
        THEN private_media.creator_library_processing_storage_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_final_media_update_guard ON storage.objects;
CREATE POLICY creator_library_final_media_update_guard
  ON storage.objects AS RESTRICTIVE FOR UPDATE TO public
  USING (bucket_id <> 'creator-library-private')
  WITH CHECK (bucket_id <> 'creator-library-private');

DROP POLICY IF EXISTS creator_library_final_media_delete_guard ON storage.objects;
CREATE POLICY creator_library_final_media_delete_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO public
  USING (bucket_id <> 'creator-library-private');

COMMENT ON FUNCTION private_media.creator_library_processing_storage_allows(text, text, jsonb) IS
  'Exact active Creator Library processing lease authorization for one staging source or deterministic final video/poster object.';
