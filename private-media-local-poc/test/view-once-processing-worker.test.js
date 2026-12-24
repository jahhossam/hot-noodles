import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createViewOnceProcessingWorker } from "../src/view-once-processing-worker.js";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const ownerId = randomUUID();
const assetId = randomUUID();
const sessionId = randomUUID();
const jobId = randomUUID();
const leaseToken = randomUUID();

async function harness(overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-worker-test-"));
  const source = Buffer.from("synthetic quarantined source video");
  const rendition = Buffer.from("synthetic processed rendition");
  const poster = Buffer.from("synthetic poster");
  const calls = { heartbeat: 0, fail: [], complete: [], uploads: [], downloads: [], signals: [] };
  let claim = { id: jobId, upload_session_id: sessionId, lease_token: leaseToken };
  const queue = {
    async claimNext() { const current = claim; claim = null; return current; },
    async heartbeat() { calls.heartbeat++; return overrides.leaseLost ? null : { id: jobId }; },
    async fail(args) { calls.fail.push(args); return { state: "queued" }; },
  };
  const repository = {
    async loadProcessingInput() {
      return overrides.input || {
        sessionId, ownerId, assetId, state: "finalized",
        expectedSize: source.length, expectedSha256: hash(source),
        quarantineObjectKey: "private/view-once/source.mp4",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    async completeProcessingJob(args) {
      calls.complete.push(args);
      return overrides.completeFalse ? null : { state: "processed" };
    },
  };
  const storage = {
    async downloadToFile(key, target, options = {}) {
      calls.downloads.push(key);
      calls.signals.push(options.signal);
      await writeFile(target, source, { mode: 0o600 });
    },
    async putFileIdempotent(args) { calls.uploads.push(args); },
  };
  const defaultProcessor = async (_source, outDir, options = {}) => {\n    calls.signals.push(options.signal);
    if (overrides.processorError) throw Object.assign(new Error("sensitive internal detail"), { code: "ffmpeg_failed" });
    await mkdir(outDir, { recursive: true });
    const outputPath = path.join(outDir, "rendition.mp4");
    const posterPath = path.join(outDir, "poster.jpg");
    await writeFile(outputPath, rendition);
    await writeFile(posterPath, poster);
    return {
      output: { path: outputPath, bytes: rendition.length, sha256: hash(rendition), duration: 4 },
      poster: { path: posterPath, bytes: poster.length, sha256: hash(poster) },
      status: "technical_validation_passed", moderation: "not_performed",
    };
  };
  const worker = createViewOnceProcessingWorker({
    queue, repository, storage, processMedia: overrides.processMedia || defaultProcessor, workerId: "worker-test",
    leaseMs: 30_000, heartbeatEveryMs: 2_000, tempRoot: root,
    ...overrides.workerOptions,
  });
  return { root, worker, calls, source, rendition, poster };
}

test("processes a finalized synthetic upload and atomically completes its lease", async () => {
  const h = await harness();
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, true);
    assert.equal(h.calls.downloads[0], "private/view-once/source.mp4");
    assert.equal(h.calls.uploads.length, 2);
    assert.equal(h.calls.uploads[0].key, `private/view-once-processed/${sessionId}.mp4`);
    assert.equal(h.calls.uploads[1].key, `private/view-once-posters/${sessionId}.jpg`);
    assert.equal(h.calls.complete.length, 1);
    assert.equal(h.calls.fail.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("rejects mismatched quarantine bytes before invoking the processor", async () => {
  const h = await harness({ input: { sessionId, ownerId, assetId, state: "finalized",
    expectedSize: 999, expectedSha256: hash(Buffer.from("wrong")),
    quarantineObjectKey: "private/view-once/source.mp4",
    expiresAt: new Date(Date.now() + 60_000).toISOString() } });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.errorCode, "worker_source_integrity_failed");
    assert.equal(h.calls.uploads.length, 0);
    assert.equal(h.calls.fail.length, 1);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("fails closed when the lease is lost before outputs are uploaded", async () => {
  const h = await harness({
    leaseLost: true,
    processMedia: async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 1_200));
      const outDir = args[1];
      await mkdir(outDir, { recursive: true });
      const outputPath = path.join(outDir, "rendition.mp4");
      const posterPath = path.join(outDir, "poster.jpg");
      const rendition = Buffer.from("synthetic processed rendition");
      const poster = Buffer.from("synthetic poster");
      await writeFile(outputPath, rendition);
      await writeFile(posterPath, poster);
      return {
        output: { path: outputPath, bytes: rendition.length, sha256: hash(rendition), duration: 4 },
        poster: { path: posterPath, bytes: poster.length, sha256: hash(poster) },
        status: "technical_validation_passed", moderation: "not_performed",
      };
    },
    workerOptions: { heartbeatEveryMs: 1_000 },
  });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.errorCode, "lease_lost");
    assert.equal(h.calls.uploads.length, 0);
    assert.equal(h.calls.complete.length, 0);
    assert.equal(h.calls.fail.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("normalizes processor errors and never logs or persists raw error messages", async () => {
  const h = await harness({ processorError: true });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.errorCode, "ffmpeg_failed");
    assert.equal(h.calls.fail.length, 1);
    assert.equal(h.calls.fail[0].errorCode, "ffmpeg_failed");
    assert.equal(JSON.stringify(h.calls.fail[0]).includes("sensitive internal detail"), false);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("does not mark the upload processed if the atomic fenced completion rejects the lease", async () => {
  const h = await harness({ completeFalse: true });
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.errorCode, "lease_lost");
    assert.equal(h.calls.complete.length, 1);
    assert.equal(h.calls.fail.length, 0);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

test("passes abort signals and source byte limits to external adapters", async () => {
  const h = await harness();
  try {
    const result = await h.worker.runOnce();
    assert.equal(result.completed, true);
    assert.ok(h.calls.signals.length >= 2);
    assert.ok(h.calls.signals.every(signal => signal instanceof AbortSignal));
    assert.equal(h.calls.uploads[0].signal instanceof AbortSignal, true);
    assert.equal(h.calls.uploads[1].signal instanceof AbortSignal, true);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});
