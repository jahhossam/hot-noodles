import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../sql/view_once_tus_upload_rls.sql", import.meta.url), "utf8");

test("TUS upload authorization is tied to the authenticated owner and exact durable session key", () => {
  assert.match(sql, /SECURITY DEFINER[\s\S]*?SET search_path = ''/i);
  assert.match(sql, /s\.owner_id = \(SELECT auth\.uid\(\)\)/i);
  assert.match(sql, /s\.staging_object_key = p_name/i);
  assert.match(sql, /s\.state IN \('created', 'receiving'\)/i);
  assert.match(sql, /st\.state = 'active'/i);
  assert.match(sql, /s\.expires_at > statement_timestamp\(\)/i);
  assert.match(sql, /p_metadata ->> 'mimetype' = 'video\/mp4'/i);
  assert.match(sql, /NOT \(p_metadata \? 'size'\)/i);
  assert.match(sql, /\(p_metadata ->> 'size'\)::bigint <= s\.expected_size/i);
});

test("only the private-media View Once staging prefix is writable by authenticated TUS clients", () => {
  assert.match(sql, /bucket_id = 'private-media'/i);
  assert.match(sql, /name LIKE 'staging\/view-once\/%'/i);
  assert.match(sql, /FOR SELECT TO authenticated/i);
  assert.match(sql, /FOR INSERT TO authenticated/i);
  assert.match(sql, /FOR UPDATE TO authenticated/i);
  assert.doesNotMatch(sql, /FOR DELETE TO authenticated/i);
});

test("restrictive guards stop broad existing Storage policies from bypassing session checks", () => {
  assert.match(sql, /AS RESTRICTIVE FOR SELECT TO public/i);
  assert.match(sql, /AS RESTRICTIVE FOR INSERT TO public/i);
  assert.match(sql, /AS RESTRICTIVE FOR UPDATE TO public/i);
  assert.match(sql, /AS RESTRICTIVE FOR DELETE TO public/i);
  assert.match(sql, /protect_view_once_staging_object[\s\S]*?NEW\.name IS DISTINCT FROM OLD\.name/i);
  assert.match(sql, /auth\.role\(\)\) = 'service_role'/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION storage\.view_once_upload_session_allows[\s\S]*?FROM PUBLIC, anon, service_role/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION storage\.view_once_upload_session_allows[\s\S]*?TO authenticated, anon/i);
  assert.doesNotMatch(sql, /GRANT[^;]*service_role|sb_secret_/i);
});
