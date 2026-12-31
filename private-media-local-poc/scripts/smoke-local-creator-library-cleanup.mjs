import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";
import { createCreatorLibraryCleanupStorageTokenIssuer } from "../src/creator-library-storage-token-issuer.js";
import { createCreatorLibraryStorageCleanup } from "../src/creator-library-storage-cleanup.js";

const { Pool } = pg;
const base = (process.env.LOCAL_SUPABASE_URL ?? process.env.SUPABASE_URL)?.replace(/\/$/, "");
const apiKey = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
const jwtSecret = process.env.LOCAL_SUPABASE_JWT_SECRET ?? process.env.SUPABASE_JWT_SECRET;
const databaseUrl = process.env.LOCAL_SUPABASE_DB_URL ?? process.env.SUPABASE_DB_URL;
for (const [name, value] of Object.entries({
  LOCAL_SUPABASE_URL: base,
  LOCAL_SUPABASE_PUBLISHABLE_KEY: apiKey,
  LOCAL_SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  LOCAL_SUPABASE_JWT_SECRET: jwtSecret,
  LOCAL_SUPABASE_DB_URL: databaseUrl,
})) if (!value) throw new Error(name + " is required.");

const pool = new Pool({ connectionString: databaseUrl, max: 3 });
const bucket = "creator-library-staging";
const password = "Local-Creator-Cleanup-Test-Only-!4829";
const email = "creator-cleanup-" + randomUUID() + "@example.test";
const uploadId = randomUUID();
const workerSubject = randomUUID();
const bytes = Buffer.alloc(4096, 0x6b);
const objectKey = creatorId => creatorId + "/" + uploadId + "/source";
const encode = value => Buffer.from(value).toString("base64");
const authHeaders = token => ({
  apikey: apiKey,
  Authorization: "Bearer " + token,
  "Tus-Resumable": "1.0.0",
});
const storageUrl = (creatorId) => base + "/storage/v1/object/" + bucket + "/" +
  objectKey(creatorId).split("/").map(encodeURIComponent).join("/");

let user;
let uploadUrl;
let objectCreated = false;
let objectDeleted = false;
let sessionCreated = false;

async function adminRead(url) {
  return fetch(url, {
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
    cache: "no-store",
  });
}

