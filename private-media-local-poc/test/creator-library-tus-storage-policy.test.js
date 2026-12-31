import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../../supabase/migrations/20261226210000_creator_library_tus_storage_rls.sql", import.meta.url), "utf8");

test("Creator Library staging bucket is private and constrained to the configured video size and MIME types", () => {
  assert.match(sql, /'creator-library-staging',[\s\S]*?false,[\s\S]*?2000000000,[\s\S]*?video\/mp4[\s\S]*?video\/quicktime[\s\S]*?video\/webm/i);
});

test("TUS Storage authorization is bound to authenticated creator, exact server-generated session key and expiry", () => {
  assert.match(sql, /SECURITY DEFINER[\s\S]*?SET search_path = ''/i);
  assert.match(sql, /s\.creator_id = \(SELECT auth\.uid\(\)\)/i);
  assert.match(sql, /s\.staging_bucket = p_bucket_id/i);
  assert.match(sql, /s\.staging_object_key = p_name/i);
  assert.match(sql, /s\.state IN \('created', 'uploading'\)/i);
  assert.match(sql, /s\.expires_at > statement_timestamp\(\)/i);
  assert.match(sql, /s\.expected_size_bytes BETWEEN 1 AND 2000000000/i);
  assert.match(sql, /p_metadata ->> 'mimetype' = s\.expected_content_type/i);
  assert.match(sql, /\(p_metadata ->> 'size'\)::bigint = s\.expected_size_bytes/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION private_media\.creator_library_upload_session_allows[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION private_media\.creator_library_upload_session_allows[\s\S]*?TO PUBLIC/i);
});

test("TUS policies provide only owner-scoped select, insert and update, with restrictive guards", () => {
  assert.match(sql, /FOR SELECT TO authenticated/i);
  assert.match(sql, /FOR INSERT TO authenticated/i);
  assert.match(sql, /FOR UPDATE TO authenticated/i);
  assert.match(sql, /AS RESTRICTIVE FOR SELECT TO public/i);
  assert.match(sql, /AS RESTRICTIVE FOR INSERT TO public/i);
  assert.match(sql, /AS RESTRICTIVE FOR UPDATE TO public/i);
  assert.match(sql, /CASE[\s\S]*?WHEN bucket_id <> 'creator-library-staging' THEN true[\s\S]*?WHEN \(SELECT auth\.role\(\)\) = 'authenticated'/i);
  assert.match(sql, /WHEN \(SELECT auth\.role\(\)\) = 'private_media_creator_library_storage_worker'[\s\S]*?private_media\.creator_library_storage_worker_allows/i);
  assert.doesNotMatch(sql, /OR private_media\.creator_library_upload_session_allows/i);
  assert.match(sql, /AS RESTRICTIVE FOR DELETE TO public/i);
  assert.doesNotMatch(sql, /FOR DELETE TO authenticated/i);
  assert.match(sql, /NEW\.name IS DISTINCT FROM OLD\.name/i);
  assert.match(sql, /Creator Library upload session is no longer active/i);
});
