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

const creatorId = "123e4567-e89b-42d3-a456-426614174000";
const memberId = "123e4567-e89b-42d3-a456-426614174001";
const authRequest = (creator, authorization = "Bearer " + "a".repeat(32)) =>
  new Request("https://worker.test/api/creators/" + creator + "/membership", {
    headers: { Authorization: authorization },
  });

test("membership lookup requires a bearer token", async () => {
  const worker = createCreatorLibraryWorker();
  const response = await worker.fetch(authRequest(creatorId, ""), hyperdrive);
  assert.equal(response.status, 401);
});

test("membership lookup rejects invalid Supabase identity", async () => {
  const worker = createCreatorLibraryWorker({ verifyAccessToken: async () => { const e = Error("bad"); e.status = 401; throw e; } });
  const response = await worker.fetch(authRequest(creatorId), hyperdrive);
  assert.equal(response.status, 401);
});

test("creator reads own membership as owner without a database query", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }),
  });
  const response = await worker.fetch(authRequest(creatorId), hyperdrive);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { creator: true, membership: null, active: true });
  assert.equal(connected, false);
});

test("member membership lookup switches to gateway role and queries only the verified actor", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.startsWith("SELECT")) return { rows: [{
          id: "223e4567-e89b-42d3-a456-426614174000",
          state: "active",
          starts_at: new Date(Date.now() - 60000),
          ends_at: null,
        }] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(authRequest(creatorId), hyperdrive);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.creator, false);
  assert.equal(body.active, true);
  assert.equal(calls[0].sql, "SET ROLE private_media_gateway");
  assert.deepEqual(calls[1].values, [creatorId, memberId]);
});

test("membership lookup fails closed when Hyperdrive is missing", async () => {
  const worker = createCreatorLibraryWorker({ verifyAccessToken: async () => memberId });
  const response = await worker.fetch(authRequest(creatorId), {});
  assert.equal(response.status, 503);
});
