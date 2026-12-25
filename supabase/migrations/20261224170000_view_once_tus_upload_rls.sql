-- Owner- and session-scoped authorization for direct browser TUS uploads.
-- Supabase evaluates user-JWT Storage RLS on resumable POST/PATCH/DELETE and
-- again at object completion. A stale upload URL therefore cannot outlive the
-- durable View Once upload session's authorization window.
--
-- The bucket is private-media. The only user-writable path is the exact,
-- server-generated staging key already recorded for the authenticated owner.

CREATE OR REPLACE FUNCTION private_media.view_once_upload_session_allows(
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
    p_bucket_id = 'private-media'
    AND p_name LIKE 'staging/view-once/%'
    AND EXISTS (
      SELECT 1
      FROM private_media.view_once_upload_sessions AS s
      JOIN private_media.view_once_statuses AS st
        ON st.id = s.status_id AND st.owner_id = s.owner_id AND st.state = 'active'
      WHERE s.owner_id = (SELECT auth.uid())
        AND s.staging_object_key = p_name
        AND s.state IN ('created', 'receiving')
        AND s.expires_at > statement_timestamp()
        AND s.expected_size BETWEEN 1 AND 52428800
        AND (
          NOT (p_metadata ? 'size')
          OR CASE
            WHEN (p_metadata ->> 'size') ~ '^[0-9]+' AND (p_metadata ->> 'size') !~ '[^0-9]'
              THEN (p_metadata ->> 'size')::bigint <= s.expected_size
            ELSE false
          END
        )
        AND (
          NOT (p_metadata ? 'mimetype')
          OR p_metadata ->> 'mimetype' = 'video/mp4'
        )
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION private_media.view_once_upload_session_allows(text, text, jsonb)
  TO authenticated, anon;

-- TUS HEAD requests and UPDATE row visibility require an owner-scoped
-- SELECT policy. This also permits the owner to inspect only their own active
-- quarantine object; it does not expose other users' staging paths.
DROP POLICY IF EXISTS view_once_authenticated_tus_select ON storage.objects;
CREATE POLICY view_once_authenticated_tus_select
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'private-media'
    AND name LIKE 'staging/view-once/%'
    AND private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS view_once_authenticated_tus_select_guard ON storage.objects;
CREATE POLICY view_once_authenticated_tus_select_guard
  ON storage.objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    bucket_id <> 'private-media'
    OR name NOT LIKE 'staging/view-once/%'
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );

-- Permissive policies grant only the intended staging operation. The
-- restrictive guards below also constrain any pre-existing broad PUBLIC
-- Storage policies without changing unrelated buckets or object prefixes.
DROP POLICY IF EXISTS view_once_authenticated_tus_insert ON storage.objects;
CREATE POLICY view_once_authenticated_tus_insert
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'private-media'
    AND name LIKE 'staging/view-once/%'
    AND private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS view_once_authenticated_tus_update ON storage.objects;
CREATE POLICY view_once_authenticated_tus_update
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'private-media'
    AND name LIKE 'staging/view-once/%'
    AND private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  )
  WITH CHECK (
    bucket_id = 'private-media'
    AND name LIKE 'staging/view-once/%'
    AND private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS view_once_authenticated_tus_insert_guard ON storage.objects;
CREATE POLICY view_once_authenticated_tus_insert_guard
  ON storage.objects AS RESTRICTIVE FOR INSERT TO public
  WITH CHECK (
    bucket_id <> 'private-media'
    OR name NOT LIKE 'staging/view-once/%'
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );

-- A broad pre-existing UPDATE policy must not let a user move their
-- staging object into a public or otherwise less-restricted prefix.
CREATE OR REPLACE FUNCTION private_media.protect_view_once_staging_object()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $trigger$
BEGIN
  -- The trusted gateway uses the server-only Storage service credential to
  -- promote verified staging objects into the private quarantine prefix.
  IF (SELECT auth.role()) = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF OLD.bucket_id = 'private-media' AND OLD.name LIKE 'staging/view-once/%' THEN
    IF NEW.bucket_id IS DISTINCT FROM OLD.bucket_id
       OR NEW.name IS DISTINCT FROM OLD.name THEN
      RAISE EXCEPTION 'View Once staging object paths are immutable'
        USING ERRCODE = '42501';
    END IF;
    IF NOT private_media.view_once_upload_session_allows(NEW.bucket_id, NEW.name, NEW.metadata) THEN
      RAISE EXCEPTION 'View Once upload session is no longer active'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$trigger$;

REVOKE ALL ON FUNCTION private_media.protect_view_once_staging_object()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS protect_view_once_staging_object ON storage.objects;
CREATE TRIGGER protect_view_once_staging_object
  BEFORE UPDATE ON storage.objects
  FOR EACH ROW
  EXECUTE FUNCTION private_media.protect_view_once_staging_object();

DROP POLICY IF EXISTS view_once_authenticated_tus_delete_guard ON storage.objects;
CREATE POLICY view_once_authenticated_tus_delete_guard
  ON storage.objects AS RESTRICTIVE FOR DELETE TO public
  USING (
    bucket_id <> 'private-media'
    OR name NOT LIKE 'staging/view-once/%'
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );

DROP POLICY IF EXISTS view_once_authenticated_tus_update_guard ON storage.objects;
CREATE POLICY view_once_authenticated_tus_update_guard
  ON storage.objects AS RESTRICTIVE FOR UPDATE TO public
  USING (
    bucket_id <> 'private-media'
    OR name NOT LIKE 'staging/view-once/%'
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  )
  WITH CHECK (
    bucket_id <> 'private-media'
    OR name NOT LIKE 'staging/view-once/%'
    OR private_media.view_once_upload_session_allows(bucket_id, name, metadata)
  );
