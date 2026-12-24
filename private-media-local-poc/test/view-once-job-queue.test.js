import test from "node:test";
import assert from "node:assert/strict";
import { PostgresViewOnceJobQueue } from "../src/view-once-job-queue.js";

function mockPool(responses = []) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql: String(sql), params });
      if (String(sql).trim() === "BEGIN" || String(sql).trim() === "COMMIT" ||
          String(sql).trim() === "ROLLBACK" || String(sql).startsWith("SET LOCAL ROLE")) {
        return { rows: [], rowCount: 0 };
      }
      return responses.shift() || { rows: [], rowCount: 0 };
    },
    release() { calls.push({ release: true }); },
  };
  return { calls, pool: { async connect() { return client; } } };
}

test("claims a job with a unique fencing token and bounded lease", async () => {
  const lease = { id: "job-1", upload_session_id: "session-1", attempts: 1, lease_token: "token-1" };
  const { pool, calls } = mockPool([{ rows: [lease], rowCount: 1 }]);
  const queue = new PostgresViewOnceJobQueue({ pool });
  const result = await queue.claimNext({ workerId: "worker-a", now: "2026-12-24T10:00:00Z" });
  assert.equal(result, lease);
  assert.match(calls.find(x => x.sql?.includes("FOR UPDATE SKIP LOCKED")).sql, /FOR UPDATE SKIP LOCKED/);
  assert.equal(calls.find(x => x.sql?.startsWith("SET LOCAL ROLE")).sql, 'SET LOCAL ROLE "private_media_worker"');
  assert.equal(calls.at(-1).release, true);
});

test("heartbeat and completion are fenced by the current unexpired lease", async () => {
  const { pool, calls } = mockPool([
    { rows: [{ id: "job-1", leased_until: "2026-12-24T10:01:30Z" }], rowCount: 1 },
    { rows: [{ id: "job-1", state: "completed" }], rowCount: 1 },
  ]);
  const queue = new PostgresViewOnceJobQueue({ pool });
  assert.ok(await queue.heartbeat({ jobId: "job-1", leaseToken: "lease-1", now: "2026-12-24T10:00:00Z" }));
  assert.ok(await queue.complete({ jobId: "job-1", leaseToken: "lease-1", now: "2026-12-24T10:00:30Z" }));
  const guarded = calls.filter(x => x.sql?.includes("lease_token = $2"));
  assert.equal(guarded.length, 2);
  assert.ok(guarded.every(x => x.sql.includes("leased_until >")));
});

test("failure records only a normalized error code and releases the lease", async () => {
  const row = { id: "job-1", state: "queued", attempts: 1, last_error_code: "transcode_failed" };
  const { pool, calls } = mockPool([{ rows: [row], rowCount: 1 }]);
  const queue = new PostgresViewOnceJobQueue({ pool });
  assert.equal(await queue.fail({
    jobId: "job-1", leaseToken: "lease-1", now: "2026-12-24T10:00:00Z",
    errorCode: "transcode_failed",
  }), row);
  assert.match(calls.find(x => x.sql?.includes("last_error_code")).sql, /power\(2/);
  await assert.rejects(queue.fail({
    jobId: "job-1", leaseToken: "lease-1", now: "2026-12-24T10:00:00Z",
    errorCode: "secret:raw-error-message",
  }), /normalized/);
});

test("rejects unbounded leases and malformed worker identifiers", async () => {
  const { pool } = mockPool();
  const queue = new PostgresViewOnceJobQueue({ pool });
  await assert.rejects(queue.claimNext({ workerId: "bad worker", now: "2026-12-24T10:00:00Z" }), /identity/);
  await assert.rejects(queue.claimNext({ workerId: "worker-a", now: "2026-12-24T10:00:00Z", leaseMs: 1 }), /lease/);
});

test("gateway enqueue is INSERT-only and avoids conflict-target SELECT privileges", async () => {
  const { pool, calls } = mockPool([{ rows: [], rowCount: 1 }]);
  const client = await pool.connect();
  const inserted = await PostgresViewOnceJobQueue.enqueueInTransaction(client, {
    jobId: "11111111-1111-4111-8111-111111111111",
    uploadSessionId: "22222222-2222-4222-8222-222222222222",
    now: "2026-12-24T10:00:00Z",
  });
  assert.equal(inserted.state, "queued");
  const sql = calls.find(call => call.sql?.includes("INSERT INTO private_media.view_once_processing_jobs")).sql;
  assert.match(sql, /ON CONFLICT DO NOTHING/);
  assert.equal(sql.includes("ON CONFLICT ("), false);
  assert.doesNotMatch(sql, /RETURNING/i);

  const duplicateHarness = mockPool([{ rows: [], rowCount: 0 }]);
  const duplicateClient = await duplicateHarness.pool.connect();
  const duplicate = await PostgresViewOnceJobQueue.enqueueInTransaction(duplicateClient, {
    jobId: "33333333-3333-4333-8333-333333333333",
    uploadSessionId: "22222222-2222-4222-8222-222222222222",
    now: "2026-12-24T10:00:01Z",
  });
  assert.equal(duplicate.duplicate, true);
});
