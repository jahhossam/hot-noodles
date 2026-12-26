-- Permit the processing capability to register only the final media rows
-- associated with its current processing lease. This uses the existing
-- public.media_objects registry; it does not create a parallel object table.

GRANT USAGE ON SCHEMA public TO private_media_creator_library_processing_storage_worker;
GRANT SELECT, INSERT ON TABLE public.media_objects
  TO private_media_creator_library_processing_storage_worker;

CREATE OR REPLACE FUNCTION private_media.creator_library_processing_media_registry_allows(
  p_owner_id uuid,
  p_storage_provider text,
  p_storage_account_ref text,
  p_storage_project_ref text,
  p_bucket_name text,
  p_object_key text,
  p_mime_type text,
  p_size_bytes bigint,
  p_checksum_sha256 text,
  p_status text,
  p_storage_connection_id uuid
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
    AND p_owner_id::text = auth.jwt() ->> 'creator_id'
    AND p_storage_provider = 'supabase'
    AND p_storage_account_ref IS NULL
    AND p_storage_project_ref = auth.jwt() ->> 'storage_project_ref'
    AND p_bucket_name = 'creator-library-private'
    AND p_object_key = auth.jwt() ->> 'storage_object_key'
    AND p_mime_type = auth.jwt() ->> 'storage_content_type'
    AND p_size_bytes::text = auth.jwt() ->> 'storage_expected_size_bytes'
    AND p_checksum_sha256 = auth.jwt() ->> 'storage_expected_sha256'
    AND p_status = 'ready'
    AND p_storage_connection_id IS NULL
    AND private_media.creator_library_processing_storage_allows(
      p_bucket_name,
      p_object_key,
      jsonb_build_object('mimetype', p_mime_type, 'size', p_size_bytes)
    ),
    false
  );
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_processing_media_registry_allows(
  uuid, text, text, text, text, text, text, bigint, text, text, uuid
) FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
         private_media_creator_library_worker, private_media_creator_library_storage_worker,
         private_media_creator_library_cleanup_worker;
GRANT EXECUTE ON FUNCTION private_media.creator_library_processing_media_registry_allows(
  uuid, text, text, text, text, text, text, bigint, text, text, uuid
) TO private_media_creator_library_processing_storage_worker;

