import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";
import { createCreatorLibraryProcessingStorageTokenIssuer } from "../src/creator-library-storage-token-issuer.js";

const { Pool } = pg;
const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
const apiKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const jwtSecret = process.env.SUPABASE_JWT_SECRET;
const databaseUrl = process.env.SUPABASE_DB_URL;
for (const [name, value] of Object.entries({
  SUPABASE_URL: base,
  SUPABASE_PUBLISHABLE_KEY: apiKey,
  SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  SUPABASE_JWT_SECRET: jwtSecret,
  SUPABASE_DB_URL: databaseUrl,
})) if (!value) throw new Error(name + " is required.");

const pool = new Pool({ connectionString: databaseUrl, max: 3 });
const stagingBucket = "creator-library-staging";
const finalBucket = "creator-library-private";
const password = "Local-Creator-Processing-Test-Only-!4829";
const email = "creator-processing-" + randomUUID() + "@example.test";
const uploadId = randomUUID();
const workerSubject = randomUUID();
const sourceBytes = Buffer.alloc(8192, 0x61);
const finalBytes = Buffer.alloc(4096, 0x62);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const encode = value => Buffer.from(value).toString("base64");
const sourceKey = creatorId => creatorId + "/" + uploadId + "/source";
const videoKey = creatorId => creatorId + "/" + uploadId + "/video.mp4";
const objectUrl = (bucket, key, authenticated = false) => base + "/storage/v1/object/" +
  (authenticated ? "authenticated/" : "") + bucket + "/" +
  key.split("/").map(encodeURIComponent).join("/");
const authHeaders = token => ({
  apikey: apiKey,
  Authorization: "Bearer " + token,
  "Tus-Resumable": "1.0.0",
});
const serviceHeaders = {
  apikey: serviceKey,
  Authorization: "Bearer " + serviceKey,
};

let user;
let uploadUrl;
let stagingCreated = false;
let finalCreated = false;
let sessionCreated = false;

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

async function adminRead(url) {
  return fetch(url, { headers: serviceHeaders, cache: "no-store" });
}

function denied(status) {
  return [400, 401, 403, 404].includes(status);
}

