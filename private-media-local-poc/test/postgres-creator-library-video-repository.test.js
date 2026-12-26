import test from "node:test";
import assert from "node:assert/strict";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";

const creator = "11111111-1111-4111-8111-111111111111";
const upload = "22222222-2222-4222-8222-222222222222";
const jobId = "33333333-3333-4333-8333-333333333333";
const lease = "44444444-4444-4444-8444-444444444444";
const media = "55555555-5555-4555-8555-555555555555";
const assetId = "66666666-6666-4666-8666-666666666666";
const now = "2026-12-26T10:00:00.000Z";
const sha = "a".repeat(64);

function poolFor(responder = () => ({ rows: [], rowCount: 0 })) {
  const calls = [];
  const client = {
    async query(sql, values = []) { calls.push({ sql, values }); return responder(sql, values); },
    release() { calls.push({ sql: "RELEASE", values: [] }); },
  };
  return { calls, async connect() { return client; }, async query(sql, values = []) { return client.query(sql, values); } };
}

const uploadRow = {
  id: upload, creator_id: creator, created_by: creator,
  staging_bucket: "creator-library-staging", staging_object_key: `${creator}/${upload}/source`,
  expected_content_type: "video/mp4", expected_size_bytes: "1024", expected_sha256: sha,
  uploaded_sha256: null, state: "created", expires_at: "2026-12-26T11:00:00.000Z",
  created_at: now, updated_at: now, uploaded_at: null, processed_at: null, failure_code: null,
};
const jobRow = {
  id: jobId, upload_session_id: upload, state: "processing", attempts: 1,
  max_attempts: 5, available_at: now, lease_token: lease,
  leased_until: "2026-12-26T10:02:00.000Z", heartbeat_at: now,
  last_error_code: null, completed_at: null,
};

