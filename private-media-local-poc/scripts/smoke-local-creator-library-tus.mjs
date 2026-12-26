import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createCreatorLibraryStorageVerifier } from "../src/creator-library-storage-verifier.js";
import pg from "pg";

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

const pool = new Pool({ connectionString: databaseUrl, max: 2 });
const bucket = "creator-library-staging";
const password = "Local-Creator-TUS-Test-Only-!4829";
const ownerEmail = "creator-tus-owner-" + randomUUID() + "@example.test";
const otherEmail = "creator-tus-other-" + randomUUID() + "@example.test";
const uploadId = randomUUID();
const bytes = Buffer.alloc(2048, 0x5a);
const encode = value => Buffer.from(value).toString("base64");
const headers = token => ({
  apikey: apiKey,
  Authorization: "Bearer " + token,
  "Tus-Resumable": "1.0.0",
});

async function createUser(email) {
  const response = await fetch(base + "/auth/v1/signup", {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const payload = await response.json().catch(() => ({}));
  assert.equal(response.ok, true, "Local Auth signup failed: " + response.status);
  assert.ok(payload.access_token && payload.user?.id, "Local Auth signup did not return a session.");
  return { id: payload.user.id, token: payload.access_token };
}

let owner;
let other;
let uploadUrl;
let objectUrl;
let adminObjectUrl;
let storageObjectCreated = false;
let createdSession = false;
try {
  owner = await createUser(ownerEmail);
  other = await createUser(otherEmail);
  const key = owner.id + "/" + uploadId + "/source";
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  await pool.query(
    `INSERT INTO private_media.creator_library_upload_sessions
       (id, creator_id, created_by, staging_bucket, staging_object_key,
        expected_content_type, expected_size_bytes, state, expires_at)
     VALUES ($1, $2, $2, $3, $4, 'video/mp4', $5, 'created', $6)`,
    [uploadId, owner.id, bucket, key, bytes.length, expiresAt],
  );
  createdSession = true;

  const metadata = [
    "bucketName " + encode(bucket),
    "objectName " + encode(key),
    "contentType " + encode("video/mp4"),
    "cacheControl " + encode("3600"),
  ].join(",");
  const created = await fetch(base + "/storage/v1/upload/resumable", {
    method: "POST",
    headers: {
      ...headers(owner.token),
      "Upload-Length": String(bytes.length),
      "Upload-Metadata": metadata,
      "x-upsert": "false",
    },
  });
  assert.equal(created.status, 201, "Creator TUS create failed: " + created.status + " " + (await created.text()).slice(0, 400));
  const location = created.headers.get("location");
  assert.ok(location, "TUS response omitted Location.");
  uploadUrl = new URL(location, base).toString();

  const first = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers(owner.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "0",
    },
    body: bytes.subarray(0, 1024),
  });
  assert.equal(first.status, 204, "Creator TUS first chunk failed: " + first.status);

  const resumed = await fetch(uploadUrl, { method: "HEAD", headers: headers(owner.token) });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.headers.get("upload-offset"), "1024");

  const crossOwnerPatch = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers(other.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "1024",
    },
    body: Buffer.from([0x41]),
  });
  assert.ok([401, 403, 404].includes(crossOwnerPatch.status),
    "A different creator modified another creator's TUS upload: " + crossOwnerPatch.status);

  const second = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers(owner.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "1024",
    },
    body: bytes.subarray(1024),
  });
  assert.equal(second.status, 204, "Creator TUS resumed chunk failed: " + second.status);
  storageObjectCreated = true;

  const complete = await fetch(uploadUrl, { method: "HEAD", headers: headers(owner.token) });
  assert.equal(complete.status, 200);
  assert.equal(complete.headers.get("upload-offset"), String(bytes.length));

  objectUrl = base + "/storage/v1/object/authenticated/" + bucket + "/" +
    key.split("/").map(encodeURIComponent).join("/");
  adminObjectUrl = base + "/storage/v1/object/" + bucket + "/" +
    key.split("/").map(encodeURIComponent).join("/");
  const ownerRead = await fetch(objectUrl, { headers: { apikey: apiKey, Authorization: "Bearer " + owner.token } });
  assert.equal(ownerRead.status, 200, "Creator cannot read own completed staging object.");
  assert.deepEqual(Buffer.from(await ownerRead.arrayBuffer()), bytes);

  const expectedSha256 = createHash("sha256").update(bytes).digest("hex");
  const workerVerifier = createCreatorLibraryStorageVerifier({
    projectUrl: base,
    bucketId: bucket,
    publishableKey: apiKey,
    tokenIssuerOptions: { legacyJwtSecret: jwtSecret, subject: randomUUID() },
  });
  const workerObserved = await workerVerifier.verifyStagingObject({
    creatorId: owner.id,
    uploadSessionId: uploadId,
    bucketId: bucket,
    objectKey: key,
    expectedContentType: "video/mp4",
    expectedSizeBytes: bytes.length,
    expectedSha256,
  });
  assert.equal(workerObserved.actualSizeBytes, bytes.length);
  assert.equal(workerObserved.actualSha256, expectedSha256);

  const wrongWorkerScope = workerVerifier.verifyStagingObject({
    creatorId: other.id,
    uploadSessionId: uploadId,
    bucketId: bucket,
    objectKey: other.id + "/" + uploadId + "/source",
    expectedContentType: "video/mp4",
    expectedSizeBytes: bytes.length,
  });
  await assert.rejects(wrongWorkerScope, error =>
    ["creator_library_storage_read_failed", "creator_library_storage_unavailable"].includes(error.code));

  const otherRead = await fetch(objectUrl, { headers: { apikey: apiKey, Authorization: "Bearer " + other.token } });
  assert.ok([400, 401, 403, 404].includes(otherRead.status),
    "A different creator could read staging bytes: " + otherRead.status);

  // An expired session cannot authorize a new upload, even when the caller
  // is the same authenticated creator and the object key is otherwise valid.
  const expiredId = randomUUID();
  const expiredKey = owner.id + "/" + expiredId + "/source";
  await pool.query(
    `INSERT INTO private_media.creator_library_upload_sessions
       (id, creator_id, created_by, staging_bucket, staging_object_key,
        expected_content_type, expected_size_bytes, state, expires_at, created_at)
     VALUES ($1, $2, $2, $3, $4, 'video/mp4', $5, 'created',
             now() - interval '1 minute', now() - interval '2 minutes')`,
    [expiredId, owner.id, bucket, expiredKey, bytes.length],
  );
  const expiredMetadata = [
    "bucketName " + encode(bucket),
    "objectName " + encode(expiredKey),
    "contentType " + encode("video/mp4"),
  ].join(",");
  const expiredCreate = await fetch(base + "/storage/v1/upload/resumable", {
    method: "POST",
    headers: {
      ...headers(owner.token),
      "Upload-Length": String(bytes.length),
      "Upload-Metadata": expiredMetadata,
      "x-upsert": "false",
    },
  });
  assert.ok([400, 401, 403].includes(expiredCreate.status),
    "An expired upload session still authorized a TUS upload: " + expiredCreate.status);

  console.log("Creator Library TUS create, chunk, resume, owner isolation, private read and expiry checks passed.");
} finally {
  if (uploadUrl && owner?.token) {
    await fetch(uploadUrl, { method: "DELETE", headers: headers(owner.token) }).catch(() => {});
  }
  if (storageObjectCreated && adminObjectUrl) {
    const removed = await fetch(adminObjectUrl, {
      method: "DELETE",
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
    }).catch(() => null);
    if (removed && ![200, 204, 404].includes(removed.status)) {
      console.error("Local test cleanup could not remove the synthetic Storage object:", removed.status);
    }
  }
  if (createdSession) {
    await pool.query("DELETE FROM private_media.creator_library_upload_sessions WHERE id = $1", [uploadId]).catch(() => {});
  }
  if (owner) await pool.query("DELETE FROM auth.users WHERE id = $1", [owner.id]).catch(() => {});
  if (other) await pool.query("DELETE FROM auth.users WHERE id = $1", [other.id]).catch(() => {});
  await pool.end();
}
