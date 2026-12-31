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