test("upload sessions are creator-owned, bounded and use server-generated staging keys", async () => {
  const pool = poolFor(sql => sql.includes("INSERT INTO private_media.creator_library_upload_sessions")
    ? { rows: [uploadRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.createUploadSession({
    id: upload, creatorId: creator, createdBy: creator, contentType: "video/mp4",
    sizeBytes: 1024, sha256: sha, expiresAt: "2026-12-26T11:00:00.000Z", now,
  });
  assert.equal(result.stagingObjectKey, `${creator}/${upload}/source`);
  assert.equal(result.expectedSizeBytes, 1024);
  const insert = pool.calls.find(call => call.sql.includes("INSERT INTO private_media.creator_library_upload_sessions"));
  assert.equal(insert.values[3], `${creator}/${upload}/source`);
  assert.ok(pool.calls.some(call => call.sql.includes('SET LOCAL ROLE "private_media_gateway"')));
});

test("upload creation rejects mismatched actor, unsupported MIME and oversized bodies before SQL", async () => {
  const pool = poolFor();
  const repo = new PostgresCreatorLibraryVideoRepository({ pool, maxUploadBytes: 2048 });
  const base = { id: upload, creatorId: creator, createdBy: creator, contentType: "video/mp4", sizeBytes: 1024, expiresAt: "2026-12-26T11:00:00.000Z", now };
  await assert.rejects(repo.createUploadSession({ ...base, createdBy: "77777777-7777-4777-8777-777777777777" }), /invalid/);
  await assert.rejects(repo.createUploadSession({ ...base, contentType: "image/png" }), /invalid/);
  await assert.rejects(repo.createUploadSession({ ...base, sizeBytes: 4096 }), /invalid/);
  assert.equal(pool.calls.length, 0);
});

test("upload completion is accepted only when size and checksum match the expected metadata", async () => {
  const pool = poolFor(sql => sql.includes("UPDATE private_media.creator_library_upload_sessions")
    ? { rows: [{ ...uploadRow, state: "uploaded", uploaded_sha256: sha, uploaded_at: now }], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.markUploadComplete({ uploadId: upload, creatorId: creator, uploadedAt: now, actualSizeBytes: 1024, actualSha256: sha });
  assert.equal(result.state, "uploaded");
  assert.equal(result.uploadedSha256, sha);
  const update = pool.calls.find(call => call.sql.includes("UPDATE private_media.creator_library_upload_sessions"));
  assert.match(update.sql, /uploaded_sha256 = \$5/);
  assert.match(update.sql, /expected_size_bytes = \$4/);
  assert.match(update.sql, /expected_sha256 IS NULL OR expected_sha256 = \$5/);
  assert.equal(update.values[4], sha);
});

test("processing enqueue atomically moves an uploaded session and creates a queued job", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) return { rows: [{ ...uploadRow, state: "processing", uploaded_at: now }], rowCount: 1 };
    if (sql.includes("INSERT INTO private_media.creator_library_processing_jobs")) return { rows: [{ ...jobRow, state: "queued", attempts: 0, lease_token: null, leased_until: null }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.enqueueProcessing({ uploadId: upload, creatorId: creator, jobId, now });
  assert.equal(result.upload.state, "processing");
  assert.equal(result.job.state, "queued");
  const updateIndex = pool.calls.findIndex(call => call.sql.includes("UPDATE private_media.creator_library_upload_sessions"));
  const insertIndex = pool.calls.findIndex(call => call.sql.includes("INSERT INTO private_media.creator_library_processing_jobs"));
  assert.ok(updateIndex >= 0 && insertIndex > updateIndex);
  assert.ok(pool.calls.some(call => call.sql === "COMMIT"));
});

test("worker claims jobs with SKIP LOCKED and a fresh lease token", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("FOR UPDATE SKIP LOCKED")) return { rows: [{ ...jobRow, state: "queued", lease_token: null, leased_until: null }], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_processing_jobs")) return { rows: [jobRow], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.claimNextProcessingJob({ now, leaseMs: 120000 });
  assert.equal(result.leaseToken, lease);
  assert.ok(pool.calls.some(call => call.sql.includes("FOR UPDATE SKIP LOCKED")));
  assert.ok(pool.calls.some(call => call.sql.includes('SET LOCAL ROLE "private_media_creator_library_worker"')));
});

test("processing input is available only to the exact active job lease and uses the verified digest", async () => {
  const inputRow = {
    id: upload, creator_id: creator, staging_bucket: "creator-library-staging",
    staging_object_key: `${creator}/${upload}/source`, expected_content_type: "video/mp4",
    expected_size_bytes: "1024", uploaded_sha256: sha, state: "processing",
    expires_at: "2026-12-26T11:00:00.000Z",
  };
  const pool = poolFor(sql => sql.includes("JOIN private_media.creator_library_processing_jobs")
    ? { rows: [inputRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.loadProcessingInput({ uploadSessionId: upload, jobId, leaseToken: lease, now });
  assert.equal(result.sessionId, upload);
  assert.equal(result.creatorId, creator);
  assert.equal(result.expectedSha256, sha);
  assert.equal(result.expectedSizeBytes, 1024);
  const query = pool.calls.find(call => call.sql.includes("JOIN private_media.creator_library_processing_jobs"));
  assert.deepEqual(query.values, [upload, jobId, lease, now]);
  assert.ok(query.sql.includes("job.lease_token = $3"));
  assert.ok(query.sql.includes("job.leased_until > $4"));
  assert.ok(pool.calls.some(call => call.sql.includes('SET LOCAL ROLE "private_media_creator_library_worker"')));
});

test("processing input returns null for a missing or stale lease and for a missing verified digest", async () => {
  const pool = poolFor(sql => sql.includes("JOIN private_media.creator_library_processing_jobs")
    ? { rows: [{ id: upload, creator_id: creator, staging_bucket: "creator-library-staging",
        staging_object_key: `${creator}/${upload}/source`, expected_content_type: "video/mp4",
        expected_size_bytes: "1024", uploaded_sha256: null, state: "processing",
        expires_at: "2026-12-26T11:00:00.000Z" }], rowCount: 1 }
    : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  assert.equal(await repo.loadProcessingInput({ uploadSessionId: upload, jobId, leaseToken: lease, now }), null);
});

test("worker heartbeat and failure operations are fenced by the current lease", async () => {
  const pool = poolFor(sql => sql.includes("UPDATE private_media.creator_library_processing_jobs")
    ? { rows: [jobRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  assert.equal((await repo.heartbeatProcessingJob({ jobId, leaseToken: lease, now })).leaseToken, lease);
  assert.equal((await repo.failProcessingJob({ jobId, leaseToken: lease, errorCode: "transcode_failed", now })).state, "processing");
  const updates = pool.calls.filter(call => call.sql.includes("UPDATE private_media.creator_library_processing_jobs"));
  assert.equal(updates.length, 2);
  assert.ok(updates.every(call => call.sql.includes("lease_token = $2") && call.sql.includes("leased_until >")));
});

test("completion atomically registers a draft asset, completes session and fences job lease", async () => {
  const assetRow = { id: assetId, creator_id: creator, upload_session_id: upload, video_media_id: media, title: "Demo", lifecycle: "draft", moderation_status: "pending" };
  const pool = poolFor(sql => {
    if (sql.includes("SELECT job.id, job.upload_session_id")) return { rows: [{ id: jobId, upload_session_id: upload, creator_id: creator }], rowCount: 1 };
    if (sql.includes("INSERT INTO private_media.creator_library_assets")) return { rows: [assetRow], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) return { rows: [{ id: upload }], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_processing_jobs")) return { rows: [{ ...jobRow, state: "completed", lease_token: null, leased_until: null, completed_at: now }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.completeProcessingJob({
    jobId, leaseToken: lease, now,
    asset: { id: assetId, videoMediaId: media, title: " Demo ", description: "Test", durationSeconds: 12.5 },
  });
  assert.equal(result.asset.lifecycle, "draft");
  assert.equal(result.job.state, "completed");
  assert.ok(pool.calls.some(call => call.sql.includes("FOR UPDATE OF job, session")));
  assert.ok(pool.calls.some(call => call.sql === "COMMIT"));
});

test("stale worker cannot complete after its lease has expired or changed", async () => {
  const pool = poolFor(sql => sql.includes("SELECT job.id, job.upload_session_id") ? { rows: [], rowCount: 0 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.completeProcessingJob({
    jobId, leaseToken: lease, now,
    asset: { id: assetId, videoMediaId: media, title: "Demo", description: "", durationSeconds: 1 },
  });
  assert.equal(result, null);
  assert.ok(!pool.calls.some(call => call.sql.includes("INSERT INTO private_media.creator_library_assets")));
});

test("upload lookup is scoped to both upload and creator", async () => {
  const pool = poolFor(sql => sql.includes("FROM private_media.creator_library_upload_sessions")
    ? { rows: [uploadRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.getUploadSession({ uploadId: upload, creatorId: creator, now });
  assert.equal(result.creatorId, creator);
  const query = pool.calls.find(call => call.sql.includes("FROM private_media.creator_library_upload_sessions"));
  assert.deepEqual(query.values, [upload, creator, now]);
});

test("exhausted processing retries reject the upload session", async () => {
  const pool = poolFor(sql => {
    if (sql.includes("UPDATE private_media.creator_library_processing_jobs")) return {
      rows: [{ ...jobRow, state: "dead", lease_token: null, leased_until: null }], rowCount: 1,
    };
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) return { rows: [{ id: upload }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.failProcessingJob({ jobId, leaseToken: lease, errorCode: "transcode_failed", now });
  assert.equal(result.state, "dead");
  const reject = pool.calls.find(call => call.sql.includes("SET state = 'rejected'"));
  assert.ok(reject);
  assert.deepEqual(reject.values, [jobId, "transcode_failed", now]);
});

test("expired final worker lease is dead-lettered and rejects its upload", async () => {
  const exhausted = { ...jobRow, state: "processing", attempts: 5, max_attempts: 5, leased_until: "2026-12-26T09:59:00.000Z" };
  const pool = poolFor(sql => {
    if (sql.includes("FOR UPDATE SKIP LOCKED")) return { rows: [exhausted], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_processing_jobs")) return { rows: [{ ...exhausted, state: "dead", lease_token: null, leased_until: null, last_error_code: "lease_exhausted" }], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_upload_sessions")) return { rows: [{ id: upload }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });
  const result = await repo.claimNextProcessingJob({ now });
  assert.equal(result.state, "dead");
  assert.ok(pool.calls.some(call => call.sql.includes("SET state = 'rejected'")));
  assert.ok(!pool.calls.some(call => call.sql.includes("SET state = 'processing', attempts = attempts + 1")));
});