async function createUser() {
  const response = await fetch(base + "/auth/v1/signup", {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const payload = await response.json().catch(() => ({}));
  assert.equal(response.ok, true, "Local Auth signup failed: " + response.status);
  assert.ok(payload.access_token && payload.user?.id, "Local Auth signup returned no session.");
  return { id: payload.user.id, token: payload.access_token };
}

try {
  user = await createUser();
  const key = objectKey(user.id);
  await pool.query(
    `INSERT INTO private_media.creator_library_upload_sessions
       (id, creator_id, created_by, staging_bucket, staging_object_key,
        expected_content_type, expected_size_bytes, state, expires_at)
     VALUES ($1, $2, $2, $3, $4, 'video/mp4', $5, 'created', now() + interval '15 minutes')`,
    [uploadId, user.id, bucket, key, bytes.length],
  );
  sessionCreated = true;

  const metadata = [
    "bucketName " + encode(bucket),
    "objectName " + encode(key),
    "contentType " + encode("video/mp4"),
    "cacheControl " + encode("3600"),
  ].join(",");
  const created = await fetch(base + "/storage/v1/upload/resumable", {
    method: "POST",
    headers: {
      ...authHeaders(user.token),
      "Upload-Length": String(bytes.length),
      "Upload-Metadata": metadata,
      "x-upsert": "false",
    },
  });
  assert.equal(created.status, 201,
    "Creator TUS create failed: " + created.status + " " + (await created.text()).slice(0, 300));
  const location = created.headers.get("location");
  assert.ok(location, "TUS response omitted Location.");
  uploadUrl = new URL(location, base).toString();

  const uploaded = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...authHeaders(user.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "0",
    },
    body: bytes,
  });
  assert.equal(uploaded.status, 204, "Creator TUS upload failed: " + uploaded.status);
  objectCreated = true;

  const repository = new PostgresCreatorLibraryVideoRepository({ pool });
  const cancelled = await repository.cancelUploadSession({
    uploadId, creatorId: user.id,
  });
  assert.equal(cancelled?.uploadState, "cancelled");
  assert.equal(cancelled?.cleanupJob?.state, "queued");
  assert.equal(cancelled.cleanupJob.stagingObjectKey, key);

  const job = await repository.claimNextCleanupJob({});
  assert.ok(job, "Cleanup worker did not claim the queued job.");
  assert.equal(job.id, cancelled.cleanupJob.id);
  assert.equal(job.state, "processing");
  assert.ok(job.leaseToken);

  const url = storageUrl(user.id);
  const issueToken = createCreatorLibraryCleanupStorageTokenIssuer({
    legacyJwtSecret: jwtSecret,
    subject: workerSubject,
  });

  // A correctly signed token with the wrong lease must not delete the object.
  const wrongLeaseToken = await issueToken({
    operation: "delete", requestedBucketId: bucket,
    creatorId: user.id, uploadSessionId: uploadId, cleanupJobId: job.id,
    leaseToken: randomUUID(), objectKey: key,
  });
  const wrongLeaseDelete = await fetch(url, {
    method: "DELETE",
    headers: { apikey: apiKey, Authorization: "Bearer " + wrongLeaseToken },
  });
  assert.ok([400, 401, 403, 404].includes(wrongLeaseDelete.status),
    "Storage accepted a cleanup token with the wrong lease: " + wrongLeaseDelete.status);
  let observed = await adminRead(url);
  assert.equal(observed.status, 200, "Wrong lease deleted or hid the staging object.");
  await observed.arrayBuffer();

  // An otherwise valid token must fail after its database lease expires.
  await pool.query(
    `UPDATE private_media.creator_library_upload_cleanup_jobs
     SET leased_until = now() - interval '1 minute'
     WHERE id = $1 AND lease_token = $2 AND state = 'processing'`,
    [job.id, job.leaseToken],
  );
  const storage = createCreatorLibraryStorageCleanup({
    projectUrl: base,
    bucketId: bucket,
    publishableKey: apiKey,
    tokenIssuerOptions: { legacyJwtSecret: jwtSecret, subject: workerSubject },
  });
  let expiredLeaseError = null;
  try {
    await storage.deleteStagingObject({ cleanupJob: job });
  } catch (error) {
    expiredLeaseError = error;
  }
  assert.ok(expiredLeaseError,
    "Storage accepted or treated a denied expired-lease DELETE as an absent object.");
  observed = await adminRead(url);
  assert.equal(observed.status, 200, "Expired lease removed the staging object.");
  await observed.arrayBuffer();

  // Restore a fresh lease, then prove the same adapter can delete the exact object.
  await pool.query(
    `UPDATE private_media.creator_library_upload_cleanup_jobs
     SET leased_until = now() + interval '2 minutes'
     WHERE id = $1 AND lease_token = $2 AND state = 'processing'`,
    [job.id, job.leaseToken],
  );
  const deleted = await storage.deleteStagingObject({ cleanupJob: job });
  assert.equal(deleted.deleted, true, "A valid cleanup lease could not delete its exact object.");
  objectDeleted = true;

  observed = await adminRead(url);
  assert.ok([400, 404].includes(observed.status),
    "The staging object remained available after valid cleanup: " + observed.status);
  await observed.arrayBuffer().catch(() => {});

  const completed = await repository.completeCleanupJob({
    jobId: job.id, leaseToken: job.leaseToken,
  });
  assert.equal(completed?.state, "completed");

  console.log("Live Creator Library cleanup passed: wrong lease denied, expired lease denied, exact live lease deleted the staging object, and the durable job completed.");
} finally {
  if (uploadUrl && user?.token) {
    await fetch(uploadUrl, { method: "DELETE", headers: authHeaders(user.token) }).catch(() => {});
  }
  if (objectCreated && !objectDeleted && user) {
    const removed = await fetch(storageUrl(user.id), {
      method: "DELETE",
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
    }).catch(() => null);
    if (removed && ![200, 204, 404].includes(removed.status)) {
      console.error("Local smoke cleanup could not remove its synthetic Storage object:", removed.status);
    }
  }
  if (sessionCreated) {
    await pool.query("DELETE FROM private_media.creator_library_upload_sessions WHERE id = $1", [uploadId]).catch(() => {});
  }
  if (user) await pool.query("DELETE FROM auth.users WHERE id = $1", [user.id]).catch(() => {});
  await pool.end();
}
