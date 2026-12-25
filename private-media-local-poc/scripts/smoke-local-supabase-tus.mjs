import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const { Pool } = pg;
const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
const apiKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const databaseUrl = process.env.SUPABASE_DB_URL;
for (const [name, value] of Object.entries({
  SUPABASE_URL: base,
  SUPABASE_PUBLISHABLE_KEY: apiKey,
  SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  SUPABASE_DB_URL: databaseUrl,
})) if (!value) throw new Error(name + " is required.");

const pool = new Pool({ connectionString: databaseUrl, max: 2 });
const bucket = "private-media";
const ownerEmail = `tus-owner-${randomUUID()}@example.test`;
const otherEmail = `tus-other-${randomUUID()}@example.test`;
const password = "Local-TUS-Test-Only-!4829";
const sessionId = randomUUID();
const assetId = randomUUID();
const statusId = randomUUID();
const objectKey = `staging/view-once/${sessionId}`;
const bytes = Buffer.alloc(1024, 0x5a);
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
  assert.equal(response.ok, true, "Local Auth signup failed: " + response.status + " " + JSON.stringify(payload).slice(0, 300));
  assert.ok(payload.access_token && payload.user?.id, "Local Auth did not return a session; ensure email confirmations are disabled in the local test config.");
  return { id: payload.user.id, token: payload.access_token };
}

let owner;
let other;
let uploadUrl;
try {
  owner = await createUser(ownerEmail);
  other = await createUser(otherEmail);

  await pool.query(
    `INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
     VALUES ($1, $1, false, 52428800, ARRAY['video/mp4']::text[])
     ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 52428800, allowed_mime_types = ARRAY['video/mp4']::text[]`,
    [bucket],
  );
  await pool.query(
    `INSERT INTO private_media.view_once_statuses (id, owner_id, created_at, state)
     VALUES ($1, $2, now(), 'active')`,
    [statusId, owner.id],
  );
  await pool.query(
    `INSERT INTO private_media.view_once_upload_sessions
       (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
        duration_ms, content_type, staging_object_key, state, created_at, expires_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, repeat('a', 64), 5000, 'video/mp4', $6,
             'created', now(), now() + interval '20 minutes', now())`,
    [sessionId, assetId, owner.id, statusId, bytes.length, objectKey],
  );

  const metadata = [
    "bucketName " + encode(bucket),
    "objectName " + encode(objectKey),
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
  assert.equal(created.status, 201, "TUS creation failed: " + created.status + " " + (await created.text()).slice(0, 400));
  const location = created.headers.get("location");
  assert.ok(location, "TUS creation response did not include Location.");
  uploadUrl = new URL(location, base).toString();

  const firstChunk = bytes.subarray(0, 512);
  const firstPatch = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers(owner.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "0",
    },
    body: firstChunk,
  });
  assert.equal(firstPatch.status, 204, "First TUS PATCH failed: " + firstPatch.status + " " + (await firstPatch.text()).slice(0, 300));

  const resumed = await fetch(uploadUrl, { method: "HEAD", headers: headers(owner.token) });
  assert.equal(resumed.status, 200, "TUS HEAD resume check failed.");
  assert.equal(resumed.headers.get("upload-offset"), "512", "TUS did not retain the confirmed first chunk offset.");

  // The upload URL itself is a bearer capability, but a different account's
  // JWT must not authorize mutation of the owner's in-progress upload.
  const crossOwnerPatch = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers(other.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "512",
    },
    body: Buffer.from([0x41]),
  });
  assert.ok([401, 403, 404].includes(crossOwnerPatch.status),
    "A different user could append to the owner's TUS upload: " + crossOwnerPatch.status);

  const secondPatch = await fetch(uploadUrl, {
    method: "PATCH",
    headers: {
      ...headers(owner.token),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": "512",
    },
    body: bytes.subarray(512),
  });
  assert.equal(secondPatch.status, 204, "Resumed TUS PATCH failed: " + secondPatch.status + " " + (await secondPatch.text()).slice(0, 300));

  const completed = await fetch(uploadUrl, { method: "HEAD", headers: headers(owner.token) });
  assert.equal(completed.status, 200, "Completed TUS HEAD request failed.");
  assert.equal(completed.headers.get("upload-offset"), String(bytes.length));

  const objectUrl = base + "/storage/v1/object/authenticated/" + bucket + "/" + objectKey.split("/").map(encodeURIComponent).join("/");
  const downloaded = await fetch(objectUrl, { headers: { apikey: apiKey, Authorization: "Bearer " + owner.token } });
  assert.equal(downloaded.status, 200, "Owner could not read completed private TUS object.");
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);

  // TUS Location is a bearer capability. Supabase permits HEAD with that
  // opaque URL even under another JWT, exposing only upload progress metadata.
  // Chunk mutation and object reads remain independently protected by Storage RLS.
  const crossOwnerHead = await fetch(uploadUrl, { method: "HEAD", headers: headers(other.token) });
  assert.equal(crossOwnerHead.status, 200, "TUS bearer URL no longer reports its upload offset.");
  assert.equal(crossOwnerHead.headers.get("upload-offset"), String(bytes.length));

  const crossOwnerDownload = await fetch(objectUrl, {
    headers: { apikey: apiKey, Authorization: "Bearer " + other.token },
  });
  // Supabase Storage currently maps an RLS-denied object read to HTTP 400
  // (rather than 401/403/404). The identical URL and request shape succeeded
  // for the owner immediately above, so 400 here is the expected denial.
  assert.ok([400, 401, 403, 404].includes(crossOwnerDownload.status),
    "A different user could read the owner's completed private object: " + crossOwnerDownload.status);

  const unknownKey = "staging/view-once/" + randomUUID();
  const denied = await fetch(base + "/storage/v1/upload/resumable", {
    method: "POST",
    headers: {
      ...headers(owner.token),
      "Upload-Length": "32",
      "Upload-Metadata": [
        "bucketName " + encode(bucket),
        "objectName " + encode(unknownKey),
        "contentType " + encode("video/mp4"),
        "cacheControl " + encode("3600"),
      ].join(","),
      "x-upsert": "false",
    },
  });
  assert.ok([400, 401, 403, 404].includes(denied.status), "TUS accepted an object without a matching upload session: " + denied.status);

  process.stdout.write(JSON.stringify({
    result: "PASS",
    target: "disposable local Supabase stack",
    tus: { create: created.status, firstPatch: firstPatch.status, resumedOffset: resumed.headers.get("upload-offset"), secondPatch: secondPatch.status, completedOffset: completed.headers.get("upload-offset") },
    privateStorage: { ownerDownload: downloaded.status, crossOwnerHead: crossOwnerHead.status, crossOwnerObjectRead: crossOwnerDownload.status, unknownSessionCreate: denied.status },
    bytes: bytes.length,
  }, null, 2) + "\n");
} finally {
  if (uploadUrl && owner?.token) {
    await fetch(uploadUrl, { method: "DELETE", headers: headers(owner.token) }).catch(() => {});
  }
  if (sessionId) {
    await pool.query("DELETE FROM private_media.view_once_upload_sessions WHERE id = $1", [sessionId]).catch(() => {});
    await pool.query("DELETE FROM private_media.view_once_statuses WHERE id = $1", [statusId]).catch(() => {});
  }
  if (owner?.id) await pool.query("DELETE FROM auth.users WHERE id = $1", [owner.id]).catch(() => {});
  if (other?.id) await pool.query("DELETE FROM auth.users WHERE id = $1", [other.id]).catch(() => {});
  await pool.end();
}