try {
  user = await createUser();
  const key = sourceKey(user.id);
  const finalVideoKey = videoKey(user.id);
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO private_media.creator_library_upload_sessions
       (id, creator_id, created_by, staging_bucket, staging_object_key,
        expected_content_type, expected_size_bytes, state, expires_at)
     VALUES ($1, $2, $2, $3, $4, 'video/mp4', $5, 'created', $6)`,
    [uploadId, user.id, stagingBucket, key, sourceBytes.length, expiresAt],
  );
  sessionCreated = true;

  const metadata = [
    "bucketName " + encode(stagingBucket),
    "objectName " + encode(key),
    "contentType " + encode("video/mp4"),
    "cacheControl " + encode("3600"),
  ].join(",");
  const created = await fetch(base + "/storage/v1/upload/resumable", {
    method: "POST",
    headers: {
      ...authHeaders(user.token),
      "Upload-Length": String(sourceBytes.length),
      "Upload-Metadata": metadata,
      "x-upsert": "false",
    },
  });
  assert.equal(created.status, 201,
    "Source TUS create failed: " + created.status + " " + (await created.text()).slice(0, 300));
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
    body: sourceBytes,
  });
  assert.equal(uploaded.status, 204, "Source TUS upload failed: " + uploaded.status);
  stagingCreated = true;

  const repository = new PostgresCreatorLibraryVideoRepository({ pool });
  const verified = await repository.markUploadComplete({
    uploadId, creatorId: user.id, actualSizeBytes: sourceBytes.length,
    actualSha256: sha256(sourceBytes),
  });
  assert.equal(verified.state, "uploaded");
  const queued = await repository.enqueueProcessing({ uploadId, creatorId: user.id });
  assert.equal(queued.upload.state, "processing");
  const job = await repository.claimNextProcessingJob({});
  assert.ok(job && job.leaseToken, "Processing worker did not claim the queued job.");

  const issueToken = createCreatorLibraryProcessingStorageTokenIssuer({
    legacyJwtSecret: jwtSecret,
    subject: workerSubject,
  });
  const sourceTokenArgs = {
    operation: "select", requestedBucketId: stagingBucket,
    creatorId: user.id, uploadSessionId: uploadId,
    processingJobId: job.id, leaseToken: job.leaseToken,
    objectKey: key, contentType: "video/mp4", expectedSizeBytes: sourceBytes.length,
    expectedSha256: sha256(sourceBytes), storageProjectRef: "hot-noodles-tus-ci",
  };
  const sourceRead = await fetch(objectUrl(stagingBucket, key), {
    headers: { apikey: apiKey, Authorization: "Bearer " + await issueToken(sourceTokenArgs) },
  });
  assert.equal(sourceRead.status, 200, "Processing lease could not read its staging source.");
  assert.deepEqual(Buffer.from(await sourceRead.arrayBuffer()), sourceBytes);

  const wrongLeaseSource = await fetch(objectUrl(stagingBucket, key), {
    headers: {
      apikey: apiKey,
      Authorization: "Bearer " + await issueToken({ ...sourceTokenArgs, leaseToken: randomUUID() }),
    },
  });
  assert.ok(denied(wrongLeaseSource.status),
    "A stale processing lease could read the staging source: " + wrongLeaseSource.status);

  const finalTokenArgs = {
    requestedBucketId: finalBucket, creatorId: user.id, uploadSessionId: uploadId,
    processingJobId: job.id, leaseToken: job.leaseToken,
    objectKey: finalVideoKey, contentType: "video/mp4", expectedSizeBytes: finalBytes.length,
    expectedSha256: sha256(finalBytes), storageProjectRef: "hot-noodles-tus-ci",
  };
  const finalUrl = objectUrl(finalBucket, finalVideoKey);
  const inserted = await fetch(finalUrl, {
    method: "POST",
    headers: {
      apikey: apiKey,
      Authorization: "Bearer " + await issueToken({ ...finalTokenArgs, operation: "insert" }),
      "Content-Type": "video/mp4",
      "x-upsert": "false",
    },
    body: finalBytes,
  });
  assert.ok([200, 201].includes(inserted.status),
    "Exact processing lease could not create final MP4: " + inserted.status + " " + (await inserted.text()).slice(0, 300));
  finalCreated = true;

  const finalRead = await fetch(finalUrl, {
    headers: {
      apikey: apiKey,
      Authorization: "Bearer " + await issueToken({ ...finalTokenArgs, operation: "select" }),
    },
  });
  assert.equal(finalRead.status, 200, "Processing lease could not verify its final MP4.");
  assert.deepEqual(Buffer.from(await finalRead.arrayBuffer()), finalBytes);

  const wrongJobRead = await fetch(finalUrl, {
    headers: {
      apikey: apiKey,
      Authorization: "Bearer " + await issueToken({
        ...finalTokenArgs, operation: "select", processingJobId: randomUUID(),
      }),
    },
  });
  assert.ok(denied(wrongJobRead.status),
    "A different processing job could read the final MP4: " + wrongJobRead.status);

  const memberRead = await fetch(objectUrl(finalBucket, finalVideoKey, true), {
    headers: { apikey: apiKey, Authorization: "Bearer " + user.token },
  });
  assert.ok(denied(memberRead.status),
    "An authenticated creator could directly read private final media: " + memberRead.status);

  const deleteAttempt = await fetch(finalUrl, {
    method: "DELETE",
    headers: {
      apikey: apiKey,
      Authorization: "Bearer " + await issueToken({ ...finalTokenArgs, operation: "select" }),
    },
  });
  assert.ok(denied(deleteAttempt.status),
    "Processing Storage role unexpectedly deleted final media: " + deleteAttempt.status);
  const stillThere = await adminRead(finalUrl);
  assert.equal(stillThere.status, 200, "Denied delete changed or removed the final object.");
  await stillThere.arrayBuffer();

  console.log("Creator Library processing Storage passed: exact staging read, stale-lease denial, final MP4 create/read, wrong-job denial, member denial and no-delete boundary.");
} finally {
  if (uploadUrl && user?.token) {
    await fetch(uploadUrl, { method: "DELETE", headers: authHeaders(user.token) }).catch(() => {});
  }
  if (finalCreated && user) {
    await fetch(objectUrl(finalBucket, videoKey(user.id)), {
      method: "DELETE", headers: serviceHeaders,
    }).catch(() => {});
  }
  if (stagingCreated && user) {
    await fetch(objectUrl(stagingBucket, sourceKey(user.id)), {
      method: "DELETE", headers: serviceHeaders,
    }).catch(() => {});
  }
  if (sessionCreated) {
    await pool.query("DELETE FROM private_media.creator_library_upload_sessions WHERE id = $1", [uploadId]).catch(() => {});
  }
  if (user) await pool.query("DELETE FROM auth.users WHERE id = $1", [user.id]).catch(() => {});
  await pool.end();
}
