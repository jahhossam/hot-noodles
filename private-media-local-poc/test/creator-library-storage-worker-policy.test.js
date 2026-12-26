import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../../supabase/migrations/20261226205000_creator_library_storage_worker.sql", import.meta.url), "utf8");

test("Creator Library Storage worker is a non-login, non-inheriting capability role with SELECT only", () => {
  assert.match(sql, /CREATE ROLE private_media_creator_library_storage_worker NOLOGIN NOINHERIT NOBYPASSRLS/i);
  assert.match(sql, /ALTER ROLE private_media_creator_library_storage_worker NOLOGIN NOINHERIT NOBYPASSRLS/i);
  assert.match(sql, /GRANT private_media_creator_library_storage_worker TO authenticator/i);
  assert.match(sql, /GRANT SELECT ON TABLE storage\.objects TO private_media_creator_library_storage_worker/i);
  assert.doesNotMatch(sql, /GRANT\s+(?:INSERT|UPDATE|DELETE)\s+ON\b[^;]*TO private_media_creator_library_storage_worker/i);
});

test("worker Storage read is bound to one creator, session, exact key and active expiry", () => {
  assert.match(sql, /storage_operation' = 'select'/i);
  assert.match(sql, /p_bucket_id = 'creator-library-staging'/i);
  assert.match(sql, /p_bucket_id = auth\.jwt\(\) ->> 'storage_bucket'/i);
  assert.match(sql, /p_name = auth\.jwt\(\) ->> 'storage_object_key'/i);
  assert.match(sql, /s\.id::text = auth\.jwt\(\) ->> 'creator_library_upload_session_id'/i);
  assert.match(sql, /s\.creator_id::text = auth\.jwt\(\) ->> 'creator_id'/i);
  assert.match(sql, /s\.staging_bucket = p_bucket_id/i);
  assert.match(sql, /s\.staging_object_key = p_name/i);
  assert.match(sql, /p_name = s\.creator_id::text \|\|.*s\.id::text \|\|.*source/i);
  assert.match(sql, /s\.state IN \('created', 'uploading'\)/i);
  assert.match(sql, /s\.expires_at > statement_timestamp\(\)/i);
  assert.match(sql, /SECURITY DEFINER[\s\S]*?private_media\.creator_library_upload_sessions/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION private_media\.creator_library_storage_worker_allows[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION private_media\.creator_library_storage_worker_allows[\s\S]*?TO PUBLIC/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION private_media\.view_once_upload_session_allows[\s\S]*?TO private_media_creator_library_storage_worker/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION private_media\.view_once_cleanup_storage_delete_allows[\s\S]*?TO private_media_creator_library_storage_worker/i);
  assert.doesNotMatch(sql, /GRANT SELECT ON TABLE private_media\.creator_library_upload_sessions TO private_media_creator_library_storage_worker/i);
  assert.match(sql, /AS RESTRICTIVE FOR SELECT TO private_media_creator_library_storage_worker/i);
  assert.doesNotMatch(sql, /FOR INSERT TO private_media_creator_library_storage_worker/i);
  assert.doesNotMatch(sql, /FOR UPDATE TO private_media_creator_library_storage_worker/i);
});
