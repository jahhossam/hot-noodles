import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileFixtureStorageAdapter, MemoryStorageAdapter } from "../src/storage.js";

const PORT = 4187;
const BASE = `http://127.0.0.1:${PORT}`;
let server;
let fixtureDir;
const streamedFixture = Buffer.from(Array.from({ length: 256 * 1024 }, (_, index) => index % 251));

async function request(path, { actor, method = "GET", headers = {}, body } = {}) {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      ...(actor ? { "X-Demo-User": actor } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { response, data };
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const { response } = await request("/health");
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Local mock server did not become ready.");
}

before(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "hot-noodles-media-"));
  await writeFile(join(fixtureDir, "landscape-720p-audio-normalized.mp4"), streamedFixture);
  server = spawn(process.execPath, ["src/server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: String(PORT), MEDIA_FIXTURE_DIR: fixtureDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForServer();
});

after(async () => {
  server?.kill("SIGTERM");
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
});

test("storage adapter streams fixed fixture objects and falls back to memory objects", async () => {
  const memory = new MemoryStorageAdapter([{ key: "memory/object", bytes: Buffer.from("memory-bytes") }]);
  const adapter = new FileFixtureStorageAdapter(memory, {
    directory: fixtureDir,
    objects: { "fixture/object": "landscape-720p-audio-normalized.mp4" },
  });

  const fileMetadata = await adapter.getObjectMetadata("fixture/object");
  assert.equal(fileMetadata.size, streamedFixture.length);
  const fileChunks = [];
  for await (const chunk of adapter.createReadStream("fixture/object", { start: 10, end: 19 })) {
    fileChunks.push(chunk);
  }
  assert.deepEqual(Buffer.concat(fileChunks), streamedFixture.subarray(10, 20));

  const memoryMetadata = await adapter.getObjectMetadata("memory/object");
  assert.equal(memoryMetadata.size, 12);
  const memoryChunks = [];
  for await (const chunk of adapter.createReadStream("memory/object", { start: 0, end: 5 })) {
    memoryChunks.push(chunk);
  }
  assert.equal(Buffer.concat(memoryChunks).toString(), "memory");

  assert.throws(() => new FileFixtureStorageAdapter(memory, {
    directory: fixtureDir,
    objects: { "unsafe/object": "../outside.mp4" },
  }), /fixed filenames/);
  assert.throws(() => new FileFixtureStorageAdapter(memory, {
    directory: fixtureDir,
    objects: { "unsafe/dot": ".." },
  }), /fixed filenames/);
});

test("health identifies the isolated in-memory mock and rejects no-auth protected access", async () => {
  const health = await request("/health");
  assert.equal(health.response.status, 200);
  assert.equal(health.data.productionConnected, false);
  assert.match(health.data.storageProvider, /memory-adapter/);

  const denied = await request("/api/creators/owner-1/library/catalogue");
  assert.equal(denied.response.status, 401);
});

