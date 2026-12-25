import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createViewOnceValidationWorker } from "../src/view-once-validation-worker.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const sessionId = randomUUID();
const ownerId = randomUUID();
const jobId = randomUUID();
const leaseToken = randomUUID();
const video = Buffer.from("synthetic processed video bytes");
const poster = Buffer.from("synthetic poster bytes");

async function harness(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-validation-test-"));
  const calls = { downloads: [], completed: [], failed: [] };
  let claim = { id: jobId, upload_session_id: sessionId, lease_token: leaseToken };
  const queue = {
    async claimNext() { const value = claim; claim = null; return value; },
    async heartbeat() { return options.leaseLost ? null : { id: jobId }; },
    async fail(args) { calls.failed.push(args); return { state: "queued" }; },
  };
  const repository = {
    async loadValidationInput() {
      return options.input || {
        sessionId, ownerId, state: "processed",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        rightsAttestedAt: new Date().toISOString(), rightsAttestedBy: ownerId,
        renditionKey: `private/view-once-processed/${sessionId}.mp4`,
        posterKey: `private/view-once-posters/${sessionId}.jpg`,
        renditionSize: video.length, renditionSha256: hash(video),
        posterSize: poster.length, posterSha256: hash(poster), durationMs: 5000,
      };
    },
    async completeValidationJob(args) { calls.completed.push(args); return options.completeFalse ? false : true; },
  };
  const storage = {
    async downloadToFile(key, target, opts = {}) {
      calls.downloads.push(key);
      const bytes = key.endsWith(".mp4") ? video : poster;
      await writeFile(target, bytes, { mode: opts.mode });
      return options.badStorageHash && key.endsWith(".mp4")
        ? { size: bytes.length, sha256: "0".repeat(64) }
        : { size: bytes.length, sha256: hash(bytes) };
    },
  };
  const validateMedia = async () => {
    if (options.leaseLost) await new Promise(resolve => setTimeout(resolve, 1200));
    if (options.validatorError) throw Object.assign(new Error("internal detail"), { code: "validator_video_profile_invalid" });
    return {
      profile: "hn-view-once-v1", durationMs: 5000, width: 720, height: 1280,
      frameRate: 30, videoCodec: "h264", pixelFormat: "yuv420p",
      audioCodec: "aac", posterCodec: "mjpeg", posterWidth: 405,
      posterHeight: 720, fullDecodePassed: true, moderationPerformed: false,
    };
  };
  const worker = createViewOnceValidationWorker({
    queue, repository, storage, validateMedia, workerId: "validator-test",
    leaseMs: 90_000, heartbeatEveryMs: options.leaseLost ? 1_000 : 25_000, tempRoot: root,
  });
  return { worker, calls, root };
}

test("independent validator verifies rendition and poster before marking validated", async () => {
  const h = await harness();
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, true);
    assert.equal(h.calls.downloads.length, 2);
    assert.equal(h.calls.completed.length, 1);
    assert.equal(h.calls.completed[0].profile, "hn-view-once-v1");
    assert.match(h.calls.completed[0].manifestSha256, /^[a-f0-9]{64}$/);
    assert.equal(h.calls.failed.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("validator fails closed when Storage bytes do not match processed metadata", async () => {
  const h = await harness({ badStorageHash: true });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, false);
    assert.equal(result.errorCode, "validation_storage_integrity_failed");
    assert.equal(h.calls.completed.length, 0);
    assert.equal(h.calls.failed.length, 1);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("validator rejects media that fails the independent profile/decode pass", async () => {
  const h = await harness({ validatorError: true });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, false);
    assert.equal(result.errorCode, "validator_video_profile_invalid");
    assert.equal(h.calls.completed.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("validator never marks a session validated after lease loss", async () => {
  const h = await harness({ leaseLost: true });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, false);
    assert.equal(result.errorCode, "validation_lease_lost");
    assert.equal(h.calls.completed.length, 0);
    assert.equal(h.calls.failed.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("validator rejects missing owner attestation before downloading media", async () => {
  const h = await harness({ input: {
    sessionId, ownerId, state: "processed", expiresAt: new Date(Date.now() + 60_000).toISOString(),
    rightsAttestedAt: null, rightsAttestedBy: null,
  } });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, false);
    assert.equal(result.errorCode, "validation_input_ineligible");
    assert.equal(h.calls.downloads.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});