CREATE OR REPLACE FUNCTION private_media.creator_library_processing_media_registry_guard(
  p_owner_id uuid,
  p_storage_provider text,
  p_storage_account_ref text,
  p_storage_project_ref text,
  p_bucket_name text,
  p_object_key text,
  p_mime_type text,
  p_size_bytes bigint,
  p_checksum_sha256 text,
  p_status text,
  p_storage_connection_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN auth.jwt() ->> 'role' = 'private_media_creator_library_processing_storage_worker'
      THEN private_media.creator_library_processing_media_registry_allows(
        p_owner_id, p_storage_provider, p_storage_account_ref, p_storage_project_ref,
        p_bucket_name, p_object_key, p_mime_type, p_size_bytes, p_checksum_sha256,
        p_status, p_storage_connection_id
      )
    ELSE true
  END;
$function$;

REVOKE ALL ON FUNCTION private_media.creator_library_processing_media_registry_guard(
  uuid, text, text, text, text, text, text, bigint, text, text, uuid
) FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
         private_media_creator_library_worker, private_media_creator_library_storage_worker,
         private_media_creator_library_cleanup_worker;
-- The restrictive RLS guard is safe to call from other roles: it returns true
-- for non-processing roles and never exposes row data.
GRANT EXECUTE ON FUNCTION private_media.creator_library_processing_media_registry_guard(
  uuid, text, text, text, text, text, text, bigint, text, text, uuid
) TO PUBLIC;

DROP POLICY IF EXISTS creator_library_processing_media_select_exact ON public.media_objects;
CREATE POLICY creator_library_processing_media_select_exact
  ON public.media_objects FOR SELECT TO private_media_creator_library_processing_storage_worker
  USING (
    private_media.creator_library_processing_media_registry_allows(
      owner_id, storage_provider, storage_account_ref, storage_project_ref,
      bucket_name, object_key, mime_type, size_bytes, checksum_sha256, status,
      storage_connection_id
    )
  );

DROP POLICY IF EXISTS creator_library_processing_media_insert_exact ON public.media_objects;
CREATE POLICY creator_library_processing_media_insert_exact
  ON public.media_objects FOR INSERT TO private_media_creator_library_processing_storage_worker
  WITH CHECK (
    private_media.creator_library_processing_media_registry_allows(
      owner_id, storage_provider, storage_account_ref, storage_project_ref,
      bucket_name, object_key, mime_type, size_bytes, checksum_sha256, status,
      storage_connection_id
    )
  );

-- Restrictive guards prevent the existing public/unlocked SELECT policy from
-- widening the processing role's visibility beyond its exact active lease.
DROP POLICY IF EXISTS creator_library_processing_media_select_guard ON public.media_objects;
CREATE POLICY creator_library_processing_media_select_guard
  ON public.media_objects AS RESTRICTIVE FOR SELECT TO public
  USING (
    private_media.creator_library_processing_media_registry_guard(
      owner_id, storage_provider, storage_account_ref, storage_project_ref,
      bucket_name, object_key, mime_type, size_bytes, checksum_sha256, status,
      storage_connection_id
    )
  );

DROP POLICY IF EXISTS creator_library_processing_media_insert_guard ON public.media_objects;
CREATE POLICY creator_library_processing_media_insert_guard
  ON public.media_objects AS RESTRICTIVE FOR INSERT TO public
  WITH CHECK (
    private_media.creator_library_processing_media_registry_guard(
      owner_id, storage_provider, storage_account_ref, storage_project_ref,
      bucket_name, object_key, mime_type, size_bytes, checksum_sha256, status,
      storage_connection_id
    )
  );

-- SECURITY INVOKER is intentional: the caller's RLS policies remain in force.
-- The function accepts metadata parameters, but RLS compares every value to
-- the signed JWT and the live processing lease before allowing the insert.
CREATE OR REPLACE FUNCTION public.register_creator_library_media_object(
  p_id uuid,
  p_owner_id uuid,
  p_storage_project_ref text,
  p_object_key text,
  p_mime_type text,
  p_size_bytes bigint,
  p_checksum_sha256 text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_media_id uuid;
BEGIN
  IF p_id IS NULL OR p_owner_id IS NULL OR p_storage_project_ref IS NULL
     OR p_object_key IS NULL OR p_mime_type IS NULL OR p_size_bytes IS NULL
     OR p_checksum_sha256 IS NULL THEN
    RAISE EXCEPTION 'Creator Library media registration metadata is incomplete'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.media_objects (
    id, owner_id, storage_provider, storage_account_ref, storage_project_ref,
    bucket_name, object_key, mime_type, size_bytes, checksum_sha256,
    status, storage_connection_id
  )
  VALUES (
    p_id, p_owner_id, 'supabase', NULL, p_storage_project_ref,
    'creator-library-private', p_object_key, p_mime_type, p_size_bytes, p_checksum_sha256,
    'ready', NULL
  )
  ON CONFLICT (storage_provider, storage_project_ref, bucket_name, object_key)
  DO NOTHING;

  SELECT id INTO v_media_id
  FROM public.media_objects
  WHERE owner_id = p_owner_id
    AND storage_provider = 'supabase'
    AND storage_account_ref IS NULL
    AND storage_project_ref = p_storage_project_ref
    AND bucket_name = 'creator-library-private'
    AND object_key = p_object_key
    AND mime_type = p_mime_type
    AND size_bytes = p_size_bytes
    AND checksum_sha256 = p_checksum_sha256
    AND status = 'ready'
    AND storage_connection_id IS NULL;

  IF v_media_id IS NULL THEN
    RAISE EXCEPTION 'Existing Creator Library media object does not match the active processing output'
      USING ERRCODE = '23514';
  END IF;

  RETURN v_media_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_creator_library_media_object(
  uuid, uuid, text, text, text, bigint, text
) FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
         private_media_creator_library_worker, private_media_creator_library_storage_worker,
         private_media_creator_library_cleanup_worker;
GRANT EXECUTE ON FUNCTION public.register_creator_library_media_object(
  uuid, uuid, text, text, text, bigint, text
) TO private_media_creator_library_processing_storage_worker;

COMMENT ON FUNCTION public.register_creator_library_media_object(
  uuid, uuid, text, text, text, bigint, text
) IS
  'SECURITY INVOKER registration of one exact final Creator Library media object under a live processing lease; returns the existing ID on an exact retry.';
