import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryWorker } from "./worker.js";
const hyperdrive = { HYPERDRIVE: { connectionString: "postgres://test.invalid/db" } };
const request = path => new Request("https://worker.test" + path);
test("health check does not require a database connection", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {},
  }) });
  const response = await worker.fetch(request("/healthz"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  assert.equal(connected, false);
});
test("readiness rejects missing Hyperdrive", async () => {
  const worker = createCreatorLibraryWorker({ createClient: () => { throw Error("must not run"); } });
  const response = await worker.fetch(request("/readyz"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, "hyperdrive_binding_missing");
});
test("readiness explicitly assumes the NOINHERIT gateway role", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => {},
    query: async sql => { calls.push(sql.trim()); return { rows: [{
      login_role: "creator_library_login", active_role: "private_media_gateway",
      can_login: true, is_superuser: false, bypasses_rls: false,
    }] }; },
    end: async () => {},
  }) });
  const response = await worker.fetch(request("/readyz"), hyperdrive);
  assert.equal(response.status, 200);
  assert.equal(calls[0], "SET ROLE private_media_gateway");
  assert.match(calls[1], /session_user/);
});
test("readiness rejects privileged or unsafe login identities", async t => {
  const rows = [
    { login_role: "postgres", active_role: "private_media_gateway", can_login: true, is_superuser: false, bypasses_rls: true },
    { login_role: "service_role", active_role: "private_media_gateway", can_login: true, is_superuser: false, bypasses_rls: true },
    { login_role: "creator_library_login", active_role: "creator_library_login", can_login: true, is_superuser: false, bypasses_rls: false },
    { login_role: "creator_library_login", active_role: "private_media_gateway", can_login: true, is_superuser: true, bypasses_rls: false },
    { login_role: "creator_library_login", active_role: "private_media_gateway", can_login: true, is_superuser: false, bypasses_rls: true },
  ];
  for (const row of rows) await t.test(row.login_role + "/" + row.active_role, async () => {
    const worker = createCreatorLibraryWorker({ createClient: () => ({
      connect: async () => {}, query: async () => ({ rows: [row] }), end: async () => {},
    }) });
    const response = await worker.fetch(request("/readyz"), hyperdrive);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).reason, "database_role_not_least_privilege");
  });
});
test("role-switch failure fails closed", async () => {
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => {}, query: async () => { throw Error("permission denied"); }, end: async () => {},
  }) });
  assert.equal((await worker.fetch(request("/readyz"), hyperdrive)).status, 503);
});
test("application routes remain closed until implemented", async () => {
  const worker = createCreatorLibraryWorker();
  const response = await worker.fetch(request("/api/creators/example/library/catalogue"), {});
  assert.equal(response.status, 501);
  assert.match((await response.json()).error, /not implemented/);
});
