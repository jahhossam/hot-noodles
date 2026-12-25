import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { storageSeed } from "../src/fixtures.js";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { PostgresViewOnceRepository } from "../src/postgres-view-once-repository.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the PostgreSQL gateway smoke test.");

const pool = new Pool({ connectionString: databaseUrl, max: 4 });
const memberId = randomUUID();
const creatorId = randomUUID();
const moderatorId = randomUUID();
const viewOnceUploadSessionId = randomUUID();
const viewOnceFixtureBytes = storageSeed.find(item => item.key === "fixture/view-once/clip-a").bytes;
const viewOnceFixtureSha256 = createHash("sha256").update(viewOnceFixtureBytes).digest("hex");
const viewOnceProcessedKey = "private/view-once-processed/" + randomUUID();
const viewOncePosterKey = "private/view-once-posters/" + randomUUID() + ".jpg";
const publishableKey = "sb_publishable_local_gateway_smoke_key";
const testTokenExpiry = Math.floor(Date.now() / 1000) + 3600;
function testBearer(subject) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [encode({ alg: "HS256", typ: "JWT" }), encode({
    sub: subject, aud: "authenticated", role: "authenticated",
    exp: testTokenExpiry,
  }), "local-test-signature"].join(".");
}
const creatorToken = testBearer(creatorId);
const memberToken = testBearer(memberId);
const gatewayUrl = new URL(databaseUrl);
gatewayUrl.username = "private_media_gateway_login";
gatewayUrl.password = "ci-only-private-media-gateway-password";
const viewOnceGatewayPool = new Pool({ connectionString: gatewayUrl.toString(), max: 4 });
const viewOnceRepository = new PostgresViewOnceRepository({
  pool: viewOnceGatewayPool, databaseRole: "private_media_gateway",
});
const viewOnceStatusId = randomUUID();
const viewOnceClipId = randomUUID();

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
      NODE_ENV: 'test',
      PORT: String(port),
      ACCESS_REPOSITORY: "postgres",
      DATABASE_URL: gatewayUrl.toString(),
      DATABASE_ROLE: "private_media_gateway",
      SUPABASE_AUTH_MODE: "true",
      SUPABASE_AUTH_TEST_STUB: "true",
      SUPABASE_AUTH_URL: "http://127.0.0.1:" + port,
      SUPABASE_PUBLISHABLE_KEY: publishableKey,
      SUPABASE_AUTH_TEST_OWNER_TOKEN: creatorToken,
      SUPABASE_AUTH_TEST_OWNER_ID: creatorId,
      SUPABASE_AUTH_TEST_VIEWER_TOKEN: memberToken,
      SUPABASE_AUTH_TEST_VIEWER_ID: memberId,
      PRIVATE_MEDIA_TEST_CREATOR_ID: creatorId,
      PRIVATE_MEDIA_TEST_MEMBER_ID: memberId,
      PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY: viewOnceProcessedKey,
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
  await pool.query("INSERT INTO auth.users (id) VALUES ($1), ($2), ($3) ON CONFLICT (id) DO NOTHING", [memberId, creatorId, moderatorId]);
  await pool.query(
    "INSERT INTO private_media.view_once_moderators (user_id, active) VALUES ($1, true)",
    [moderatorId],
  );
  await pool.query("INSERT INTO private_media.creator_memberships (member_id, creator_id, status, started_at, expires_at) VALUES ($1, $2, 'active', now() - interval '3 days', now() + interval '30 days') ON CONFLICT (member_id, creator_id) DO UPDATE SET status='active', started_at=EXCLUDED.started_at, expires_at=EXCLUDED.expires_at", [memberId, creatorId]);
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
  await pool.query("DELETE FROM private_media.playback_sessions WHERE viewer_id = $1 AND creator_id = $2", [memberId, creatorId]);

  const now = new Date();
  const status = await viewOnceRepository.createStatus({
    statusId: viewOnceStatusId, ownerId: creatorId, now: now.toISOString(),
  });
  await pool.query(
    `INSERT INTO private_media.view_once_upload_sessions
      (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
       duration_ms, content_type, staging_object_key, final_object_key,
       uploaded_size, actual_sha256, state, created_at, expires_at, finalized_at,
       updated_at, processed_object_key, poster_object_key, processed_size,
       processed_sha256, poster_size, poster_sha256, processed_duration_ms,
       rights_attested_at, rights_attested_by, moderation_status,
       moderation_reviewed_at, moderation_reviewed_by)
     VALUES ($1,$2,$3,$4,$5,$6,1000,'video/mp4',$7,$8,$5,$6,'validated',
       $9,$10,$9,$9,$11,$12,$5,$6,4,$13,1000,$9,$3,'approved',$9,$14)`,
    [
      viewOnceUploadSessionId, viewOnceClipId, creatorId, status.id,
      viewOnceFixtureBytes.length, viewOnceFixtureSha256,
      "staging/view-once/" + viewOnceUploadSessionId,
      "private/view-once/" + viewOnceClipId,
      new Date(now.getTime() - 60_000).toISOString(),
      new Date(now.getTime() + 20 * 60_000).toISOString(),
      viewOnceProcessedKey, viewOncePosterKey,
      createHash("sha256").update(Buffer.from([0xff, 0xd8, 0xff, 0xd9])).digest("hex"),
      moderatorId,
    ],
  );
  const moderatorId = randomUUID();
  const uploadSessionId = randomUUID();
  const processedKey = "private/view-once-processed/" + viewOnceClipId;
  const posterKey = "private/view-once-posters/" + viewOnceClipId + ".jpg";
  const fixtureBytes = storageSeed.find(item => item.key === "fixture/view-once/clip-a").bytes;
  const fixtureHash = createHash("sha256").update(fixtureBytes).digest("hex");
  await pool.query("INSERT INTO auth.users (id) VALUES ($1) ON CONFLICT DO NOTHING", [moderatorId]);
  await pool.query("INSERT INTO private_media.view_once_moderators (user_id, active) VALUES ($1, true)", [moderatorId]);
  await pool.query(
    `INSERT INTO private_media.view_once_upload_sessions
      (id, asset_id, owner_id, status_id, expected_size, expected_sha256, duration_ms,
       content_type, staging_object_key, state, created_at, expires_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,1000,'video/mp4',$7,'created',now(),now()+interval '20 minutes',now())`,
    [uploadSessionId, viewOnceClipId, creatorId, status.id, fixtureBytes.length, fixtureHash,
      "staging/view-once/" + uploadSessionId],
  );
  await pool.query(
    `UPDATE private_media.view_once_upload_sessions
     SET state='validated', uploaded_size=expected_size, actual_sha256=expected_sha256,
         final_object_key=$2, finalized_at=now(), processed_object_key=$3, poster_object_key=$4,
         processed_size=expected_size, processed_sha256=expected_sha256,
         poster_size=4, poster_sha256=$5, processed_duration_ms=1000
     WHERE id=$1`,
    [uploadSessionId, "private/view-once/" + viewOnceClipId, processedKey, posterKey,
      createHash("sha256").update(Buffer.from([255, 216, 255, 217])).digest("hex")],
  );
  await pool.query(
    `UPDATE private_media.view_once_upload_sessions
     SET rights_attested_by=owner_id, moderation_status='approved', moderation_reviewed_by=$2
     WHERE id=$1`,
    [uploadSessionId, moderatorId],
  );
  await viewOnceRepository.publishClip({
    statusId: status.id, ownerId: creatorId, clipId: viewOnceClipId,
    objectKey: viewOnceProcessedKey, coverObjectKey: viewOncePosterKey,
    durationMs: 1_000, byteSize: viewOnceFixtureBytes.length,
    sha256: viewOnceFixtureSha256, contentType: "video/mp4",
    publishedAt: now.toISOString(),
  });

  const port = await freePort();
  let base = await startGateway(port);

  const viewOnceClaim = await fetch(base + `/api/view-once/${viewOnceClipId}/claim`, {
    method: "POST",
    headers: { Authorization: "Bearer " + memberToken, apikey: publishableKey },
  });
  await expectStatus(viewOnceClaim, 201);
  const claimData = await viewOnceClaim.json();
  assert.equal(claimData.state, "reserved");
  const viewOnceSetCookies = viewOnceClaim.headers.get("set-cookie") || "";
  const viewOnceApiCookie = viewOnceSetCookies.match(/hn_view_once_api=[^;]+/)?.[0];
  const viewOnceMediaCookie = viewOnceSetCookies.match(/hn_view_once_media=[^;]+/)?.[0];
  assert.ok(viewOnceApiCookie && viewOnceMediaCookie, "claim must issue separate API and media cookies");
  assert.match(viewOnceSetCookies, /HttpOnly/);
  assert.match(viewOnceSetCookies, /Path=\/api\/view-once\//);
  assert.match(viewOnceSetCookies, /Path=\/media\/view-once\//);

  const secondViewOnceClaim = await fetch(base + `/api/view-once/${viewOnceClipId}/claim`, {
    method: "POST",
    headers: { Authorization: "Bearer " + memberToken, apikey: publishableKey },
  });
  await expectStatus(secondViewOnceClaim, 409);

  const create = await fetch(base + `/api/creators/${creatorId}/library/library-video-a/playback-sessions`, {
    method: "POST",
    headers: { Authorization: "Bearer " + memberToken, apikey: publishableKey },
  });
  await expectStatus(create, 201);
  const created = await create.json();
  const setCookie = create.headers.get("set-cookie");
  assert.ok(setCookie && setCookie.includes("HttpOnly") && setCookie.includes("SameSite=Lax"));
  const cookie = setCookie.split(";")[0];

  await stopGateway();
  base = await startGateway(port);

  const playbackStarted = await fetch(base + `/api/view-once/${viewOnceClipId}/start`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + memberToken,
      apikey: publishableKey,
      Cookie: viewOnceApiCookie,
    },
  });
  await expectStatus(playbackStarted, 200);

  const viewOnceMedia = await fetch(base + `/media/view-once/${viewOnceClipId}`, {
    headers: {
      Cookie: viewOnceMediaCookie,
      Range: "bytes=0-15",
    },
  });
  await expectStatus(viewOnceMedia, 206);
  assert.equal((await viewOnceMedia.arrayBuffer()).byteLength, 16);

  const completionHeaders = {
    Authorization: "Bearer " + memberToken,
    apikey: publishableKey,
    Cookie: viewOnceApiCookie,
  };
  const earlyCompletion = await fetch(base + `/api/view-once/${viewOnceClipId}/complete`, {
    method: "POST", headers: completionHeaders,
  });
  await expectStatus(earlyCompletion, 409);
  await delay(1_100);
  const completed = await fetch(base + `/api/view-once/${viewOnceClipId}/complete`, {
    method: "POST", headers: completionHeaders,
  });
  await expectStatus(completed, 200);
  assert.equal((await completed.json()).state, "completed");
  const consumedMedia = await fetch(base + `/media/view-once/${viewOnceClipId}`, {
    headers: { Cookie: viewOnceMediaCookie },
  });
  await expectStatus(consumedMedia, 403);

  const mediaPath = created.playbackPath;
  const firstRange = await fetch(base + mediaPath, {
    headers: { Cookie: cookie, Range: "bytes=0-31" },
  });
  await expectStatus(firstRange, 206);
  assert.equal(firstRange.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(firstRange.headers.get("content-range"), "bytes 0-31/262144");
  assert.equal((await firstRange.arrayBuffer()).byteLength, 32);

  const suspend = await fetch(base + `/api/creators/${creatorId}/memberships/${memberId}/suspend`, {
    method: "POST",
    headers: { Authorization: "Bearer " + creatorToken, apikey: publishableKey },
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

  process.stdout.write("PASS: PostgreSQL-backed gateway survives restart with a durable View Once lease, serves Range bytes, validates elapsed playback completion and consumes the viewer lease, and revokes Creator Library access after membership suspension.\\n");
} finally {
  await stopGateway();
  await viewOnceRepository.removeClip({
    ownerId: creatorId, clipId: viewOnceClipId, now: new Date().toISOString(),
  }).catch(() => {});
  await pool.query("DELETE FROM private_media.view_once_statuses WHERE id = $1", [viewOnceStatusId]).catch(() => {});
  await pool.query(
    "DELETE FROM private_media.playback_sessions WHERE viewer_id = $1 AND creator_id = $2",
    [memberId, creatorId],
  ).catch(() => {});
  await pool.query(
    "UPDATE private_media.creator_memberships SET status='active', suspended_at=NULL, revoked_at=NULL, updated_at=now() WHERE member_id=$1 AND creator_id=$2",
    [memberId, creatorId],
  ).catch(() => {});
  await viewOnceGatewayPool.end().catch(() => {});
  await pool.end();
}
