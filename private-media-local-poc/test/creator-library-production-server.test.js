import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryProductionServer } from "../src/creator-library-production-server.js";

const subject = "33333333-3333-4333-8333-333333333333";
const creatorId = "11111111-1111-4111-8111-111111111111";
const secret = "local-test-secret-that-is-at-least-32-bytes-long";

function env(overrides = {}) {
  return {
    CREATOR_LIBRARY_DATABASE_URL: "postgres://gateway_login:local-test-password@db.example.com:5432/postgres?sslmode=require",
    CREATOR_LIBRARY_PUBLIC_ORIGIN: "https://app.example.com",
    CREATOR_LIBRARY_HOST: "127.0.0.1",
    CREATOR_LIBRARY_PORT: "0",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PROJECT_REF: "project",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key",
    SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SUBJECT: subject,
    SUPABASE_LEGACY_JWT_SECRET: secret,
    ...overrides,
  };
}

function fakePool({ gatewayMember = true } = {}) {
  return {
    async connect() {
      throw new Error("Unexpected database transaction in HTTP bootstrap test.");
    },
    async query(sql) {
      if (sql.includes("pg_has_role")) {
        return { rows: [{
          is_gateway_member: gatewayMember,
          rolsuper: false,
          rolinherit: false,
          rolbypassrls: false,
        }] };
      }
      return { rows: [{ ok: 1 }] };
    },
  };
}

test("production service mounts only the independent Creator Library API with health and readiness checks", async () => {
  const app = createCreatorLibraryProductionServer({ env: env(), pool: fakePool() });
  try {
    const address = await app.listen();
    const base = "http://127.0.0.1:" + address.port;

    const health = await fetch(base + "/healthz", { headers: { Origin: "https://app.example.com" } });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("access-control-allow-origin"), "https://app.example.com");
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await health.json()).service, "creator-library-gateway");

    const ready = await fetch(base + "/readyz");
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).status, "ready");

    const preflight = await fetch(base + "/api/creators/" + creatorId + "/library/uploads", {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.example.com",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://app.example.com");
    assert.match(preflight.headers.get("access-control-allow-methods"), /DELETE/);

    const unauthorized = await fetch(base + "/api/creators/" + creatorId + "/library/uploads", {
      method: "POST",
      headers: { Origin: "https://app.example.com", "Content-Type": "application/json" },
      body: JSON.stringify({ contentType: "video/mp4", sizeBytes: 10 }),
    });
    assert.equal(unauthorized.status, 401);
    await unauthorized.text();

    const membershipUnauthorized = await fetch(base + "/api/creators/" + creatorId + "/membership", {
      headers: { Origin: "https://app.example.com" },
    });
    assert.equal(membershipUnauthorized.status, 401);
    assert.equal((await membershipUnauthorized.json()).error, "A valid Supabase access token is required.");

    const auditUnauthorized = await fetch(base + "/api/creators/" + creatorId + "/access-audit", {
      headers: { Origin: "https://app.example.com" },
    });
    assert.equal(auditUnauthorized.status, 401);
    assert.equal((await auditUnauthorized.json()).error, "A valid Supabase access token is required.");

    const unknown = await fetch(base + "/not-a-production-route");
    assert.equal(unknown.status, 404);
    await unknown.text();

    const deniedOrigin = await fetch(base + "/healthz", {
      headers: { Origin: "https://attacker.example" },
    });
    assert.equal(deniedOrigin.status, 403);
    await deniedOrigin.text();
  } finally {
    await app.close();
  }
});

test("production service refuses privileged database logins and non-TLS remote PostgreSQL", () => {
  assert.throws(() => createCreatorLibraryProductionServer({
    env: env({ CREATOR_LIBRARY_DATABASE_URL: "postgres://postgres:secret@db.example.com:5432/postgres?sslmode=require" }),
    pool: fakePool(),
  }), /dedicated backend login role/);

  assert.throws(() => createCreatorLibraryProductionServer({
    env: env({ CREATOR_LIBRARY_DATABASE_URL: "postgres://gateway_login:secret@db.example.com:5432/postgres" }),
    pool: fakePool(),
  }), /must require TLS/);
});

