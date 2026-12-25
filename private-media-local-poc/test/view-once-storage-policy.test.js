import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../sql/view_once_storage_worker.sql", import.meta.url), "utf8");
const compactSql = sql.replace(/\s+/g, " ");

test("Storage worker role is non-login, does not inherit anon privileges, and never bypasses RLS", () => {
  assert.match(sql, /ALTER ROLE private_media_storage_worker NOLOGIN NOINHERIT NOBYPASSRLS/i);
  assert.doesNotMatch(sql, /GRANT anon TO private_media_storage_worker/i);
  assert.match(sql, /GRANT private_media_storage_worker TO authenticator/i);
});

test("worker has only object SELECT and INSERT table grants", () => {
  assert.match(sql, /GRANT SELECT, INSERT ON TABLE storage[.]objects TO private_media_storage_worker/i);
  assert.doesNotMatch(sql, /GRANT[^;]*(?:UPDATE|DELETE|ALL PRIVILEGES)[^;]*storage[.]objects/i);
});

test("exact-object SELECT and INSERT policies are operation-aware", () => {
  assert.match(compactSql, /storage[.]allow_any_operation[(]ARRAY[[]'storage[.]object[.]get_authenticated',[ ]*'storage[.]object[.]get_authenticated_info'[]][)]/i);
  assert.match(compactSql, /storage[.]allow_only_operation[(]'storage[.]object[.]upload'[)]/i);
  assert.match(compactSql, /auth[.]jwt[(][)][ ]*->>[ ]*'storage_bucket'/i);
  assert.match(compactSql, /auth[.]jwt[(][)][ ]*->>[ ]*'storage_object_key'/i);
  assert.match(compactSql, /auth[.]jwt[(][)][ ]*->>[ ]*'storage_operation'/i);
});

test("restrictive guards prevent existing permissive PUBLIC policies from widening worker access", () => {
  assert.match(sql, /view_once_worker_select_scope_guard[\s\S]*?AS RESTRICTIVE FOR SELECT/i);
  assert.match(sql, /view_once_worker_insert_scope_guard[\s\S]*?AS RESTRICTIVE FOR INSERT/i);
  assert.doesNotMatch(sql, /FOR (?:UPDATE|DELETE) TO private_media_storage_worker/i);
  assert.doesNotMatch(sql, /service_role|sb_secret_/i);
});
