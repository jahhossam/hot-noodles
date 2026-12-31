import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryProcessingWorker } from "../src/creator-library-processing-worker.js";

const now = "2026-12-31T06:00:00.000Z";
const job = {
  id: "33333333-3333-4333-8333-333333333333",
  uploadSessionId: "22222222-2222-4222-8222-222222222222",
  leaseToken: "44444444-4444-4444-8444-444444444444",
};
const input = {
  sessionId: job.uploadSessionId,
  creatorId: "11111111-1111-4111-8111-111111111111",
};
const video = {
  filePath: "/tmp/video.mp4", sizeBytes: 4096, sha256: "a".repeat(64),
};
const poster = {
  filePath: "/tmp/poster.jpg", sizeBytes: 1024, sha256: "b".repeat(64),
};

function dependencies(overrides = {}) {
  const calls = [];
  const repository = {
    async claimNextProcessingJob(args) { calls.push(["claim", args]); return job; },
    async loadProcessingInput(args) { calls.push(["input", args]); return input; },
    async heartbeatProcessingJob(args) { calls.push(["heartbeat", args]); return job; },
    async failProcessingJob(args) { calls.push(["fail", args]); return job; },
    async completeProcessingJob(args) {
      calls.push(["complete", args]);
      return { asset: { id: args.asset.id }, job: { state: "completed" } };
    },
    ...overrides.repository,
  };
  const processor = {
    async process(args) {
      calls.push(["process", args]);
      return {
        title: "Demo video", description: "Processed sample",
        durationSeconds: 42.5, video, poster,
        cleanup() { calls.push(["cleanup"]); },
      };
    },
    ...overrides.processor,
  };
  const outputRegistry = {
    async registerOutput(args) {
      calls.push(["register", args]);
      return { mediaId: args.kind === "video"
        ? "55555555-5555-4555-8555-555555555555"
        : "66666666-6666-4666-8666-666666666666" };
    },
    ...overrides.outputRegistry,
  };
  const worker = createCreatorLibraryProcessingWorker({
    repository, processor, outputRegistry,
    clock: () => new Date(now),
    heartbeatIntervalMs: overrides.heartbeatIntervalMs ?? 30_000,
    createAssetId: () => "77777777-7777-4777-8777-777777777777",
  });
  return { worker, calls };
}

test("processes, registers video and poster, then atomically completes a draft asset", async () => {
  const { worker, calls } = dependencies();
  const result = await worker.runOnce();
  assert.deepEqual(result, {
    claimed: true, completed: true, jobId: job.id,
    assetId: "77777777-7777-4777-8777-777777777777",
  });
  const registrations = calls.filter(call => call[0] === "register");
  assert.deepEqual(registrations.map(call => call[1].kind), ["video", "poster"]);
  assert.ok(registrations.every(call =>
    call[1].creatorId === input.creatorId &&
    call[1].uploadSessionId === input.sessionId &&
    call[1].processingJobId === job.id &&
    call[1].leaseToken === job.leaseToken));
  const completion = calls.find(call => call[0] === "complete")[1];
  assert.equal(completion.asset.videoMediaId, "55555555-5555-4555-8555-555555555555");
  assert.equal(completion.asset.posterMediaId, "66666666-6666-4666-8666-666666666666");
  assert.equal(completion.asset.title, "Demo video");
  assert.equal(completion.asset.durationSeconds, 42.5);
  assert.ok(calls.some(call => call[0] === "cleanup"));
  assert.ok(!calls.some(call => call[0] === "fail"));
});

test("normalizes processor failures and releases the active lease for bounded retry", async () => {
  const { worker, calls } = dependencies({
    processor: { async process() { throw Object.assign(new Error("raw parser detail"), { code: "ffprobe_rejected" }); } },
  });
  const result = await worker.runOnce();
  assert.equal(result.completed, false);
  assert.equal(result.errorCode, "ffprobe_rejected");
  const failed = calls.find(call => call[0] === "fail")[1];
  assert.equal(failed.jobId, job.id);
  assert.equal(failed.leaseToken, job.leaseToken);
  assert.equal(failed.errorCode, "ffprobe_rejected");
  assert.ok(!calls.some(call => call[0] === "complete"));
});

test("rejects an invalid long-form manifest without registering or completing media", async () => {
  const { worker, calls } = dependencies({
    processor: { async process() {
      return { title: "", description: "", durationSeconds: 901, video, cleanup() {} };
    } },
  });
  const result = await worker.runOnce();
  assert.equal(result.errorCode, "processing_manifest_invalid");
  assert.ok(!calls.some(call => call[0] === "register"));
  assert.ok(!calls.some(call => call[0] === "complete"));
  assert.ok(calls.some(call => call[0] === "fail"));
});


test("aborts processing and avoids completion when the database lease is lost", async () => {
  let heartbeatCalls = 0;
  const { worker, calls } = dependencies({
    heartbeatIntervalMs: 1_000,
    repository: {
      async heartbeatProcessingJob() { heartbeatCalls += 1; return null; },
    },
    processor: {
      async process({ signal }) {
        return new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { code: "lease_lost" })), { once: true });
        });
      },
    },
  });
  const running = worker.runOnce();
  await new Promise(resolve => setTimeout(resolve, 1_200));
  const result = await running;
  assert.equal(result.completed, false);
  assert.equal(result.errorCode, "lease_lost");
  assert.equal(heartbeatCalls, 1);
  assert.ok(!calls.some(call => call[0] === "register"));
  assert.ok(!calls.some(call => call[0] === "complete"));
  assert.ok(!calls.some(call => call[0] === "fail"));
});

test("does not create a second processing attempt when no job is available", async () => {
  const { worker } = dependencies({
    repository: { async claimNextProcessingJob() { return null; } },
  });
  assert.deepEqual(await worker.runOnce(), { claimed: false });
});

test("rejects heartbeat intervals that cannot protect the processing lease", () => {
  assert.throws(() => createCreatorLibraryProcessingWorker({
    repository: {}, processor: {}, outputRegistry: {},
    heartbeatIntervalMs: 60_000, leaseMs: 120_000,
  }), /dependencies are required/);
});