test("production service requires a signing key and an exact public HTTPS origin", () => {
  assert.throws(() => createCreatorLibraryProductionServer({
    env: env({ SUPABASE_LEGACY_JWT_SECRET: undefined }),
    pool: fakePool(),
  }), /worker signing JWK/);

  assert.throws(() => createCreatorLibraryProductionServer({
    env: env({ CREATOR_LIBRARY_PUBLIC_ORIGIN: "https://app.example.com/untrusted-path" }),
    pool: fakePool(),
  }), /must be an HTTPS origin/);
});

test("production service refuses to listen unless the DB login is a NOINHERIT, non-bypass member of the gateway role", async () => {
  const app = createCreatorLibraryProductionServer({ env: env(), pool: fakePool({ gatewayMember: false }) });
  await assert.rejects(app.listen(), /dedicated NOINHERIT, NOBYPASSRLS member/);
  await app.close();
});

test("membership changes require the authenticated creator and write an audited transition", async () => {
  const now = new Date().toISOString();
  const memberId = "22222222-2222-4222-8222-222222222222";
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql.includes("UPDATE private_media.creator_library_memberships")) {
            return { rows: [{
              id: "44444444-4444-4444-8444-444444444444",
              creator_id: creatorId,
              member_id: memberId,
              state: values[3],
              starts_at: new Date(Date.now() - 60_000),
              ends_at: null,
              suspended_at: values[3] === "suspended" ? new Date(now) : null,
              created_at: new Date(now),
              updated_at: new Date(now),
            }], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
        release() {},
      };
    },
    async query(sql) {
      if (sql.includes("pg_has_role")) return { rows: [{
        is_gateway_member: true, rolsuper: false, rolinherit: false, rolbypassrls: false,
      }] };
      return { rows: [] };
    },
  };
  const app = createCreatorLibraryProductionServer({
    env: env(),
    pool,
    fetchImpl: async () => new Response(JSON.stringify({ id: creatorId }), {
      status: 200, headers: { "Content-Type": "application/json" },
    }),
  });
  try {
    const address = await app.listen();
    const url = "http://127.0.0.1:" + address.port + "/api/creators/" + creatorId + "/members/" + memberId + "/membership";
    const denied = await fetch(url, {
      method: "PATCH",
      headers: { Authorization: "Bearer valid-test-access-token", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "suspend" }),
    });
    assert.equal(denied.status, 200);
    const deniedBody = await denied.json();
    assert.equal(deniedBody.membership.state, "suspended");
    assert.equal(deniedBody.active, false);
    assert.ok(calls.some(call => call.sql.includes("INSERT INTO private_media.creator_library_access_audit")));

    const outsiderApp = createCreatorLibraryProductionServer({
      env: env(),
      pool: fakePool(),
      fetchImpl: async () => new Response(JSON.stringify({ id: subject }), {
        status: 200, headers: { "Content-Type": "application/json" },
      }),
    });
    try {
      const outsiderAddress = await outsiderApp.listen();
      const forbidden = await fetch("http://127.0.0.1:" + outsiderAddress.port +
        "/api/creators/" + creatorId + "/members/" + memberId + "/membership", {
        method: "PATCH",
        headers: { Authorization: "Bearer valid-test-access-token", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "suspend" }),
      });
      assert.equal(forbidden.status, 403);
      assert.equal((await forbidden.json()).error, "Only the creator can change membership access.");
    } finally {
      await outsiderApp.close();
    }
  } finally {
    await app.close();
  }
});

test("catalogue denies viewers without an active creator membership", async () => {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
    async query(sql) {
      if (sql.includes("pg_has_role")) return { rows: [{
        is_gateway_member: true, rolsuper: false, rolinherit: false, rolbypassrls: false,
      }] };
      return { rows: [] };
    },
  };
  const app = createCreatorLibraryProductionServer({
    env: env(),
    pool,
    fetchImpl: async () => new Response(JSON.stringify({ id: subject }), {
      status: 200, headers: { "Content-Type": "application/json" },
    }),
  });
  try {
    const address = await app.listen();
    const response = await fetch("http://127.0.0.1:" + address.port +
      "/api/creators/" + creatorId + "/library/catalogue", {
      headers: { Authorization: "Bearer valid-test-access-token" },
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, "An active Creator Library membership is required.");
    assert.ok(calls.some(call => call.sql.includes("FROM private_media.creator_library_memberships")));
    assert.equal(calls.some(call => call.sql.includes("FROM private_media.creator_library_assets")), false);
  } finally {
    await app.close();
  }
});


