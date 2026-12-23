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

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/20261223211148_private_media_gateway_access.sql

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

  IF NOT (
    (SELECT relrowsecurity AND relforcerowsecurity
       FROM pg_class WHERE oid = 'private_media.creator_memberships'::regclass)
    AND
    (SELECT relrowsecurity AND relforcerowsecurity
       FROM pg_class WHERE oid = 'private_media.playback_sessions'::regclass)
  ) THEN
    RAISE EXCEPTION 'RLS and FORCE RLS must be enabled on both private-media tables';
  END IF;

  IF has_schema_privilege('anon', 'private_media', 'USAGE')
     OR has_schema_privilege('authenticated', 'private_media', 'USAGE')
     OR has_schema_privilege('service_role', 'private_media', 'USAGE') THEN
    RAISE EXCEPTION 'an API role unexpectedly has private_media schema USAGE';
  END IF;

  IF has_table_privilege('anon', 'private_media.playback_sessions', 'SELECT')
     OR has_table_privilege('authenticated', 'private_media.playback_sessions', 'SELECT')
     OR has_table_privilege('service_role', 'private_media.playback_sessions', 'SELECT') THEN
    RAISE EXCEPTION 'an API role unexpectedly has table SELECT';
  END IF;

  IF NOT has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'SELECT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'INSERT')
     OR NOT has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'UPDATE')
     OR has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'DELETE')
     OR has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'gateway table privileges do not match SELECT/INSERT/UPDATE only';
  END IF;

  IF (SELECT count(*) FROM pg_policies WHERE schemaname='private_media') <> 6 THEN
    RAISE EXCEPTION 'expected exactly six gateway-only RLS policies';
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
SQL

echo "PASS: clean PostgreSQL migration install, RLS, role grants, policies and default ACLs"
