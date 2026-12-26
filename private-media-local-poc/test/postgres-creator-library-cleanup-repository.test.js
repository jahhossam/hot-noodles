import test from "node:test";
import assert from "node:assert/strict";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";

const creator = "11111111-1111-4111-8111-111111111111";
const upload = "22222222-2222-4222-8222-222222222222";
const jobId = "33333333-3333-4333-8333-333333333333";
const lease = "44444444-4444-4444-8444-444444444444";
const now = "2026-12-26T10:00:00.000Z";
const cleanupRow = {
  id: jobId, upload_session_id: upload, creator_id: creator,
  staging_bucket: "creator-library-staging",
  staging_object_key: creator + "/" + upload + "/source",
  state: "processing", attempts: 1, max_attempts: 8,
  available_at: now, lease_token: lease,
  leased_until: "2026-12-26T10:01:00.000Z", heartbeat_at: now,
  last_error_code: null, completed_at: null,
};

function poolFor(responder = () => ({ rows: [], rowCount: 0 })) {
  const calls = [];
  const client = {
    async query(sql, values = []) { calls.push({ sql, values }); return responder(sql, values); },
    release() { calls.push({ sql: "RELEASE", values: [] }); },
  };
  return { calls, async connect() { return client; }, async query(sql, values = []) { return client.query(sql, values); } };
}

test("creator cancellation atomically changes state and inserts one cleanup job", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) {
      return { rows: [{ id: upload, creator_id: creator, staging_bucket: "creator-library-staging",
        staging_object_key: creator + "/" + upload + "/source", state: "cancelled" }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO private_media.creator_library_upload_cleanup_jobs")) return { rows: [], rowCount: 1 };
    if (sql.includes("SELECT id, upload_session_id")) return { rows: [{ ...cleanupRow, state: "queued", lease_token: null, leased_until: null }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.cancelUploadSession({ uploadId: upload, creatorId: creator, now });
  assert.equal(result.uploadState, "cancelled");
  assert.equal(result.cleanupJob.id, jobId);
  const updateIndex = pool.calls.findIndex(call => call.sql.includes("UPDATE private_media.creator_library_upload_sessions"));
  const insertIndex = pool.calls.findIndex(call => call.sql.includes("INSERT INTO private_media.creator_library_upload_cleanup_jobs"));
  assert.ok(updateIndex >= 0 && insertIndex > updateIndex);
  assert.ok(pool.calls.some(call => call.sql === "COMMIT"));
  assert.ok(pool.calls.some(call => call.values.includes(upload) && call.sql.includes("creator_id = $2")));
});

test("a session already past expiry is atomically expired and queued by a cancellation request", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) {
      if (sql.includes("expires_at > $3")) return { rows: [], rowCount: 0 };
      return { rows: [{ id: upload, creator_id: creator, staging_bucket: "creator-library-staging",
        staging_object_key: creator + "/" + upload + "/source", state: "expired" }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO private_media.creator_library_upload_cleanup_jobs")) return { rows: [], rowCount: 1 };
    if (sql.includes("SELECT id, upload_session_id")) return { rows: [{ ...cleanupRow, state: "queued", lease_token: null, leased_until: null }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.cancelUploadSession({ uploadId: upload, creatorId: creator, now });
  assert.equal(result.uploadState, "expired");
  assert.equal(result.cleanupJob.state, "queued");
  const expire = pool.calls.find(call => call.sql.includes("SET state = 'expired'"));
  assert.ok(expire);
  assert.match(expire.sql, /expires_at <= \$3/);
});

test("processed uploads are not cancellable and do not create cleanup work", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT id, creator_id, staging_bucket")) {
      return { rows: [{ id: upload, creator_id: creator, staging_bucket: "creator-library-staging",
        staging_object_key: creator + "/" + upload + "/source", state: "processed" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.cancelUploadSession({ uploadId: upload, creatorId: creator, now });
  assert.equal(result.uploadState, "processed");
  assert.equal(result.cleanupJob, null);
  assert.equal(pool.calls.some(call => call.sql.includes("INSERT INTO private_media.creator_library_upload_cleanup_jobs")), false);
});

test("expiry sweeper locks a bounded batch and enqueues cleanup in the same statement", async () => {
  const pool = poolFor(sql => sql.includes("WITH candidates AS")
    ? { rows: [{ id: jobId }], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.expireUploadSessions({ now, batchSize: 25 });
  assert.equal(result.queued, 1);
  const query = pool.calls.find(call => call.sql.includes("WITH candidates AS"));
  assert.match(query.sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(query.sql, /state = 'expired'/);
  assert.match(query.sql, /INSERT INTO private_media.creator_library_upload_cleanup_jobs/);
  assert.deepEqual(query.values, [now, 25]);
});

test("cleanup worker claims jobs with SKIP LOCKED and a fresh lease", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("LIMIT 1 FOR UPDATE SKIP LOCKED")) return { rows: [{ ...cleanupRow, state: "queued", lease_token: null, leased_until: null }], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_upload_cleanup_jobs")) return { rows: [cleanupRow], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.claimNextCleanupJob({ now });
  assert.equal(result.leaseToken, lease);
  assert.ok(pool.calls.some(call => call.sql.includes('SET LOCAL ROLE "private_media_creator_library_cleanup_worker"')));
  assert.ok(pool.calls.some(call => call.sql.includes("FOR UPDATE SKIP LOCKED")));
});

test("cleanup completion is fenced by job, lease and lease expiry", async () => {
  const pool = poolFor(sql => sql.includes("UPDATE private_media.creator_library_upload_cleanup_jobs")
    ? { rows: [{ ...cleanupRow, state: "completed", lease_token: null, leased_until: null, completed_at: now }], rowCount: 1 }
    : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.completeCleanupJob({ jobId, leaseToken: lease, now });
  assert.equal(result.state, "completed");
  const update = pool.calls.find(call => call.sql.includes("UPDATE private_media.creator_library_upload_cleanup_jobs"));
  assert.match(update.sql, /lease_token = \$2/);
  assert.match(update.sql, /leased_until > \$3/);
});

test("stale cleanup worker cannot complete a reclaimed job", async () => {
  const pool = poolFor(() => ({ rows: [], rowCount: 0 }));
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  assert.equal(await repo.completeCleanupJob({ jobId, leaseToken: lease, now }), null);
});

test("cleanup failures retry with a bounded delay and clear the old lease", async () => {
  const pool = poolFor(sql => sql.includes("UPDATE private_media.creator_library_upload_cleanup_jobs")
    ? { rows: [{ ...cleanupRow, state: "queued", lease_token: null, leased_until: null, last_error_code: "storage_unavailable" }], rowCount: 1 }
    : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.failCleanupJob({ jobId, leaseToken: lease, errorCode: "storage_unavailable", now, retryDelayMs: 10_000 });
  assert.equal(result.state, "queued");
  const update = pool.calls.find(call => call.sql.includes("UPDATE private_media.creator_library_upload_cleanup_jobs"));
  assert.match(update.sql, /CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END/);
  assert.match(update.sql, /leased_until > \$5/);
});

test("cleanup job input validation rejects unbounded retry or lease settings", async () => {
  const repo = new PostgresCreatorLibraryVideoRepository({ pool: poolFor() });
  await assert.rejects(repo.expireUploadSessions({ now, batchSize: 501 }), /batch size/);
  await assert.rejects(repo.claimNextCleanupJob({ now, leaseMs: 1 }), /lease duration/);
  await assert.rejects(repo.failCleanupJob({ jobId, leaseToken: lease, errorCode: "bad code", now }), /failure details/);
});