test("native playback uses an HttpOnly session cookie for authenticated byte-range video", async () => {
  const viewerId = subject;
  const uploadSessionId = "44444444-4444-4444-8444-444444444444";
  const assetId = "55555555-5555-4555-8555-555555555555";
  const objectKey = creatorId + "/" + uploadSessionId + "/video.mp4";
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql.includes("create_creator_library_playback_session")) return { rows: [{ created: true }] };
          if (sql.includes("authorize_creator_library_playback_session")) return { rows: [{ viewer_id: viewerId, session_id: "66666666-6666-4666-8666-666666666666" }] };
          if (sql.includes("get_creator_library_playback_target")) {
            return { rows: [{
              asset_id: assetId, creator_id: creatorId, upload_session_id: uploadSessionId,
              object_key: objectKey, mime_type: "video/mp4", size_bytes: "4",
            }] };
          }
          return { rows: [], rowCount: 1 };
        },
        release() {},
      };
    },
    async query(sql) {
      if (sql.includes("pg_has_role")) return { rows: [{
        is_gateway_member: true, rolsuper: false, rolinherit: false, rolbypassrls: false,
      }] };
      return { rows: [] };
    },
  };
  let storageRequest;
  const app = createCreatorLibraryProductionServer({
    env: env(),
    pool,
    fetchImpl: async (url, options = {}) => {
      if (String(url).includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: viewerId }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      storageRequest = { url: String(url), options };
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": "4",
          "Content-Range": "bytes 0-3/100",
          "Accept-Ranges": "bytes",
        },
      });
    },
  });
  try {
    const address = await app.listen();
    const sessionResponse = await fetch("http://127.0.0.1:" + address.port +
      "/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", {
      method: "POST",
      headers: { Authorization: "Bearer valid-test-access-token" },
    });
    assert.equal(sessionResponse.status, 201);
    const cookie = sessionResponse.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=/);
    const sessionPayload = await sessionResponse.json();
    assert.equal(sessionPayload.playbackUrl, "/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback");
    const response = await fetch("http://127.0.0.1:" + address.port + sessionPayload.playbackUrl, {
      headers: { Cookie: cookie.split(";")[0], Range: "bytes=0-3" },
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-type"), "video/mp4");
    assert.equal(response.headers.get("content-range"), "bytes 0-3/100");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3, 4]);
    assert.equal(storageRequest.options.headers.Range, "bytes=0-3");
    assert.equal(storageRequest.url, "https://project.supabase.co/storage/v1/object/authenticated/creator-library-private/" + objectKey);
    const jwt = storageRequest.options.headers.Authorization.slice("Bearer ".length);
    const payload = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));
    assert.equal(payload.role, "private_media_creator_library_delivery_worker");
    assert.equal(payload.sub, viewerId);
    assert.equal(payload.viewer_id, viewerId);
    assert.equal(payload.creator_library_asset_id, assetId);
    assert.equal(payload.storage_object_key, objectKey);
    assert.equal(payload.exp - payload.iat, 30);
    assert.ok(calls.some(call => call.sql.includes("create_creator_library_playback_session")));
    assert.ok(calls.some(call => call.sql.includes("authorize_creator_library_playback_session")));
    assert.ok(calls.some(call => call.sql.includes("get_creator_library_playback_target")));
    const auditCall = calls.find(call => call.sql.includes("INSERT INTO private_media.creator_library_access_audit"));
    assert.ok(auditCall, "successful playback must be durably audited before streaming");
    assert.equal(auditCall.values[2], assetId);
    assert.equal(auditCall.values[3], viewerId);
    assert.equal(auditCall.values[4], "video_playback");
    assert.equal(auditCall.values[5], "allow");
    assert.equal(auditCall.values[6], "video_stream_authorized");
    assert.equal(auditCall.values[7], 206);
    assert.equal(auditCall.values[9], true);
  } finally {
    await app.close();
  }
});

test("native playback rejects requests without a valid HttpOnly session cookie", async () => {
  const app = createCreatorLibraryProductionServer({
    env: env(),
    pool: fakePool(),
    fetchImpl: async url => new Response(JSON.stringify({ id: subject }), {
      status: 200, headers: { "Content-Type": "application/json" },
    }),
  });
  try {
    const address = await app.listen();
    const response = await fetch("http://127.0.0.1:" + address.port +
      "/api/creators/" + creatorId + "/library/assets/55555555-5555-4555-8555-555555555555/playback", {
      headers: { Range: "bytes=0-1,4-5" },
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "A valid playback session is required.");
  } finally {
    await app.close();
  }
});
