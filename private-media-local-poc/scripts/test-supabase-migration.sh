#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point to an empty disposable PostgreSQL database}"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
SQL

for migration_file in \
  supabase/migrations/20261223211148_private_media_gateway_access.sql \
  supabase/migrations/20261224000215_view_once_state_machine.sql \
  supabase/migrations/20261224005218_view_once_upload_sessions.sql \
  supabase/migrations/20261224120000_view_once_processing_queue.sql
do
  echo "Applying $migration_file"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration_file"
done

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $verify$
DECLARE
  worker_login boolean;
  worker_inherit boolean;
  worker_bypassrls boolean;
BEGIN
  SELECT rolcanlogin, rolinherit, rolbypassrls
    INTO worker_login, worker_inherit, worker_bypassrls
  FROM pg_roles WHERE rolname = 'private_media_worker';
  IF worker_login OR worker_inherit OR worker_bypassrls THEN
    RAISE EXCEPTION 'worker role flags are not NOLOGIN NOINHERIT NOBYPASSRLS';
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
  IF has_table_privilege('anon', 'private_media.view_once_processing_jobs', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.view_once_processing_jobs', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.view_once_processing_jobs', 'SELECT') THEN
    RAISE EXCEPTION 'client/service roles unexpectedly have queue SELECT';
  END IF;
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity
          FROM pg_class WHERE oid = 'private_media.view_once_processing_jobs'::regclass) THEN
    RAISE EXCEPTION 'processing queue must enforce RLS';
  END IF;
END
$verify$;
SQL

echo "PASS: durable View Once queue migration and worker/gateway ACLs"
