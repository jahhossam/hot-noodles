-- Creator Library direct-to-Storage TUS authorization.
-- Browser uploads use the creator's own Supabase Auth JWT. No service-role
-- key or worker JWT is ever returned to the browser.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'creator-library-staging',
  'creator-library-staging',
  false,
  2000000000,
  ARRAY['video/mp4', 'video/quicktime', 'video/webm']::text[]
)
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION private_media.creator_library_upload_session_allows(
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
    p_bucket_id = 'creator-library-staging'
    AND EXISTS (
      SELECT 1
      FROM private_media.creator_library_upload_sessions AS s
      WHERE s.creator_id = (SELECT auth.uid())
        AND s.staging_bucket = p_bucket_id
        AND s.staging_object_key = p_name
        AND p_name = s.creator_id::text || '/' || s.id::text || '/source'
        AND s.state IN ('created', 'uploading')
        AND s.expires_at > statement_timestamp()
        AND s.expected_size_bytes BETWEEN 1 AND 2000000000
        AND s.expected_content_type IN ('video/mp4', 'video/quicktime', 'video/webm')
        AND (
          NOT (p_metadata ? 'mimetype')
          OR p_metadata ->> 'mimetype' = s.expected_content_type
        )
        AND (
          NOT (p_metadata ? 'size')
          OR CASE
            WHEN (p_metadata ->> 'size') ~ '^[0-9]+$'
              THEN (p_metadata ->> 'size')::bigint = s.expected_size_bytes
            ELSE false
          END
        )
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_upload_session_allows(text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
-- This boolean helper is safe for policy evaluation by other Storage roles:
-- auth.uid() binds it to the caller's own creator session; service workers
-- without that creator identity always receive false.
GRANT EXECUTE ON FUNCTION private_media.creator_library_upload_session_allows(text, text, jsonb)
  TO PUBLIC;

DROP POLICY IF EXISTS creator_library_authenticated_tus_select ON storage.objects;
CREATE POLICY creator_library_authenticated_tus_select
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'creator-library-staging'
    AND private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_authenticated_tus_insert ON storage.objects;
CREATE POLICY creator_library_authenticated_tus_insert
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'creator-library-staging'
    AND private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS creator_library_authenticated_tus_update ON storage.objects;
CREATE POLICY creator_library_authenticated_tus_update
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'creator-library-staging'
    AND private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
  )
  WITH CHECK (
    bucket_id = 'creator-library-staging'
    AND private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
  );

-- Restrictive guards make unrelated broad Storage policies unable to widen
-- access to this staging bucket. There is intentionally no authenticated
-- DELETE policy; cancellation and expiry cleanup are separate worker actions.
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
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_tus_insert_guard ON storage.objects;
CREATE POLICY creator_library_tus_insert_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO public
  WITH CHECK (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_tus_update_guard ON storage.objects;
CREATE POLICY creator_library_tus_update_guard
  ON storage.objects AS RESTRICTIVE FOR UPDATE TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      ELSE false
    END
  )
  WITH CHECK (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

DROP POLICY IF EXISTS creator_library_tus_delete_guard ON storage.objects;
CREATE POLICY creator_library_tus_delete_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO public
  USING (
    CASE
      WHEN bucket_id <> 'creator-library-staging' THEN true
      WHEN (SELECT auth.role()) = 'authenticated'
        THEN private_media.creator_library_upload_session_allows(bucket_id, name, metadata)
      ELSE false
    END
  );

CREATE OR REPLACE FUNCTION private_media.protect_creator_library_staging_object()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $trigger$
BEGIN
  IF (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF OLD.bucket_id = 'creator-library-staging' THEN
    IF NEW.bucket_id IS DISTINCT FROM OLD.bucket_id
       OR NEW.name IS DISTINCT FROM OLD.name THEN
      RAISE EXCEPTION 'Creator Library staging object paths are immutable'
        USING ERRCODE = '42501';
    END IF;
    IF NOT private_media.creator_library_upload_session_allows(NEW.bucket_id, NEW.name, NEW.metadata) THEN
      RAISE EXCEPTION 'Creator Library upload session is no longer active'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$trigger$;

REVOKE ALL ON FUNCTION private_media.protect_creator_library_staging_object()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS protect_creator_library_staging_object ON storage.objects;
CREATE TRIGGER protect_creator_library_staging_object
  BEFORE UPDATE ON storage.objects
  FOR EACH ROW
  EXECUTE FUNCTION private_media.protect_creator_library_staging_object();
