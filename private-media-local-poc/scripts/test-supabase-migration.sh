#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point to an empty disposable PostgreSQL database}"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator NOLOGIN;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE);
CREATE TABLE public.media_objects (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_provider text NOT NULL DEFAULT 'supabase',
  storage_account_ref text,
  storage_project_ref text,
  storage_connection_id uuid,
  bucket_name text NOT NULL DEFAULT 'private-media',
  object_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  checksum_sha256 text,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('uploading','ready','moving','missing','deleted')),
  UNIQUE (storage_provider, storage_project_ref, bucket_name, object_key)
);
ALTER TABLE public.media_objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION auth.uid() RETURNS uuid
  LANGUAGE sql STABLE
  AS $auth_uid$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $auth_uid$;
CREATE FUNCTION auth.role() RETURNS text
  LANGUAGE sql STABLE
  AS $auth_role$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $auth_role$;
CREATE FUNCTION auth.jwt() RETURNS jsonb
  LANGUAGE sql STABLE
  AS $auth_jwt$ SELECT COALESCE(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $auth_jwt$;
CREATE SCHEMA storage;
CREATE FUNCTION storage.allow_only_operation(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $allow$ SELECT true $allow$;
CREATE FUNCTION storage.allow_any_operation(text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $allow$ SELECT true $allow$;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (
  bucket_id text NOT NULL,
  name text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_id uuid
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated, anon;
-- Simulate an existing broad permissive policy; restrictive guards must
-- prevent it from widening View Once staging access.
CREATE POLICY test_existing_public_insert ON storage.objects
  AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY test_existing_public_update ON storage.objects
  AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true) WITH CHECK (true);
CREATE POLICY test_existing_public_delete ON storage.objects
  AS PERMISSIVE FOR DELETE TO PUBLIC USING (true);
SQL

# Apply only the private-media gateway schema chain. Other application migrations
# (for example media cleanup) require unrelated public tables and are tested by
# their owning migration pipeline, not this isolated gateway database.
for migration_file in \
  supabase/migrations/20261223211148_private_media_gateway_access.sql \
  supabase/migrations/20261224000215_view_once_state_machine.sql \
  supabase/migrations/20261224005218_view_once_upload_sessions.sql \
  supabase/migrations/20261224120000_view_once_processing_queue.sql \
  supabase/migrations/20261224143000_view_once_processed_state.sql \
  supabase/migrations/20261224170000_view_once_tus_upload_rls.sql \
  supabase/migrations/20261225120000_view_once_upload_cleanup_queue.sql \
  supabase/migrations/20261225130000_view_once_upload_cleanup_storage.sql \
  supabase/migrations/20261225190000_view_once_storage_worker.sql \
  supabase/migrations/20261225140000_view_once_publication_approval_gate.sql \
  supabase/migrations/20261225150000_view_once_moderator_review_functions.sql \
  supabase/migrations/20261225160000_view_once_technical_validation.sql \
  supabase/migrations/20261225170000_view_once_moderation_decision_guard.sql \
  supabase/migrations/20261225180000_view_once_moderator_provisioning_audit.sql \
  supabase/migrations/20261225200000_creator_library_durable_access_state.sql \
  supabase/migrations/20261225210000_creator_library_reports.sql \
  supabase/migrations/20261226200000_creator_library_video_pipeline.sql \
  supabase/migrations/20261226205000_creator_library_storage_worker.sql \
  supabase/migrations/20261226210000_creator_library_tus_storage_rls.sql \
  supabase/migrations/20261226220000_creator_library_upload_cleanup.sql \
  supabase/migrations/20261226240000_creator_library_processing_storage.sql \
  supabase/migrations/20261226250000_creator_library_media_registry_registration.sql
do
  echo "Applying $migration_file"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration_file"
done

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $verify$
DECLARE
  gateway_login boolean;
  gateway_inherit boolean;
  gateway_bypassrls boolean;
BEGIN
  SELECT rolcanlogin, rolinherit, rolbypassrls
    INTO gateway_login, gateway_inherit, gateway_bypassrls
  FROM pg_roles WHERE rolname = 'private_media_gateway';

  IF gateway_login OR gateway_inherit OR gateway_bypassrls THEN
    RAISE EXCEPTION 'gateway role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
  END IF;

  IF (SELECT rolcanlogin OR rolinherit OR rolbypassrls
      FROM pg_roles WHERE rolname='private_media_validator') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'validator role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
  END IF;

  IF (SELECT count(*) FROM pg_class
      WHERE oid IN (
        'private_media.creator_memberships'::regclass,
        'private_media.playback_sessions'::regclass,
        'private_media.view_once_statuses'::regclass,
        'private_media.view_once_clips'::regclass,
        'private_media.view_once_claims'::regclass,
        'private_media.view_once_replies'::regclass,
        'private_media.view_once_upload_sessions'::regclass,
        'private_media.view_once_processing_jobs'::regclass,
        'private_media.view_once_upload_cleanup_jobs'::regclass,
        'private_media.view_once_moderators'::regclass,
        'private_media.view_once_moderator_audit'::regclass,
        'private_media.view_once_validation_jobs'::regclass,
        'private_media.creator_library_download_grants'::regclass,
        'private_media.creator_library_access_audit'::regclass,
        'private_media.creator_library_reports'::regclass,
        'private_media.creator_library_report_review_history'::regclass,
        'private_media.creator_library_upload_sessions'::regclass,
        'private_media.creator_library_processing_jobs'::regclass,
        'private_media.creator_library_assets'::regclass,
        'private_media.creator_library_upload_cleanup_jobs'::regclass
      ) AND relrowsecurity AND relforcerowsecurity) <> 20 THEN
    RAISE EXCEPTION 'RLS and FORCE RLS must be enabled on all twenty private-media tables';
  END IF;

  IF has_schema_privilege('anon', 'private_media', 'USAGE')
     OR has_schema_privilege('authenticated', 'private_media', 'USAGE')
     OR has_schema_privilege('service_role', 'private_media', 'USAGE') THEN
    RAISE EXCEPTION 'an API role unexpectedly has private_media schema USAGE';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[
      'private_media.creator_memberships',
      'private_media.playback_sessions',
      'private_media.view_once_statuses',
      'private_media.view_once_clips',
      'private_media.view_once_claims',
      'private_media.view_once_upload_sessions',
      'private_media.view_once_moderators',
      'private_media.view_once_validation_jobs'
    ]) AS t(table_name)
    WHERE has_table_privilege('anon', t.table_name, 'SELECT')
       OR has_table_privilege('authenticated', t.table_name, 'SELECT')
       OR has_table_privilege('service_role', t.table_name, 'SELECT')
  ) THEN
    RAISE EXCEPTION 'an API role unexpectedly has private-media table SELECT';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_download_grants', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_download_grants', 'INSERT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_download_grants', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_download_grants', 'DELETE')
     OR has_table_privilege('anon', 'private_media.creator_library_download_grants', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.creator_library_download_grants', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.creator_library_download_grants', 'SELECT') THEN
    RAISE EXCEPTION 'download grant privileges are broader than trusted gateway SELECT/INSERT/UPDATE';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_access_audit', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_access_audit', 'INSERT')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_access_audit', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_access_audit', 'DELETE')
     OR NOT has_sequence_privilege('private_media_gateway',
       'private_media.creator_library_access_audit_sequence_seq', 'USAGE')
     OR has_table_privilege('anon', 'private_media.creator_library_access_audit', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.creator_library_access_audit', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.creator_library_access_audit', 'SELECT') THEN
    RAISE EXCEPTION 'access audit must be append-only and private to the trusted gateway';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_reports', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_reports', 'INSERT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_reports', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_reports', 'DELETE')
     OR has_table_privilege('anon', 'private_media.creator_library_reports', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.creator_library_reports', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.creator_library_reports', 'SELECT') THEN
    RAISE EXCEPTION 'report privileges must be private to the trusted gateway';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_report_review_history', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_report_review_history', 'INSERT')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_report_review_history', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_report_review_history', 'DELETE')
     OR NOT has_sequence_privilege('private_media_gateway',
       'private_media.creator_library_report_review_history_sequence_seq', 'USAGE')
     OR has_table_privilege('anon', 'private_media.creator_library_report_review_history', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.creator_library_report_review_history', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.creator_library_report_review_history', 'SELECT') THEN
    RAISE EXCEPTION 'report review history must be append-only and private to the trusted gateway';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'INSERT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'DELETE')
     OR has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'gateway table privileges do not match SELECT/INSERT/UPDATE only';
  END IF;


  IF (SELECT rolcanlogin OR rolinherit OR rolbypassrls
      FROM pg_roles WHERE rolname='private_media_creator_library_worker') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Creator Library worker role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_upload_sessions', 'INSERT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_upload_sessions', 'UPDATE')
     OR has_table_privilege('anon', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.creator_library_upload_sessions', 'SELECT') THEN
    RAISE EXCEPTION 'Creator Library upload sessions are not gateway-only';
  END IF;

  IF NOT has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR NOT has_column_privilege('private_media_creator_library_worker', 'private_media.creator_library_upload_sessions', 'state', 'UPDATE')
     OR has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_upload_sessions', 'DELETE')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='creator_library_upload_session_transition_guard' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Creator Library worker session access or transition guard is missing';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_processing_jobs', 'INSERT')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_processing_jobs', 'SELECT')
     OR has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_processing_jobs', 'SELECT') IS NOT TRUE
     OR has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_processing_jobs', 'INSERT')
     OR has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_processing_jobs', 'DELETE') THEN
    RAISE EXCEPTION 'Creator Library processing queue privileges are not isolated';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_assets', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.creator_library_assets', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.creator_library_assets', 'INSERT')
     OR NOT has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_assets', 'INSERT')
     OR has_table_privilege('private_media_creator_library_worker', 'private_media.creator_library_assets', 'UPDATE')
     OR has_table_privilege('anon', 'private_media.creator_library_assets', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.creator_library_assets', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.creator_library_assets', 'SELECT') THEN
    RAISE EXCEPTION 'Creator Library catalogue privileges are broader than intended';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='creator_library_asset_media_guard' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='creator_library_asset_lifecycle_guard' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='creator_library_upload_session_transition_guard' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Creator Library media ownership or lifecycle guard is missing';
  END IF;

  IF (SELECT rolcanlogin OR rolinherit OR rolbypassrls
      FROM pg_roles WHERE rolname='private_media_creator_library_storage_worker') IS DISTINCT FROM false
     OR NOT pg_has_role('authenticator', 'private_media_creator_library_storage_worker', 'MEMBER')
     OR NOT has_table_privilege('private_media_creator_library_storage_worker', 'storage.objects', 'SELECT')
     OR has_table_privilege('private_media_creator_library_storage_worker', 'storage.objects', 'INSERT')
     OR has_table_privilege('private_media_creator_library_storage_worker', 'storage.objects', 'UPDATE')
     OR has_table_privilege('private_media_creator_library_storage_worker', 'storage.objects', 'DELETE')
     OR has_table_privilege('private_media_creator_library_storage_worker', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR NOT has_function_privilege('private_media_creator_library_storage_worker',
       'private_media.creator_library_storage_worker_allows(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_storage_worker',
       'private_media.view_once_upload_session_allows(text,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_storage_worker',
       'private_media.view_once_cleanup_storage_delete_allows(text,text)', 'EXECUTE')
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname='storage' AND tablename='objects'
         AND policyname='creator_library_storage_worker_select_exact'
         AND roles @> ARRAY['private_media_creator_library_storage_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname='storage' AND tablename='objects'
         AND policyname='creator_library_storage_worker_select_guard'
         AND permissive='RESTRICTIVE'
         AND roles @> ARRAY['private_media_creator_library_storage_worker']::name[]
     ) THEN
    RAISE EXCEPTION 'Creator Library Storage worker must have exact-object SELECT-only capability';
  END IF;

  IF (SELECT rolcanlogin OR rolinherit OR rolbypassrls
      FROM pg_roles WHERE rolname='private_media_creator_library_cleanup_worker') IS DISTINCT FROM false
     OR NOT pg_has_role('authenticator', 'private_media_creator_library_cleanup_worker', 'MEMBER')
     OR NOT has_table_privilege('private_media_creator_library_cleanup_worker', 'storage.objects', 'DELETE')
     OR NOT has_table_privilege('private_media_creator_library_cleanup_worker', 'storage.objects', 'SELECT')
     OR NOT has_table_privilege('private_media_creator_library_cleanup_worker', 'storage.buckets', 'SELECT')
     OR NOT has_function_privilege('private_media_creator_library_cleanup_worker', 'auth.jwt()', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_cleanup_worker', 'storage.allow_only_operation(text)', 'EXECUTE')
     OR has_table_privilege('private_media_creator_library_cleanup_worker', 'storage.objects', 'INSERT')
     OR has_table_privilege('private_media_creator_library_cleanup_worker', 'storage.objects', 'UPDATE')
     OR has_table_privilege('private_media_creator_library_cleanup_worker', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR NOT has_table_privilege('private_media_creator_library_cleanup_worker',
       'private_media.creator_library_upload_cleanup_jobs', 'SELECT')
     OR NOT has_function_privilege('private_media_creator_library_cleanup_worker',
       'private_media.creator_library_cleanup_storage_delete_allows(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_cleanup_worker',
       'private_media.view_once_upload_session_allows(text,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_cleanup_worker',
       'private_media.view_once_cleanup_storage_delete_allows(text,text)', 'EXECUTE')
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname='storage' AND tablename='buckets'
         AND policyname='creator_library_cleanup_worker_bucket_select_guard'
         AND permissive='RESTRICTIVE'
         AND roles @> ARRAY['private_media_creator_library_cleanup_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname='storage' AND tablename='objects'
         AND policyname='creator_library_cleanup_worker_select_guard'
         AND permissive='RESTRICTIVE'
         AND roles @> ARRAY['private_media_creator_library_cleanup_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname='storage' AND tablename='objects'
         AND policyname='creator_library_cleanup_worker_delete_exact'
         AND roles @> ARRAY['private_media_creator_library_cleanup_worker']::name[]
     ) THEN
    RAISE EXCEPTION 'Creator Library cleanup worker must have exact-object DELETE-only capability';
  END IF;

  IF (SELECT count(*) FROM pg_policies WHERE schemaname='private_media') <> 55 THEN
    RAISE EXCEPTION 'expected fifty-five scoped private-media RLS policies';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid = 'private_media.view_once_validation_jobs'::regclass
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR has_table_privilege('anon', 'private_media.view_once_validation_jobs', 'SELECT')
    OR has_table_privilege('authenticated', 'private_media.view_once_validation_jobs', 'SELECT')
    OR has_table_privilege('service_role', 'private_media.view_once_validation_jobs', 'SELECT')
    OR has_table_privilege('private_media_gateway', 'private_media.view_once_validation_jobs', 'SELECT')
    OR has_table_privilege('private_media_worker', 'private_media.view_once_validation_jobs', 'SELECT') THEN
    RAISE EXCEPTION 'technical validation queue is not isolated from application and processing roles';
  END IF;

  IF NOT has_table_privilege('private_media_validator', 'private_media.view_once_validation_jobs', 'SELECT')
     OR NOT has_column_privilege('private_media_validator', 'private_media.view_once_validation_jobs', 'state', 'UPDATE')
     OR has_column_privilege('private_media_validator', 'private_media.view_once_validation_jobs', 'id', 'UPDATE')
     OR has_table_privilege('private_media_validator', 'private_media.view_once_validation_jobs', 'INSERT')
     OR has_table_privilege('private_media_validator', 'private_media.view_once_validation_jobs', 'DELETE')
     OR has_table_privilege('private_media_validator', 'private_media.view_once_upload_sessions', 'DELETE') THEN
    RAISE EXCEPTION 'validator privileges exceed its queue and evidence lifecycle';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'view_once_technical_validation_guard' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'independent technical validation trigger is missing';
  END IF;

  IF has_table_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'UPDATE')
     OR NOT has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'state', 'UPDATE')
     OR has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'moderation_status', 'UPDATE')
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
       WHERE tgname = 'view_once_moderation_preview_required_guard' AND NOT tgisinternal
     ) THEN
    RAISE EXCEPTION 'gateway can bypass the preview-audited moderation decision function';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid = 'private_media.view_once_moderation_previews'::regclass
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR has_table_privilege('anon', 'private_media.view_once_moderation_previews', 'SELECT')
    OR has_table_privilege('authenticated', 'private_media.view_once_moderation_previews', 'SELECT')
    OR has_table_privilege('service_role', 'private_media.view_once_moderation_previews', 'SELECT')
    OR has_table_privilege('private_media_gateway', 'private_media.view_once_moderation_previews', 'SELECT')
    OR has_table_privilege('private_media_worker', 'private_media.view_once_moderation_previews', 'SELECT')
    OR has_table_privilege('private_media_cleanup_worker', 'private_media.view_once_moderation_previews', 'SELECT') THEN
    RAISE EXCEPTION 'moderator preview audit table is not private and forced through RLS';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[
      'private_media.view_once_statuses',
      'private_media.view_once_clips',
      'private_media.view_once_claims'
    ]) AS t(table_name)
    WHERE NOT has_table_privilege('private_media_gateway', t.table_name, 'SELECT')
       OR NOT has_table_privilege('private_media_gateway', t.table_name, 'INSERT')
       OR NOT has_table_privilege('private_media_gateway', t.table_name, 'UPDATE')
       OR has_table_privilege('private_media_gateway', t.table_name, 'DELETE')
       OR has_table_privilege('private_media_gateway', t.table_name, 'TRUNCATE')
  ) THEN
    RAISE EXCEPTION 'View Once state tables must grant SELECT/INSERT/UPDATE only';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'INSERT')
     OR has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'state', 'UPDATE') IS FALSE
     OR has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'rights_attested_by', 'UPDATE') IS FALSE
     OR has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'moderation_status', 'UPDATE')
     OR has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'moderation_reviewed_by', 'UPDATE')
     OR has_column_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'processed_object_key', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'DELETE')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_upload_sessions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'gateway upload-session column privileges exceed the lifecycle and attestation contract';
  END IF;

  IF has_table_privilege('authenticated', 'private_media.view_once_moderators', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.view_once_moderators', 'SELECT')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_moderators', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.view_once_moderator_audit', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.view_once_moderator_audit', 'SELECT')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_moderator_audit', 'SELECT')
     OR has_function_privilege('authenticated', 'private_media.activate_view_once_moderator(uuid,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private_media.activate_view_once_moderator(uuid,text)', 'EXECUTE')
     OR has_function_privilege('private_media_gateway', 'private_media.activate_view_once_moderator(uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private_media.deactivate_view_once_moderator(uuid,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private_media.deactivate_view_once_moderator(uuid,text)', 'EXECUTE')
     OR has_function_privilege('private_media_gateway', 'private_media.deactivate_view_once_moderator(uuid,text)', 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='view_once_moderator_audit_after_insert' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='view_once_moderator_audit_after_update' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='view_once_moderator_no_delete' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='view_once_moderator_audit_append_only' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'moderator provisioning is not operator-only or its audit controls are incomplete';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.view_once_processing_jobs', 'INSERT')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_processing_jobs', 'SELECT')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_processing_jobs', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_processing_jobs', 'DELETE') THEN
    RAISE EXCEPTION 'gateway queue privileges must be INSERT only';
  END IF;

  IF NOT has_table_privilege('private_media_worker', 'private_media.view_once_processing_jobs', 'SELECT')
     OR NOT has_table_privilege('private_media_worker', 'private_media.view_once_processing_jobs', 'UPDATE')
     OR has_table_privilege('private_media_worker', 'private_media.view_once_processing_jobs', 'INSERT')
     OR has_table_privilege('private_media_worker', 'private_media.view_once_processing_jobs', 'DELETE') THEN
    RAISE EXCEPTION 'worker queue privileges must be SELECT/UPDATE only';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_worker'
             AND (rolcanlogin OR rolinherit OR rolbypassrls)) THEN
    RAISE EXCEPTION 'worker role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_cleanup_worker'
                 AND NOT rolcanlogin AND NOT rolinherit AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'cleanup worker role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_cleanup_storage_worker'
                 AND NOT rolcanlogin AND rolinherit AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'cleanup Storage role flags are not NOLOGIN INHERIT NOBYPASSRLS';
  END IF;
  IF NOT pg_has_role('private_media_cleanup_storage_worker', 'anon', 'MEMBER')
     OR NOT has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'DELETE')
     OR NOT has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'SELECT')
     OR NOT has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'INSERT')
     OR NOT has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'UPDATE')
     OR has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'TRUNCATE')
     OR has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'REFERENCES')
     OR has_table_privilege('private_media_cleanup_storage_worker', 'storage.objects', 'TRIGGER')
     OR NOT has_table_privilege('private_media_cleanup_storage_worker', 'storage.buckets', 'SELECT') THEN
    RAISE EXCEPTION 'cleanup Storage role does not match its bounded inherited grant set';
  END IF;
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects'
        AND policyname IN (
          'view_once_cleanup_select_for_delete',
          'view_once_cleanup_select_scope_guard',
          'view_once_cleanup_insert_scope_guard',
          'view_once_cleanup_update_scope_guard',
          'view_once_cleanup_delete_exact_object',
          'view_once_cleanup_delete_scope_guard',
          'view_once_authenticated_tus_delete_guard',
          'view_once_authenticated_tus_select_guard'
        )) <> 8 THEN
    RAISE EXCEPTION 'cleanup Storage operation guards are incomplete';
  END IF;
  IF NOT pg_has_role('authenticator', 'private_media_cleanup_storage_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'authenticator cannot assume the cleanup Storage role';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_storage_worker'
                 AND NOT rolcanlogin AND NOT rolinherit AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'View Once Storage worker role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
  END IF;
  IF pg_has_role('private_media_storage_worker', 'anon', 'MEMBER')
     OR NOT pg_has_role('authenticator', 'private_media_storage_worker', 'MEMBER')
     OR NOT has_table_privilege('private_media_storage_worker', 'storage.objects', 'SELECT')
     OR NOT has_table_privilege('private_media_storage_worker', 'storage.objects', 'INSERT')
     OR has_table_privilege('private_media_storage_worker', 'storage.objects', 'UPDATE')
     OR has_table_privilege('private_media_storage_worker', 'storage.objects', 'DELETE')
     OR has_table_privilege('private_media_storage_worker', 'storage.objects', 'TRUNCATE') THEN
    RAISE EXCEPTION 'View Once Storage worker grants exceed exact-object read/insert operations';
  END IF;
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects'
        AND policyname IN (
          'view_once_worker_select_exact_object',
          'view_once_worker_select_scope_guard',
          'view_once_worker_insert_exact_object',
          'view_once_worker_insert_scope_guard'
        )) <> 4 THEN
    RAISE EXCEPTION 'View Once Storage worker exact-object policies are incomplete';
  END IF;

  IF has_table_privilege('private_media_cleanup_worker', 'private_media.view_once_upload_cleanup_jobs', 'SELECT')
     OR has_table_privilege('private_media_cleanup_worker', 'private_media.view_once_upload_cleanup_jobs', 'INSERT')
     OR has_table_privilege('private_media_cleanup_worker', 'private_media.view_once_upload_cleanup_jobs', 'UPDATE')
     OR has_table_privilege('private_media_cleanup_worker', 'private_media.view_once_upload_cleanup_jobs', 'DELETE')
     OR NOT has_function_privilege('private_media_cleanup_worker',
       'private_media.enqueue_expired_view_once_upload_cleanup(integer)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_cleanup_worker',
       'private_media.claim_view_once_upload_cleanup(integer)', 'EXECUTE')
     OR has_function_privilege('private_media_gateway',
       'private_media.enqueue_expired_view_once_upload_cleanup(integer)', 'EXECUTE')
     OR has_function_privilege('private_media_worker',
       'private_media.claim_view_once_upload_cleanup(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'cleanup worker direct table or function privileges are not narrowly scoped';
  END IF;

  IF NOT has_column_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'id', 'SELECT')
     OR NOT has_column_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'final_object_key', 'SELECT')
     OR NOT has_column_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'processed_object_key', 'UPDATE')
     OR NOT has_column_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'state', 'UPDATE')
     OR has_column_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'expected_size', 'UPDATE')
     OR has_table_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'SELECT')
     OR has_table_privilege('private_media_worker', 'private_media.view_once_upload_sessions', 'UPDATE') THEN
    RAISE EXCEPTION 'worker upload-session column privileges are broader than the processing contract';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.view_once_replies', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.view_once_replies', 'INSERT')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_replies', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_replies', 'DELETE')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_replies', 'TRUNCATE') THEN
    RAISE EXCEPTION 'View Once replies must grant SELECT/INSERT only';
  END IF;
