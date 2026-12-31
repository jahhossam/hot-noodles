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
  const response = await worker.fetch(request("/api/creators/example/library/uploads"), {});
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


const catalogueUrl = (creator, query = "") => new Request(
  "https://worker.test/api/creators/" + creator + "/library/catalogue" + query,
  { headers: { Authorization: "Bearer " + "b".repeat(32) } },
);
const assetRow = (id = "323e4567-e89b-42d3-a456-426614174000") => ({
  id, creator_id: creatorId, title: "Test video", description: "Description",
  duration_seconds: 42, poster_media_id: null, lifecycle: "published",
  moderation_status: "approved", downloads_enabled: false,
  created_at: new Date("2026-12-30T10:00:00.000Z"), published_at: new Date("2026-12-30T11:00:00.000Z"),
});

test("catalogue rejects missing authentication", async () => {
  const response = await createCreatorLibraryWorker().fetch(
    new Request("https://worker.test/api/creators/" + creatorId + "/library/catalogue"), hyperdrive,
  );
  assert.equal(response.status, 401);
});

test("catalogue validates limit and cursor before opening database", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }),
  });
  const badLimit = await worker.fetch(catalogueUrl(creatorId, "?limit=51"), hyperdrive);
  assert.equal(badLimit.status, 400);
  const badCursor = await worker.fetch(catalogueUrl(creatorId, "?cursor=not-valid!"), hyperdrive);
  assert.equal(badCursor.status, 400);
  assert.equal(connected, false);
});

test("creator catalogue returns creator assets with bounded pagination", async () => {
  const calls = [];
  const rows = [assetRow(), assetRow("423e4567-e89b-42d3-a456-426614174000")];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        return sql.startsWith("SELECT") ? { rows } : { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(catalogueUrl(creatorId, "?limit=1"), hyperdrive);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.creator, true);
  assert.equal(body.assets.length, 1);
  assert.equal(body.assets[0].title, "Test video");
  assert.equal(body.hasMore, true);
  assert.ok(body.nextCursor);
  assert.deepEqual(calls[1].values, [creatorId, true, null, null, 2]);
  assert.match(calls[1].sql, /lifecycle <> 'removed'/);
});

test("member catalogue requires active membership and exposes approved published assets only", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.includes("creator_library_memberships")) return { rows: [{
          state: "active", starts_at: new Date(Date.now() - 60_000), ends_at: null,
        }] };
        if (sql.includes("creator_library_assets")) return { rows: [assetRow()] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(catalogueUrl(creatorId), hyperdrive);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.creator, false);
  assert.equal(body.assets.length, 1);
  const catalogueCall = calls.find(call => call.sql.includes("creator_library_assets"));
  assert.deepEqual(catalogueCall.values, [creatorId, false, null, null, 26]);
  assert.match(catalogueCall.sql, /lifecycle = 'published' AND moderation_status = 'approved'/);
});

test("member catalogue denies missing or expired membership", async () => {
  for (const membership of [
    null,
    { state: "active", starts_at: new Date(Date.now() - 120_000), ends_at: new Date(Date.now() - 60_000) },
  ]) {
    let catalogueQueried = false;
    const worker = createCreatorLibraryWorker({
      verifyAccessToken: async () => memberId,
      createClient: () => ({
        connect: async () => {},
        query: async sql => {
          if (sql.includes("creator_library_memberships")) return { rows: membership ? [membership] : [] };
          if (sql.includes("creator_library_assets")) catalogueQueried = true;
          return { rows: [] };
        },
        end: async () => {},
      }),
    });
    const response = await worker.fetch(catalogueUrl(creatorId), hyperdrive);
    assert.equal(response.status, 403);
    assert.equal(catalogueQueried, false);
  }
});

test("catalogue returns a cursor that can be used for the next page", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        return sql.startsWith("SELECT") ? { rows: [assetRow(), assetRow("423e4567-e89b-42d3-a456-426614174000")] } : { rows: [] };
      },
      end: async () => {},
    }),
  });
  const first = await worker.fetch(catalogueUrl(creatorId, "?limit=1"), hyperdrive);
  const cursor = (await first.json()).nextCursor;
  const second = await worker.fetch(catalogueUrl(creatorId, "?limit=1&cursor=" + encodeURIComponent(cursor)), hyperdrive);
  assert.equal(second.status, 200);
  assert.equal(calls[3].values[2], "2026-12-30T10:00:00.000Z");
  assert.equal(calls[3].values[3], "323e4567-e89b-42d3-a456-426614174000");
});


test("playback session creation requires verified authentication", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({ createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }) });
  const response = await worker.fetch(new Request("https://worker.test/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", { method: "POST" }), hyperdrive);
  assert.equal(response.status, 401);
  assert.equal(connected, false);
});

const assetId = "523e4567-e89b-42d3-a456-426614174000";
test("playback session creation stores only a token hash and sets an HttpOnly scoped cookie", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        return sql.includes("create_creator_library_playback_session") ? { rows: [{ created: true }] } : { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request("https://worker.test/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", {
    method: "POST", headers: { Authorization: "Bearer " + "c".repeat(32) },
  }), { ...hyperdrive, SUPABASE_PROJECT_REF: "uqtrujlkxkvercdcdwml" });
  assert.equal(response.status, 201);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\/api\/creators\/.+\/playback/);
  const createCall = calls.find(call => call.sql.includes("create_creator_library_playback_session"));
  assert.ok(Buffer.isBuffer(createCall.values[4]));
  assert.equal(createCall.values[4].length, 32);
  assert.equal(createCall.values[1], memberId);
  assert.equal(createCall.values[2], creatorId);
  assert.equal(createCall.values[3], assetId);
});

test("playback session revocation is bound to the verified viewer", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => { calls.push({ sql, values }); return { rows: [] }; },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request("https://worker.test/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", {
    method: "DELETE",
    headers: {
      Authorization: "Bearer " + "d".repeat(32),
      Cookie: "cl_playback=" + "e".repeat(43),
    },
  }), hyperdrive);
  assert.equal(response.status, 204);
  const revokeCall = calls.find(call => call.sql.includes("revoke_creator_library_playback_session"));
  assert.ok(revokeCall);
  assert.equal(revokeCall.values[1], memberId);
  assert.equal(revokeCall.values[2], creatorId);
  assert.equal(revokeCall.values[3], assetId);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
});
