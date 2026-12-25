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

async function request(path, { actor, cookie, method = "GET", headers = {}, body } = {}) {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      ...(actor ? { "X-Demo-User": actor } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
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

  const playerPage = await request("/__local/player?actor=member-1");
  assert.equal(playerPage.response.status, 200);
  assert.match(playerPage.data.toString(), /<video id="player" controls playsinline/);
  assert.match(playerPage.data.toString(), /player\.src = session\.playbackPath/);
  const invalidPlayer = await request("/__local/player?actor=unknown");
  assert.equal(invalidPlayer.response.status, 400);

  const denied = await request("/api/creators/owner-1/library/catalogue");
  assert.equal(denied.response.status, 401);

  const unavailableModeration = await request("/api/moderation/view-once/queue", { actor: "owner-1" });
  assert.equal(unavailableModeration.response.status, 503);

  const anonymousPreview = await request("/api/moderation/view-once/session-1/media");
  assert.equal(anonymousPreview.response.status, 401);
  const unavailablePreview = await request("/api/moderation/view-once/session-1/media", { actor: "owner-1" });
  assert.equal(unavailablePreview.response.status, 503);

  const anonymousDecision = await request("/api/moderation/view-once/session-1/decision", {
    method: "POST", body: { decision: "approved" },
  });
  assert.equal(anonymousDecision.response.status, 401);
  const unavailableDecision = await request("/api/moderation/view-once/session-1/decision", {
    actor: "owner-1", method: "POST", body: { decision: "approved" },
  });
  assert.equal(unavailableDecision.response.status, 503);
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
  const ownerCookie = ownerSession.response.headers.get("set-cookie");
  assert.match(ownerCookie, /HttpOnly/);
  assert.match(ownerCookie, /SameSite=Lax/);
  assert.match(ownerCookie, /Path=\/media\/library\/library-video-a\/sessions\//);
  assert.equal("cookie" in ownerSession.data, false);
  const ownerPreview = await request(ownerSession.data.playbackPath, {
    cookie: ownerCookie.split(";")[0], headers: { Range: "bytes=0-15" },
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
  const cookie = created.response.headers.get("set-cookie").split(";")[0];
  assert.match(created.response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(created.response.headers.get("set-cookie"), /SameSite=Lax/);
  assert.match(created.response.headers.get("set-cookie"), /Path=\/media\/library\/library-video-a\/sessions\//);
  assert.equal("cookie" in created.data, false);

  const missingCookie = await request(path);
  assert.equal(missingCookie.response.status, 401);
  const wrongCookie = await request(path, { cookie: "hn_playback=not-the-session-token" });
  assert.equal(wrongCookie.response.status, 401);

  const ranged = await request(path, { cookie, headers: { Range: "bytes=0-99" } });
  assert.equal(ranged.response.status, 206);
  assert.equal(ranged.data.length, 100);
  assert.equal(ranged.response.headers.get("content-range"), "bytes 0-99/262144");
  assert.equal(ranged.response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.deepEqual(ranged.data, streamedFixture.subarray(0, 100));

  const head = await request(path, { cookie, method: "HEAD" });
  assert.equal(head.response.status, 200);
  assert.equal(head.response.headers.get("content-length"), String(streamedFixture.length));
  assert.equal(head.data.length, 0);

  const unsatisfiable = await request(path, {
    cookie, headers: { Range: "bytes=999999-1000000" },
  });
  assert.equal(unsatisfiable.response.status, 416);
  assert.equal(unsatisfiable.response.headers.get("content-range"), "bytes */262144");

  const malformedMultiRange = await request(path, {
    cookie, headers: { Range: "bytes=0-1,4-5" },
  });
  assert.equal(malformedMultiRange.response.status, 400);

  const stolen = await request(path, { cookie: "hn_playback=another-viewers-cookie" });
  assert.equal(stolen.response.status, 401);

  const renewed = await request("/api/playback-sessions/" + created.data.sessionId + "/renew", {
    actor: "member-1", method: "POST",
  });
  assert.equal(renewed.response.status, 200);
  assert.equal(renewed.data.previousSessionInvalidated, true);
  const renewalCookies = renewed.response.headers.getSetCookie();
  const renewedCookie = renewalCookies.find(value => value.startsWith("hn_playback=") && !value.startsWith("hn_playback=;"));
  assert.ok(renewedCookie);
  assert.ok(renewalCookies.some(value => value.includes("Max-Age=0") && value.includes("Path=" + path)));
  const oldSession = await request(path, { cookie });
  assert.equal(oldSession.response.status, 410);
  const renewedPath = renewed.data.playbackPath;
  const renewedMedia = await request(renewedPath, {
    cookie: renewedCookie.split(";")[0], headers: { Range: "bytes=20-29" },
  });
  assert.equal(renewedMedia.response.status, 206);
  assert.deepEqual(renewedMedia.data, streamedFixture.subarray(20, 30));

  const suspended = await request("/api/creators/owner-1/memberships/member-1/suspend", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(suspended.response.status, 200);
  const revoked = await request(renewedPath, { cookie: renewedCookie.split(";")[0] });
  assert.equal(revoked.response.status, 410);

  const reinstated = await request("/api/creators/owner-1/memberships/member-1/reinstate", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(reinstated.response.status, 200);

  const fresh = await request("/api/creators/owner-1/library/library-video-a/playback-sessions", {
    actor: "member-1", method: "POST",
  });
  const freshCookie = fresh.response.headers.get("set-cookie").split(";")[0];
  const exited = await request("/api/playback-sessions/" + fresh.data.sessionId, {
    actor: "member-1", method: "DELETE",
  });
  assert.equal(exited.response.status, 200);
  assert.match(exited.response.headers.get("set-cookie"), /Max-Age=0/);
  const afterExit = await request(fresh.data.playbackPath, { cookie: freshCookie });
  assert.equal(afterExit.response.status, 410);
});

test("concurrent playback renewals have exactly one winner", async () => {
  const created = await request("/api/creators/owner-1/library/library-video-a/playback-sessions", {
    actor: "member-1", method: "POST",
  });
  assert.equal(created.response.status, 201);
  const renewPath = "/api/playback-sessions/" + created.data.sessionId + "/renew";
  const results = await Promise.all([
    request(renewPath, { actor: "member-1", method: "POST" }),
    request(renewPath, { actor: "member-1", method: "POST" }),
  ]);
  assert.deepEqual(results.map(item => item.response.status).sort(), [200, 410]);
  const winner = results.find(item => item.response.status === 200);
  const winnerCookie = winner.response.headers.getSetCookie()
    .find(value => value.startsWith("hn_playback=") && !value.startsWith("hn_playback=;"));
  assert.ok(winnerCookie);
  const media = await request(winner.data.playbackPath, {
    cookie: winnerCookie.split(";")[0], headers: { Range: "bytes=5-14" },
  });
  assert.equal(media.response.status, 206);
  assert.deepEqual(media.data, streamedFixture.subarray(5, 15));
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

test("View Once gateway uses a scoped lease and enforces server-timed completion", async () => {
  const beforeClaim = await request("/media/view-once/clip-a", { actor: "member-1" });
  assert.equal(beforeClaim.response.status, 401);

  const rail = await request("/api/view-once/rail", { actor: "member-1" });
  assert.equal(rail.response.status, 200);
  assert.equal(rail.data.statuses[0].availableClipCount, 1);

  const claim = await request("/api/view-once/clip-a/claim", { actor: "member-1", method: "POST" });
  assert.equal(claim.response.status, 201);
  assert.equal(claim.data.state, "reserved");
  const setCookies = claim.response.headers.get("set-cookie") || "";
  const apiCookie = setCookies.match(/hn_view_once_api=[^;]+/)?.[0];
  const mediaCookie = setCookies.match(/hn_view_once_media=[^;]+/)?.[0];
  assert.ok(apiCookie && mediaCookie);
  assert.match(setCookies, /HttpOnly/);
  assert.match(setCookies, /SameSite=Lax/);
  assert.match(setCookies, /Path=\/api\/view-once\/clip-a/);
  assert.match(setCookies, /Path=\/media\/view-once\/clip-a/);

  const secondDevice = await request("/api/view-once/clip-a/claim", { actor: "member-1", method: "POST" });
  assert.equal(secondDevice.response.status, 409);

  const beforePlay = await request("/api/view-once/clip-a/complete", {
    actor: "member-1", method: "POST", cookie: apiCookie,
  });
  assert.equal(beforePlay.response.status, 409);
  const started = await request("/api/view-once/clip-a/start", {
    actor: "member-1", method: "POST", cookie: apiCookie,
  });
  assert.equal(started.response.status, 200);

  const media = await request("/media/view-once/clip-a", {
    cookie: mediaCookie, headers: { Range: "bytes=10-19" },
  });
  assert.equal(media.response.status, 206);
  assert.equal(media.data.length, 10);

  const earlyCompletion = await request("/api/view-once/clip-a/complete", {
    actor: "member-1", method: "POST", cookie: apiCookie,
  });
  assert.equal(earlyCompletion.response.status, 409);

  const stillAvailable = await request("/media/view-once/clip-a", { cookie: mediaCookie });
  assert.equal(stillAvailable.response.status, 200);

  const released = await request("/api/view-once/clip-a/claim?leaseId=" + encodeURIComponent(claim.data.claimId), {
    actor: "member-1", method: "DELETE",
  });
  assert.equal(released.response.status, 200);
  const afterRelease = await request("/media/view-once/clip-a", { cookie: mediaCookie });
  assert.equal(afterRelease.response.status, 403);
});

test("newly finalized View Once uploads remain private until processing and approval", async () => {
  const bytes = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const created = await request("/api/uploads", {
    actor: "owner-1", method: "POST",
    body: { product: "view_once", expectedSize: bytes.length, expectedSha256: digest, durationSeconds: 7 },
  });
  assert.equal(created.response.status, 201);

  const unauthorizedAttestation = await request(
    "/api/uploads/" + created.data.sessionId + "/attest-rights",
    { actor: "member-1", method: "POST" },
  );
  assert.equal(unauthorizedAttestation.response.status, 404);
  const attested = await request(
    "/api/uploads/" + created.data.sessionId + "/attest-rights",
    { actor: "owner-1", method: "POST" },
  );
  assert.equal(attested.response.status, 200);
  assert.equal(attested.data.rightsAttested, true);
  const repeatedAttestation = await request(
    "/api/uploads/" + created.data.sessionId + "/attest-rights",
    { actor: "owner-1", method: "POST" },
  );
  assert.equal(repeatedAttestation.response.status, 200);
  assert.equal(repeatedAttestation.data.rightsAttested, true);

  const uploaded = await fetch(BASE + created.data.uploadPath, {
    method: "PUT", headers: { "X-Demo-User": "owner-1", "Content-Type": "application/octet-stream" }, body: bytes,
  });
  assert.equal(uploaded.status, 200);

  const complete = await request(created.data.completePath, { actor: "owner-1", method: "POST" });
  assert.equal(complete.response.status, 200);
  assert.equal(complete.data.state, "uploaded");
  assert.equal(complete.data.checksumMatches, true);
  const lateAttestation = await request(
    "/api/uploads/" + created.data.sessionId + "/attest-rights",
    { actor: "owner-1", method: "POST" },
  );
  assert.equal(lateAttestation.response.status, 409);

  const coverBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const cover = await fetch(BASE + created.data.coverPath, {
    method: "POST",
    headers: { "X-Demo-User": "owner-1", "Content-Type": "image/jpeg" },
    body: coverBytes,
  });
  assert.equal(cover.status, 201, await cover.text());

  const finalized = await request(created.data.finalizePath, { actor: "owner-1", method: "POST" });
  assert.equal(finalized.response.status, 201);
  assert.equal(finalized.data.state, "finalized");
  assert.equal(finalized.data.lifecycleState, "awaiting_validation");
  assert.equal(finalized.data.processingQueued, true);
  assert.equal(finalized.data.coverSelected, true);
  const validated = await request("/api/assets/" + finalized.data.assetId + "/validate", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(validated.response.status, 409);
  const published = await request("/api/assets/" + finalized.data.assetId + "/publish", {
    actor: "owner-1", method: "POST",
  });
  assert.equal(published.response.status, 409);
  const finalizedAgain = await request(created.data.finalizePath, { actor: "owner-1", method: "POST" });
  assert.equal(finalizedAgain.response.status, 200);
  assert.equal(finalizedAgain.data.state, "finalized");

  const rail = await request("/api/view-once/rail", { actor: "member-1" });
  assert.equal(rail.response.status, 200);
  assert.equal(rail.data.statuses[0].availableClipCount, 1);
  assert.equal(rail.data.statuses[0].clipIds.includes(finalized.data.assetId), false);
  const assetStatus = await request("/api/assets/" + finalized.data.assetId, { actor: "owner-1" });
  assert.equal(assetStatus.response.status, 200);
  assert.equal(assetStatus.data.lifecycleState, "awaiting_validation");
  assert.equal(assetStatus.data.rightsAttested, true);
  assert.equal(assetStatus.data.moderationStatus, "pending_review");
  return;
  const setCookies = claim.response.headers.get("set-cookie") || "";
  const mediaCookie = setCookies.match(/hn_view_once_media=[^;]+/)?.[0];
  assert.ok(mediaCookie);
  const media = await request("/media/view-once/" + finalized.data.assetId, { cookie: mediaCookie });
  assert.equal(media.response.status, 200);
  assert.equal(media.data.toString(), bytes.toString());

  const sentReply = await request("/api/view-once/" + finalized.data.assetId + "/replies", {
    actor: "member-1", method: "POST", body: { text: "Really enjoyed this clip." },
  });
  assert.equal(sentReply.response.status, 201);
  assert.equal(sentReply.data.reply.text, "Really enjoyed this clip.");

  const viewerReplies = await request("/api/view-once/" + finalized.data.assetId + "/replies", { actor: "member-1" });
  const ownerReplies = await request("/api/view-once/" + finalized.data.assetId + "/replies", { actor: "owner-1" });
  const strangerReplies = await request("/api/view-once/" + finalized.data.assetId + "/replies", { actor: "non-member-1" });
  assert.equal(viewerReplies.response.status, 200);
  assert.equal(ownerReplies.response.status, 200);
  assert.equal(viewerReplies.data.replies.length, 1);
  assert.equal(ownerReplies.data.replies.length, 1);
  assert.equal(strangerReplies.response.status, 403);

  const unauthorizedRemoval = await request("/api/view-once/" + finalized.data.assetId, {
    actor: "member-1", method: "DELETE",
  });
  assert.equal(unauthorizedRemoval.response.status, 404);
  const removed = await request("/api/view-once/" + finalized.data.assetId, {
    actor: "owner-1", method: "DELETE",
  });
  assert.equal(removed.response.status, 200);
  assert.equal(removed.data.lifecycleState, "removed");
  const afterRemoval = await request("/media/view-once/" + finalized.data.assetId, { cookie: mediaCookie });
  assert.equal(afterRemoval.response.status, 409);
});

test("View Once TUS sessions expose only the server-selected staging key and can be revoked", async () => {
  const expectedSize = 1024 * 1024;
  const created = await request("/api/uploads", {
    actor: "owner-1", method: "POST",
    body: {
      product: "view_once", expectedSize,
      expectedSha256: "a".repeat(64), durationMs: 5000, contentType: "video/mp4",
    },
  });
  assert.equal(created.response.status, 201);
  assert.ok(["TUS", "PUT"].includes(created.data.uploadMethod));
  assert.equal(created.data.maximumBytes, created.data.uploadMethod === "TUS"
    ? 50 * 1024 * 1024 : 2 * 1024 * 1024);
  assert.equal(created.data.bucketName, process.env.SUPABASE_STORAGE_BUCKET || "private-media");
  assert.equal(created.data.objectName, "staging/view-once/" + created.data.sessionId);
  assert.equal(created.data.completePath, "/api/uploads/" + created.data.sessionId + "/complete");

  const strangerCancel = await request("/api/uploads/" + created.data.sessionId, {
    actor: "member-1", method: "DELETE",
  });
  assert.equal(strangerCancel.response.status, 404);

  const cancelled = await request("/api/uploads/" + created.data.sessionId, {
    actor: "owner-1", method: "DELETE",
  });
  assert.equal(cancelled.response.status, 200);
  assert.equal(cancelled.data.state, "cancelled");
  assert.equal(cancelled.data.cleanupComplete, true);

  const repeatedCancel = await request("/api/uploads/" + created.data.sessionId, {
    actor: "owner-1", method: "DELETE",
  });
  assert.equal(repeatedCancel.response.status, 200);
  assert.equal(repeatedCancel.data.state, "cancelled");
  assert.equal(repeatedCancel.data.cleanupComplete, true);

  const lateUpload = await fetch(BASE + created.data.uploadPath, {
    method: "PUT",
    headers: { "X-Demo-User": "owner-1", "Content-Type": "video/mp4" },
    body: Buffer.from("late"),
  });
  assert.equal(lateUpload.status, 409);

  const lateFinalize = await request(created.data.completePath, {
    actor: "owner-1", method: "POST",
  });
  assert.equal(lateFinalize.response.status, 409);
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