END
$verify$;

-- Verify default privileges for future tables created by postgres in this schema.
CREATE TABLE private_media._acl_probe (id integer);
DO $defaults$
BEGIN
  IF NOT has_table_privilege('private_media_gateway', 'private_media._acl_probe', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media._acl_probe', 'INSERT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media._acl_probe', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media._acl_probe', 'DELETE')
     OR has_table_privilege('anon', 'private_media._acl_probe', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media._acl_probe', 'SELECT')
     OR has_table_privilege('service_role', 'private_media._acl_probe', 'SELECT') THEN
    RAISE EXCEPTION 'default privileges for future private_media tables are unsafe';
  END IF;
END
$defaults$;
DROP TABLE private_media._acl_probe;

DO $approval_acl$
BEGIN
  IF has_table_privilege('private_media_gateway', 'private_media.view_once_moderators', 'SELECT')
     OR has_table_privilege('private_media_gateway', 'private_media.view_once_moderators', 'INSERT')
     OR has_table_privilege('authenticated', 'private_media.view_once_moderators', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.view_once_moderators', 'SELECT') THEN
    RAISE EXCEPTION 'moderator allowlist must remain owner-managed and inaccessible to application roles';
  END IF;
  IF NOT has_function_privilege('private_media_gateway',
       'private_media.list_view_once_moderation_queue(uuid,integer)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_gateway',
       'private_media.get_view_once_moderation_media(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_gateway',
       'private_media.decide_view_once_moderation(uuid,uuid,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_gateway',
       'private_media.record_view_once_moderation_preview(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon',
       'private_media.list_view_once_moderation_queue(uuid,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'private_media.get_view_once_moderation_media(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role',
       'private_media.decide_view_once_moderation(uuid,uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('private_media_worker',
       'private_media.decide_view_once_moderation(uuid,uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('private_media_cleanup_worker',
       'private_media.get_view_once_moderation_media(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role',
       'private_media.record_view_once_moderation_preview(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('private_media_worker',
       'private_media.record_view_once_moderation_preview(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('private_media_cleanup_worker',
       'private_media.record_view_once_moderation_preview(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'moderator review functions are not restricted to the trusted gateway';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'view_once_upload_approval_insert_guard' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'view_once_upload_approval_guard' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'view_once_clip_approval_guard' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'view_once_clip_session_commit_guard' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'View Once publication approval triggers are missing';
  END IF;
END
$approval_acl$;
SQL

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
-- Exercise the same RLS boundary used by browser TUS POST/PATCH requests.
INSERT INTO auth.users (id) VALUES
  ('11111111-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222'),
  ('33333333-3333-4333-8333-333333333333');
INSERT INTO private_media.view_once_statuses (id, owner_id, created_at, state)
VALUES ('33333333-3333-4333-8333-333333333333',
        '11111111-1111-4111-8111-111111111111', now(), 'active');
INSERT INTO private_media.view_once_upload_sessions
  (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
   duration_ms, content_type, staging_object_key, state, created_at, expires_at, updated_at)
VALUES
  ('44444444-4444-4444-8444-444444444444',
   '55555555-5555-4555-8555-555555555555',
   '11111111-1111-4111-8111-111111111111',
   '33333333-3333-4333-8333-333333333333',
   1024, repeat('a', 64), 5000, 'video/mp4',
   'staging/view-once/44444444-4444-4444-8444-444444444444',
   'created', now(), now() + interval '20 minutes', now());

SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
INSERT INTO storage.objects (bucket_id, name, metadata, owner_id)
VALUES ('private-media',
        'staging/view-once/44444444-4444-4444-8444-444444444444',
        '{"size":"1024","mimetype":"video/mp4"}',
        '11111111-1111-4111-8111-111111111111');
UPDATE storage.objects SET metadata = '{"size":"1024","mimetype":"video/mp4","tus_offset":"512"}'
WHERE bucket_id = 'private-media'
  AND name = 'staging/view-once/44444444-4444-4444-8444-444444444444';

DO $rls$
BEGIN
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('private-media', 'staging/view-once/55555555-5555-4555-8555-555555555555', '{"size":"1024"}');
    RAISE EXCEPTION 'cross-owner or unknown-session TUS upload unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE storage.objects SET metadata = '{"size":"1025"}'
    WHERE bucket_id = 'private-media'
      AND name = 'staging/view-once/44444444-4444-4444-8444-444444444444';
    RAISE EXCEPTION 'TUS object size mutation unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE storage.objects SET name = 'public/escaped-video.mp4'
    WHERE bucket_id = 'private-media'
      AND name = 'staging/view-once/44444444-4444-4444-8444-444444444444';
    RAISE EXCEPTION 'staging object path escape unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('private-media', 'staging/view-once/44444444-4444-4444-8444-444444444444', '{"size":"1024","mimetype":"application/octet-stream"}');
    RAISE EXCEPTION 'non-MP4 TUS metadata unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('private-media', 'staging/view-once/44444444-4444-4444-8444-444444444444/../escape', '{"size":"1024"}');
    RAISE EXCEPTION 'path traversal TUS upload unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$rls$;
RESET ROLE;

-- A cancelled or expired session must immediately revoke further TUS requests.
UPDATE private_media.view_once_upload_sessions
SET state = 'cancelled', updated_at = now()
WHERE id = '44444444-4444-4444-8444-444444444444';

INSERT INTO private_media.view_once_upload_sessions
  (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
   duration_ms, content_type, staging_object_key, state, created_at, expires_at, updated_at)
VALUES
  ('66666666-6666-4666-8666-666666666666',
   '77777777-7777-4777-8777-777777777777',
   '11111111-1111-4111-8111-111111111111',
   '33333333-3333-4333-8333-333333333333',
   512, repeat('b', 64), 5000, 'video/mp4',
   'staging/view-once/66666666-6666-4666-8666-666666666666',
   'created', now() - interval '2 hours', now() - interval '1 hour', now());

SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
DO $revocation$
BEGIN
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('private-media', 'staging/view-once/44444444-4444-4444-8444-444444444444', '{"size":"1024"}');
    RAISE EXCEPTION 'cancelled TUS session unexpectedly accepted another request';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('private-media', 'staging/view-once/66666666-6666-4666-8666-666666666666', '{"size":"512"}');
    RAISE EXCEPTION 'expired TUS session unexpectedly accepted another request';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  DELETE FROM storage.objects
  WHERE bucket_id = 'private-media'
    AND name = 'staging/view-once/44444444-4444-4444-8444-444444444444';
  IF FOUND THEN
    RAISE EXCEPTION 'cancelled TUS object was unexpectedly deletable by its old upload capability';
  END IF;
END
$revocation$;
RESET ROLE;

-- The trusted server-side service role is the only identity allowed to move
-- the immutable staging object into its final private quarantine key.
SET request.jwt.claim.role = 'service_role';
UPDATE storage.objects
SET name = 'private/view-once/55555555-5555-4555-8555-555555555555'
WHERE bucket_id = 'private-media'
  AND name = 'staging/view-once/44444444-4444-4444-8444-444444444444';
RESET request.jwt.claim.role;

-- Even an existing PUBLIC Storage policy must not allow anonymous staging writes.
SET ROLE anon;
SET request.jwt.claim.sub = '';
DO $anon$
BEGIN
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('private-media', 'staging/view-once/44444444-4444-4444-8444-444444444444', '{"size":"1024","mimetype":"video/mp4"}');
    RAISE EXCEPTION 'anonymous TUS upload unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$anon$;
RESET ROLE;
SQL

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
-- Publication must remain closed until both independent approvals exist.
-- Only the dedicated validator role can move processed -> validated,
-- and it must hold the live lease for this exact validation job.
RESET ROLE;
UPDATE private_media.view_once_upload_sessions
SET state = 'processed',
    uploaded_size = expected_size,
    actual_sha256 = expected_sha256,
    final_object_key = 'private/view-once/55555555-5555-4555-8555-555555555555',
    finalized_at = statement_timestamp(),
    processed_object_key = 'private/view-once-processed/55555555-5555-4555-8555-555555555555',
    poster_object_key = 'private/view-once-posters/55555555-5555-4555-8555-555555555555.jpg',
    processed_size = 1024,
    processed_sha256 = repeat('b', 64),
    poster_size = 4,
    poster_sha256 = repeat('c', 64),
    processed_duration_ms = 5000,
    rights_attested_by = owner_id
WHERE id = '44444444-4444-4444-8444-444444444444';
RESET ROLE;

SET ROLE private_media_worker;
INSERT INTO private_media.view_once_validation_jobs
  (id, upload_session_id, state, attempts)
VALUES
  ('88888888-8888-4888-8888-888888888888',
   '44444444-4444-4444-8444-444444444444', 'queued', 0);
RESET ROLE;

SET ROLE private_media_validator;
UPDATE private_media.view_once_validation_jobs
SET state = 'processing', attempts = 1,
    lease_token = '99999999-9999-4999-8999-999999999999',
    leased_until = statement_timestamp() + interval '90 seconds'
WHERE id = '88888888-8888-4888-8888-888888888888';

-- The gateway cannot validate even when it knows a live lease token.
SET ROLE private_media_gateway;
DO $gateway_validation_bypass$
BEGIN
  BEGIN
    UPDATE private_media.view_once_upload_sessions
    SET state = 'validated',
        validation_profile = 'hn-view-once-v1',
        validation_manifest_sha256 = repeat('d', 64),
        validation_job_id = '88888888-8888-4888-8888-888888888888',
        validation_lease_token = '99999999-9999-4999-8999-999999999999'
    WHERE id = '44444444-4444-4444-8444-444444444444';
    RAISE EXCEPTION 'gateway unexpectedly bypassed the independent validator role';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN
    NULL;
  END;
END
$gateway_validation_bypass$;
RESET ROLE;
SET ROLE private_media_validator;

-- The validator also cannot substitute a stale or incorrect lease token.
DO $wrong_validation_lease$
BEGIN
  BEGIN
    UPDATE private_media.view_once_upload_sessions
    SET state = 'validated',
        validation_profile = 'hn-view-once-v1',
        validation_manifest_sha256 = repeat('d', 64),
        validation_job_id = '88888888-8888-4888-8888-888888888888',
        validation_lease_token = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    WHERE id = '44444444-4444-4444-8444-444444444444';
    RAISE EXCEPTION 'validator unexpectedly accepted an incorrect lease token';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END
$wrong_validation_lease$;

UPDATE private_media.view_once_upload_sessions
SET state = 'validated',
    validation_profile = 'hn-view-once-v1',
    validation_manifest_sha256 = repeat('d', 64),
    validation_job_id = '88888888-8888-4888-8888-888888888888',
    validation_lease_token = '99999999-9999-4999-8999-999999999999'
WHERE id = '44444444-4444-4444-8444-444444444444';
UPDATE private_media.view_once_validation_jobs
SET state = 'completed', lease_token = NULL, leased_until = NULL,
    completed_at = statement_timestamp()
WHERE id = '88888888-8888-4888-8888-888888888888';
RESET ROLE;

DO $pending_gate$
BEGIN
  BEGIN
    INSERT INTO private_media.view_once_clips
      (clip_id, status_id, owner_id, object_key, cover_object_key, duration_ms,
       byte_size, sha256, content_type, published_at, expires_at, state)
    VALUES
      ('55555555-5555-4555-8555-555555555555',
       '33333333-3333-4333-8333-333333333333',
       '11111111-1111-4111-8111-111111111111',
       'private/view-once-processed/55555555-5555-4555-8555-555555555555',
       'private/view-once-posters/55555555-5555-4555-8555-555555555555.jpg',
       5000, 1024, repeat('b', 64), 'video/mp4',
       statement_timestamp(), statement_timestamp() + interval '12 hours', 'published');
    RAISE EXCEPTION 'clip publication unexpectedly bypassed pending approval';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE private_media.view_once_upload_sessions
    SET rights_attested_by = '22222222-2222-4222-8222-222222222222'
    WHERE id = '44444444-4444-4444-8444-444444444444';
    RAISE EXCEPTION 'another user unexpectedly supplied the owner rights attestation';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE private_media.view_once_upload_sessions
    SET moderation_status = 'approved',
        moderation_reviewed_by = '22222222-2222-4222-8222-222222222222'
    WHERE id = '44444444-4444-4444-8444-444444444444';
    RAISE EXCEPTION 'unlisted moderator unexpectedly approved a clip';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN
    NULL;
  END;
END
$pending_gate$;
RESET ROLE;

-- Only the database owner provisions moderator identities.
INSERT INTO private_media.view_once_moderators (user_id, active)
VALUES ('22222222-2222-4222-8222-222222222222', true);

DO $moderator_provisioning$
DECLARE
  v_audit_count integer;
BEGIN
  IF NOT private_media.deactivate_view_once_moderator(
    '22222222-2222-4222-8222-222222222222',
    'Temporary access suspension test'
  ) THEN
    RAISE EXCEPTION 'active moderator was not deactivated';
  END IF;
  IF NOT private_media.activate_view_once_moderator(
    '22222222-2222-4222-8222-222222222222',
    'Restore access after suspension test'
  ) THEN
    RAISE EXCEPTION 'inactive moderator was not reactivated';
  END IF;
  SELECT count(*) INTO v_audit_count
    FROM private_media.view_once_moderator_audit
   WHERE moderator_id = '22222222-2222-4222-8222-222222222222';
  IF v_audit_count <> 3 THEN
    RAISE EXCEPTION 'moderator activation/deactivation audit trail is incomplete';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private_media.view_once_moderator_audit
    WHERE moderator_id = '22222222-2222-4222-8222-222222222222'
      AND (actor_database_role <> session_user OR length(reason) < 5)
  ) THEN
    RAISE EXCEPTION 'moderator audit actor or reason is missing';
  END IF;
  PERFORM private_media.activate_view_once_moderator(
    '33333333-3333-4333-8333-333333333333',
    'Auth cascade behavior test'
  );
  DELETE FROM auth.users WHERE id = '33333333-3333-4333-8333-333333333333';
  IF NOT EXISTS (
    SELECT 1 FROM private_media.view_once_moderator_audit
    WHERE moderator_id = '33333333-3333-4333-8333-333333333333'
      AND action = 'deactivated'
      AND reason = 'Auth account deleted; moderator access removed'
  ) THEN
    RAISE EXCEPTION 'Auth-user deletion did not audit moderator removal';
  END IF;
  BEGIN
    DELETE FROM private_media.view_once_moderators
    WHERE user_id = '22222222-2222-4222-8222-222222222222';
    RAISE EXCEPTION 'moderator deletion unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  BEGIN
    UPDATE private_media.view_once_moderator_audit
       SET reason = 'tampered'
     WHERE moderator_id = '22222222-2222-4222-8222-222222222222';
    RAISE EXCEPTION 'moderator audit mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END
$moderator_provisioning$;

SET ROLE private_media_gateway;
BEGIN;
SELECT private_media.record_view_once_moderation_preview(
  '22222222-2222-4222-8222-222222222222',
  '44444444-4444-4444-8444-444444444444'
);
SELECT * FROM private_media.decide_view_once_moderation(
  '22222222-2222-4222-8222-222222222222',
  '44444444-4444-4444-8444-444444444444',
  'approved',
  NULL
);

INSERT INTO private_media.view_once_clips
  (clip_id, status_id, owner_id, object_key, cover_object_key, duration_ms,
   byte_size, sha256, content_type, published_at, expires_at, state)
VALUES
  ('55555555-5555-4555-8555-555555555555',
   '33333333-3333-4333-8333-333333333333',
   '11111111-1111-4111-8111-111111111111',
   'private/view-once-processed/55555555-5555-4555-8555-555555555555',
   'private/view-once-posters/55555555-5555-4555-8555-555555555555.jpg',
   5000, 1024, repeat('b', 64), 'video/mp4',
   statement_timestamp(), statement_timestamp() + interval '12 hours', 'published');

UPDATE private_media.view_once_upload_sessions
SET state = 'published',
    published_clip_id = asset_id,
    published_at = statement_timestamp()
WHERE id = '44444444-4444-4444-8444-444444444444';

DO $immutable_clip$
BEGIN
  BEGIN
    UPDATE private_media.view_once_clips
    SET object_key = 'private/view-once-processed/tampered'
    WHERE clip_id = '55555555-5555-4555-8555-555555555555';
    RAISE EXCEPTION 'published View Once rendition key unexpectedly changed';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END
$immutable_clip$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
RESET ROLE;
SQL

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $processing_storage$
BEGIN
  IF (SELECT rolcanlogin OR rolinherit OR rolbypassrls
      FROM pg_roles
      WHERE rolname = 'private_media_creator_library_processing_storage_worker') IS DISTINCT FROM false
     OR NOT pg_has_role('authenticator', 'private_media_creator_library_processing_storage_worker', 'MEMBER')
     OR NOT has_table_privilege('private_media_creator_library_processing_storage_worker', 'storage.objects', 'SELECT')
     OR NOT has_table_privilege('private_media_creator_library_processing_storage_worker', 'storage.objects', 'INSERT')
     OR has_table_privilege('private_media_creator_library_processing_storage_worker', 'storage.objects', 'UPDATE')
     OR has_table_privilege('private_media_creator_library_processing_storage_worker', 'storage.objects', 'DELETE')
     OR NOT has_table_privilege('private_media_creator_library_processing_storage_worker', 'storage.buckets', 'SELECT')
     OR has_table_privilege('private_media_creator_library_processing_storage_worker', 'private_media.creator_library_upload_sessions', 'SELECT')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker', 'auth.jwt()', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker', 'storage.allow_any_operation(text[])', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker', 'storage.allow_only_operation(text)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker',
       'private_media.creator_library_processing_storage_allows(text,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker',
       'private_media.view_once_upload_session_allows(text,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker',
       'private_media.view_once_cleanup_storage_delete_allows(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Creator Library processing Storage worker grants are broader or narrower than intended';
  END IF;

  IF NOT EXISTS (
       SELECT 1 FROM storage.buckets
       WHERE id = 'creator-library-private' AND public = false
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname = 'creator_library_processing_worker_select_exact'
         AND roles @> ARRAY['private_media_creator_library_processing_storage_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname = 'creator_library_processing_worker_insert_exact'
         AND roles @> ARRAY['private_media_creator_library_processing_storage_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname = 'creator_library_final_media_select_guard'
         AND permissive = 'RESTRICTIVE'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname = 'creator_library_final_media_insert_guard'
         AND permissive = 'RESTRICTIVE'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname = 'creator_library_final_media_update_guard'
         AND permissive = 'RESTRICTIVE'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname = 'creator_library_final_media_delete_guard'
         AND permissive = 'RESTRICTIVE'
     ) THEN
    RAISE EXCEPTION 'Creator Library final-media bucket or exact-lease Storage policies are missing';
  END IF;
END
$processing_storage$;
SQL

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $media_registry$
BEGIN
  IF NOT has_schema_privilege('private_media_creator_library_processing_storage_worker', 'public', 'USAGE')
     OR NOT has_table_privilege('private_media_creator_library_processing_storage_worker', 'public.media_objects', 'SELECT')
     OR NOT has_table_privilege('private_media_creator_library_processing_storage_worker', 'public.media_objects', 'INSERT')
     OR has_table_privilege('private_media_creator_library_processing_storage_worker', 'public.media_objects', 'UPDATE')
     OR has_table_privilege('private_media_creator_library_processing_storage_worker', 'public.media_objects', 'DELETE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker',
       'private_media.creator_library_processing_media_registry_allows(uuid,text,text,text,text,text,text,bigint,text,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker',
       'private_media.creator_library_processing_media_registry_guard(uuid,text,text,text,text,text,text,bigint,text,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('private_media_creator_library_processing_storage_worker',
       'public.register_creator_library_media_object(uuid,uuid,text,text,text,bigint,text)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.media_objects', 'INSERT')
     OR has_table_privilege('authenticated', 'public.media_objects', 'INSERT') THEN
    RAISE EXCEPTION 'Creator Library media registry grants are broader or narrower than intended';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.media_objects'::regclass)
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'media_objects'
         AND policyname = 'creator_library_processing_media_select_exact'
         AND roles @> ARRAY['private_media_creator_library_processing_storage_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'media_objects'
         AND policyname = 'creator_library_processing_media_insert_exact'
         AND roles @> ARRAY['private_media_creator_library_processing_storage_worker']::name[]
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'media_objects'
         AND policyname = 'creator_library_processing_media_select_guard'
         AND permissive = 'RESTRICTIVE'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'media_objects'
         AND policyname = 'creator_library_processing_media_insert_guard'
         AND permissive = 'RESTRICTIVE'
     ) THEN
    RAISE EXCEPTION 'Creator Library media registry RLS policies are missing';
  END IF;
END
$media_registry$;
SQL

echo "PASS: clean PostgreSQL migration install, RLS, role grants, approval gate and default ACLs"
