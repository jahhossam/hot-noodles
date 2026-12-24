import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { SupabaseStorageAdapter } from "../src/supabase-storage.js";

const required = ["SUPABASE_URL", "SUPABASE_STORAGE_SECRET_KEY", "SUPABASE_STORAGE_BUCKET"];
for (const name of required) if (!process.env[name]) throw new Error(name + " is required for the isolated Storage transport test.");
const root = new URL("../", import.meta.url).pathname;
const fixture = new URL("../.normalized-media-fixtures/landscape-720p-audio-normalized.mp4", import.meta.url).pathname;
const bytes = await readFile(fixture);
const sha = value => createHash("sha256").update(value).digest("hex");
const base = process.env.SUPABASE_URL.replace(/\/$/, "");
const bucket = process.env.SUPABASE_STORAGE_BUCKET;
const key = "ci-poc/gateway-transport-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT + ".mp4";
const moveSourceKey = "staging/view-once/transport-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT + ".mp4";
const moveDestinationKey = "private/view-once/transport-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT + ".mp4";
const headers = { apikey: process.env.SUPABASE_STORAGE_SECRET_KEY, Authorization: "Bearer " + process.env.SUPABASE_STORAGE_SECRET_KEY };
const objectUrl = base + "/storage/v1/object/" + encodeURIComponent(bucket) + "/" + key.split("/").map(encodeURIComponent).join("/");
const authenticatedUrl = base + "/storage/v1/object/authenticated/" + encodeURIComponent(bucket) + "/" + key.split("/").map(encodeURIComponent).join("/");
const moveSourceUrl = base + "/storage/v1/object/" + encodeURIComponent(bucket) + "/" + moveSourceKey.split("/").map(encodeURIComponent).join("/");
const serverPort = Number(process.env.STORAGE_TRANSPORT_TEST_PORT || 4219);
const gatewayBase = "http://127.0.0.1:" + serverPort;
let server;
let storageAdapter;
let uploaded = false;
let moveUploaded = false;
let movePromoted = false;

try {
  const upload = await fetch(objectUrl, { method: "POST", headers: { ...headers, "Content-Type": "video/mp4", "x-upsert": "false" }, body: bytes, cache: "no-store" });
  assert.equal(upload.ok, true, "Storage upload failed: " + upload.status + " " + (await upload.text()).slice(0, 300));
  uploaded = true;

  storageAdapter = new SupabaseStorageAdapter({
    supabaseUrl: base, secretKey: process.env.SUPABASE_STORAGE_SECRET_KEY, bucket,
  });
  await storageAdapter.uploadFile(moveSourceKey, bytes, "video/mp4");
  moveUploaded = true;
  const promotedMetadata = await storageAdapter.promoteStagingObject(moveSourceKey, moveDestinationKey, bytes.length);
  movePromoted = true;
  assert.equal(promotedMetadata.size, bytes.length);
  const movedSourceHead = await fetch(moveSourceUrl, { method: "HEAD", headers, cache: "no-store" });
  assert.ok([400, 404].includes(movedSourceHead.status), "Storage move left its staging source readable: " + movedSourceHead.status);
  assert.deepEqual(await storageAdapter.readRange(moveDestinationKey, 0, 4095), bytes.subarray(0, 4096));

  const metadata = await fetch(authenticatedUrl, { method: "HEAD", headers, cache: "no-store" });
  assert.equal(metadata.status, 200, "Storage HEAD metadata request failed.");
  assert.equal(Number(metadata.headers.get("content-length")), bytes.length);

  const full = await fetch(authenticatedUrl, { headers, cache: "no-store" });
  assert.equal(full.status, 200);
  const fullBytes = Buffer.from(await full.arrayBuffer());
  assert.equal(sha(fullBytes), sha(bytes), "Direct Storage full GET hash mismatch.");

  for (const start of [0, Math.floor(bytes.length / 3), Math.floor(bytes.length / 2), bytes.length - 8192]) {
    const end = Math.min(start + 4095, bytes.length - 1);
    const ranged = await fetch(authenticatedUrl, { headers: { ...headers, Range: "bytes=" + start + "-" + end }, cache: "no-store" });
    assert.equal(ranged.status, 206, "Storage did not honor byte range " + start + "-" + end);
    assert.equal(ranged.headers.get("content-range"), "bytes " + start + "-" + end + "/" + bytes.length);
    assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), bytes.subarray(start, end + 1));
  }

  server = spawn(process.execPath, ["src/server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(serverPort),
      STORAGE_ADAPTER: "supabase",
      SUPABASE_URL: base,
      SUPABASE_STORAGE_BUCKET: bucket,
      PRIVATE_MEDIA_STORAGE_OBJECT_KEY: key,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stdout.on("data", chunk => { output += chunk.toString(); });
  server.stderr.on("data", chunk => { output += chunk.toString(); });
  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    if (server.exitCode !== null) throw new Error("Gateway exited early: " + output);
    try { if ((await fetch(gatewayBase + "/health")).ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert.equal(ready, true, "Gateway failed to start: " + output);

  const created = await fetch(gatewayBase + "/api/creators/owner-1/library/library-video-a/playback-sessions", {
    method: "POST", headers: { "X-Demo-User": "member-1" },
  });
  assert.equal(created.status, 201);
  const session = await created.json();
  const cookie = created.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "Gateway did not issue playback cookie.");

  const gatewayUrl = gatewayBase + session.playbackPath;
  const delivered = await fetch(gatewayUrl, { headers: { Cookie: cookie }, cache: "no-store" });
  assert.equal(delivered.status, 200);
  const deliveredBytes = Buffer.from(await delivered.arrayBuffer());
  assert.equal(sha(deliveredBytes), sha(bytes), "Gateway full GET hash mismatch.");
  assert.match(delivered.headers.get("cache-control") || "", /private, no-store/i);

  for (const start of [0, Math.floor(bytes.length / 2), bytes.length - 4096]) {
    const end = Math.min(start + 2047, bytes.length - 1);
    const ranged = await fetch(gatewayUrl, { headers: { Cookie: cookie, Range: "bytes=" + start + "-" + end }, cache: "no-store" });
    assert.equal(ranged.status, 206);
    assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  const invalid = await fetch(gatewayUrl, { headers: { Cookie: cookie, Range: "bytes=" + bytes.length + "-" + (bytes.length + 10) } });
  assert.equal(invalid.status, 416);
  console.log(JSON.stringify({
    result: "PASS",
    project: "peopleknow isolated test project",
    bucket,
    objectBytes: bytes.length,
    sha256: sha(bytes),
    directStorage: { head: metadata.status, fullGet: full.status, verifiedRanges: 4 },
    gateway: { fullGet: delivered.status, verifiedRanges: 3, invalidRange: invalid.status },
    promotion: { sourceRemoved: true, destinationSize: promotedMetadata.size, verifiedRangeBytes: 4096 },
  }, null, 2));
} finally {
  if (server) {
    server.kill("SIGTERM");
    await Promise.race([new Promise(resolve => server.once("exit", resolve)), delay(2000)]);
  }
  if (moveUploaded && !movePromoted) await storageAdapter.deleteObject(moveSourceKey).catch(() => {});
  if (movePromoted) await storageAdapter.deleteObject(moveDestinationKey).catch(() => {});
  if (uploaded) {
    const cleanup = await fetch(objectUrl, { method: "DELETE", headers, cache: "no-store" });
    if (!cleanup.ok && cleanup.status !== 404) {
      console.error("WARNING: test object cleanup failed with status " + cleanup.status + "; it remains in the isolated test bucket.");
    }
  }
}