test("creator catalogue and thumbnails are protected, with owner preview access", async () => {
  const anonymous = await request("/api/creators/owner-1/library");
  assert.equal(anonymous.response.status, 200);
  assert.equal("title" in anonymous.data.library, false);

  const outsider = await request("/api/creators/owner-1/library/catalogue", { actor: "non-member-1" });
  assert.equal(outsider.response.status, 403);

  const expired = await request("/api/creators/owner-1/library/catalogue", { actor: "expired-member-1" });
  assert.equal(expired.response.status, 403);

  const member = await request("/api/creators/owner-1/library/catalogue", { actor: "member-1" });
  assert.equal(member.response.status, 200);
  assert.equal(member.data.items[0].title, "Private sample lesson");

  const owner = await request("/api/creators/owner-1/library/catalogue", { actor: "owner-1" });
  assert.equal(owner.response.status, 200);

  const ownerThumbnail = await request("/media/library/library-video-a/thumbnail", { actor: "owner-1" });
  assert.equal(ownerThumbnail.response.status, 200);

  const ownerSession = await request("/api/creators/owner-1/library/library-video-a/playback-sessions", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(ownerSession.response.status, 201);
  const ownerPreview = await request(ownerSession.data.playbackPath, {
    actor: "owner-1", headers: { Range: "bytes=0-15" },
  });
  assert.equal(ownerPreview.response.status, 206);
  assert.equal(ownerPreview.data.length, 16);
});

test("playback is session-bound, supports Range, and suspension revokes future delivery", async () => {
  const created = await request("/api/creators/owner-1/library/library-video-a/playback-sessions", {
    actor: "member-1", method: "POST",
  });
  assert.equal(created.response.status, 201);
  const path = created.data.playbackPath;

  const ranged = await request(path, { actor: "member-1", headers: { Range: "bytes=0-99" } });
  assert.equal(ranged.response.status, 206);
  assert.equal(ranged.data.length, 100);
  assert.equal(ranged.response.headers.get("content-range"), "bytes 0-99/262144");
  assert.equal(ranged.response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.deepEqual(ranged.data, streamedFixture.subarray(0, 100));

  const head = await request(path, { actor: "member-1", method: "HEAD" });
  assert.equal(head.response.status, 200);
  assert.equal(head.response.headers.get("content-length"), String(streamedFixture.length));
  assert.equal(head.data.length, 0);

  const unsatisfiable = await request(path, {
    actor: "member-1", headers: { Range: "bytes=999999-1000000" },
  });
  assert.equal(unsatisfiable.response.status, 416);
  assert.equal(unsatisfiable.response.headers.get("content-range"), "bytes */262144");

  const malformedMultiRange = await request(path, {
    actor: "member-1", headers: { Range: "bytes=0-1,4-5" },
  });
  assert.equal(malformedMultiRange.response.status, 400);

  const stolen = await request(path, { actor: "owner-2" });
  assert.equal(stolen.response.status, 404);

  const suspended = await request("/api/creators/owner-1/memberships/member-1/suspend", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(suspended.response.status, 200);
  const revoked = await request(path, { actor: "member-1" });
  assert.equal(revoked.response.status, 410);

  const reinstated = await request("/api/creators/owner-1/memberships/member-1/reinstate", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(reinstated.response.status, 200);
});

test("download grants remain separate and are revoked when the creator disables downloads", async () => {
  const denied = await request("/api/creators/owner-1/library/library-video-a/downloads", {
    actor: "member-1", method: "POST",
  });
  assert.equal(denied.response.status, 403);

  const enabled = await request("/api/assets/library-video-a/download-permission", {
    actor: "owner-1", method: "POST", body: { enabled: true },
  });
  assert.equal(enabled.response.status, 200);

  const issued = await request("/api/creators/owner-1/library/library-video-a/downloads", {
    actor: "member-1", method: "POST",
  });
  assert.equal(issued.response.status, 201);
  assert.equal(issued.data.purpose, "download_only");

  const downloaded = await request(issued.data.downloadPath, {
    actor: "member-1", headers: { Range: "bytes=0-49" },
  });
  assert.equal(downloaded.response.status, 206);
  assert.match(downloaded.response.headers.get("content-disposition"), /attachment/);
  assert.equal(downloaded.data.length, 50);

  await request("/api/assets/library-video-a/download-permission", {
    actor: "owner-1", method: "POST", body: { enabled: false },
  });
  const revoked = await request(issued.data.downloadPath, { actor: "member-1" });
  assert.equal(revoked.response.status, 410);
});

test("View Once is claim-gated, supports Range, and is consumed only on completion", async () => {
  const beforeClaim = await request("/media/view-once/clip-a", { actor: "member-1" });
  assert.equal(beforeClaim.response.status, 403);

  const claim = await request("/api/view-once/clip-a/claim", { actor: "member-1", method: "POST" });
  assert.equal(claim.response.status, 201);

  const media = await request("/media/view-once/clip-a", {
    actor: "member-1", headers: { Range: "bytes=10-19" },
  });
  assert.equal(media.response.status, 206);
  assert.equal(media.data.length, 10);

  const completed = await request("/api/view-once/clip-a/complete", {
    actor: "member-1", method: "POST",
  });
  assert.equal(completed.response.status, 200);

  const afterCompletion = await request("/media/view-once/clip-a", { actor: "member-1" });
  assert.equal(afterCompletion.response.status, 403);
});

test("upload integrity gate and separate Creator Library moderator approval work", async () => {
  const bytes = Buffer.from("synthetic-video-bytes-for-local-test");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const created = await request("/api/uploads", {
    actor: "owner-1", method: "POST",
    body: { product: "creator_library", expectedSize: bytes.length, expectedSha256: digest, durationSeconds: 30 },
  });
  assert.equal(created.response.status, 201);

  const uploaded = await fetch(BASE + created.data.uploadPath, {
    method: "PUT", headers: { "X-Demo-User": "owner-1", "Content-Type": "application/octet-stream" }, body: bytes,
  });
  assert.equal(uploaded.status, 200);

  const finalized = await request(created.data.finalizePath, { actor: "owner-1", method: "POST" });
  assert.equal(finalized.response.status, 201);
  assert.equal(finalized.data.lifecycleState, "awaiting_validation");

  const validated = await request("/api/assets/" + finalized.data.assetId + "/validate", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(validated.response.status, 200);
  assert.equal(validated.data.moderationStatus, "pending_review");

  const premature = await request("/api/assets/" + finalized.data.assetId + "/publish", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(premature.response.status, 409);

  const approved = await request("/api/moderation/creator-library/" + finalized.data.assetId + "/review", {
    actor: "moderator-1", method: "POST", body: { decision: "approved" },
  });
  assert.equal(approved.response.status, 200);

  const published = await request("/api/assets/" + finalized.data.assetId + "/publish", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(published.response.status, 200);
  assert.equal(published.data.lifecycleState, "published");
});
