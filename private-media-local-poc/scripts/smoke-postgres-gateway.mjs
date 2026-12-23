import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the PostgreSQL gateway smoke test.");

const pool = new Pool({ connectionString: databaseUrl, max: 4 });
const gatewayUrl = new URL(databaseUrl);
gatewayUrl.username = "private_media_gateway_login";
gatewayUrl.password = "ci-only-private-media-gateway-password";

async function expectStatus(response, expected) {
  if (response.status !== expected) {
    throw new Error(`Expected HTTP ${expected}, received ${response.status}: ${await response.text()}`);
  }
}
let child = null;
let childOutput = "";

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startGateway(port) {
  childOutput = "";
  child = spawn(process.execPath, ["src/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      ACCESS_REPOSITORY: "postgres",
      DATABASE_URL: gatewayUrl.toString(),
      DATABASE_ROLE: "private_media_gateway",
      SUPABASE_AUTH_MODE: "false",
      MEDIA_FIXTURE_DIR: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", chunk => { childOutput += chunk.toString(); });
  child.stderr.on("data", chunk => { childOutput += chunk.toString(); });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Gateway exited during startup: " + childOutput);
    try {
      const response = await fetch(base + "/health");
      if (response.ok) {
        const health = await response.json();
        assert.equal(health.accessRepository, "postgresql-local-poc");
        return base;
      }
    } catch {}
    await delay(100);
  }
  throw new Error("Gateway did not become healthy: " + childOutput);
}

async function stopGateway() {
  if (!child) return;
  const current = child;
  child = null;
  if (current.exitCode === null) {
    current.kill("SIGTERM");
    await Promise.race([
      new Promise(resolve => current.once("exit", resolve)),
      delay(3000).then(() => { if (current.exitCode === null) current.kill("SIGKILL"); }),
    ]);
  }
}

try {
  await pool.query(await readFile("scripts/postgres-local-schema.sql", "utf8"));
  await pool.query(await readFile("scripts/postgres-local-seed.sql", "utf8"));
  await pool.query(`
    DO $login_role$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_gateway_login') THEN
        CREATE ROLE private_media_gateway_login LOGIN NOINHERIT NOBYPASSRLS PASSWORD 'ci-only-private-media-gateway-password';
      END IF;
    END
    $login_role$;
    ALTER ROLE private_media_gateway_login LOGIN NOINHERIT NOBYPASSRLS PASSWORD 'ci-only-private-media-gateway-password';
    GRANT private_media_gateway TO private_media_gateway_login;
  `);
  await pool.query("DELETE FROM private_media.playback_sessions WHERE viewer_id = $1 AND creator_id = $2", ["member-1", "owner-1"]);

  const port = await freePort();
  let base = await startGateway(port);

  const create = await fetch(base + "/api/creators/owner-1/library/library-video-a/playback-sessions", {
    method: "POST",
    headers: { "X-Demo-User": "member-1" },
  });
  await expectStatus(create, 201);
  const created = await create.json();
  const setCookie = create.headers.get("set-cookie");
  assert.ok(setCookie && setCookie.includes("HttpOnly") && setCookie.includes("SameSite=Lax"));
  const cookie = setCookie.split(";")[0];

  await stopGateway();
  base = await startGateway(port);

  const mediaPath = created.playbackPath;
  const firstRange = await fetch(base + mediaPath, {
    headers: { Cookie: cookie, Range: "bytes=0-31" },
  });
  await expectStatus(firstRange, 206);
  assert.equal(firstRange.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(firstRange.headers.get("content-range"), "bytes 0-31/262144");
  assert.equal((await firstRange.arrayBuffer()).byteLength, 32);

  const suspend = await fetch(base + "/api/creators/owner-1/memberships/member-1/suspend", {
    method: "POST",
    headers: { "X-Demo-User": "owner-1" },
  });
  await expectStatus(suspend, 200);
  const denied = await fetch(base + mediaPath, {
    headers: { Cookie: cookie, Range: "bytes=32-63" },
  });
  await expectStatus(denied, 410);

  const stored = await pool.query(
    "SELECT state FROM private_media.playback_sessions WHERE id = $1",
    [created.sessionId],
  );
  assert.equal(stored.rows[0]?.state, "revoked");

  process.stdout.write("PASS: PostgreSQL-backed gateway survives process restart, serves authenticated Range bytes, and revokes access after membership suspension.\\n");
} finally {
  await stopGateway();
  await pool.query(
    "DELETE FROM private_media.playback_sessions WHERE viewer_id = $1 AND creator_id = $2",
    ["member-1", "owner-1"],
  ).catch(() => {});
  await pool.query(
    "UPDATE private_media.creator_memberships SET status='active', suspended_at=NULL, revoked_at=NULL, updated_at=now() WHERE member_id='member-1' AND creator_id='owner-1'",
  ).catch(() => {});
  await pool.end();
}
