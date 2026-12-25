import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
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
const bucket = "private-media";
const ownerEmail = `tus-owner-${randomUUID()}@example.test`;
const otherEmail = `tus-other-${randomUUID()}@example.test`;
const password = "Local-TUS-Test-Only-!4829";
const sessionId = randomUUID();
const assetId = randomUUID();
const statusId = randomUUID();
const objectKey = `staging/view-once/${sessionId}`;
const cleanupSessionId = randomUUID();
const cleanupAssetId = randomUUID();
const cleanupObjectKey = `staging/view-once/${cleanupSessionId}`;
const bytes = Buffer.alloc(1024, 0x5a);
const encode = value => Buffer.from(value).toString("base64");
const headers = token => ({
  apikey: apiKey,
  Authorization: "Bearer " + token,
  "Tus-Resumable": "1.0.0",
});

const encodeJwt = claims => {
  const encodePart = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encodePart({ alg: "HS256", typ: "JWT" });
  const payload = encodePart(claims);
  const input = header + "." + payload;
  const signature = createHmac("sha256", jwtSecret).update(input).digest("base64url");
  return input + "." + signature;
};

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


  // Exercise the independent abandoned-upload cleanup queue as its own role.
  // The expired session is invalidated before a worker can receive its exact
  // server-generated staging key; stale lease tokens must not mutate the job.
  await pool.query(
    `INSERT INTO private_media.view_once_upload_sessions
       (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
        duration_ms, content_type, staging_object_key, state, created_at, expires_at, updated_at)
     VALUES ($1, $2, $3, $4, 256, repeat('c', 64), 4000, 'video/mp4', $5,
             'created', now() - interval '2 hours', now() - interval '1 hour', now() - interval '2 hours')`,
    [cleanupSessionId, cleanupAssetId, owner.id, statusId, cleanupObjectKey],
  );

  await pool.query("GRANT private_media_cleanup_worker TO postgres"); // Disposable local CI database only.
  await pool.query("GRANT private_media_cleanup_storage_worker TO postgres"); // Disposable local CI database only.
  const cleanupClient = await pool.connect();
  let cleanupClaim;
  try {
    await cleanupClient.query("BEGIN");
    await cleanupClient.query("SET LOCAL ROLE private_media_cleanup_worker");
    const enqueued = await cleanupClient.query(
      "SELECT private_media.enqueue_expired_view_once_upload_cleanup($1::timestamptz, 10) AS count",
      [new Date().toISOString()],
    );
    assert.equal(enqueued.rows[0].count, 1, "Expired upload was not invalidated and queued.");

    cleanupClaim = await cleanupClient.query(
      "SELECT * FROM private_media.claim_view_once_upload_cleanup($1::timestamptz, 90000)",
      [new Date().toISOString()],
    );
    assert.equal(cleanupClaim.rowCount, 1, "Cleanup worker could not claim the queued job.");
    const firstLease = cleanupClaim.rows[0];
    assert.equal(firstLease.upload_session_id, cleanupSessionId);
    assert.equal(firstLease.bucket_id, bucket);
    assert.equal(firstLease.staging_object_key, cleanupObjectKey);
    assert.equal(firstLease.cover_staging_object_key, null);
    assert.equal(firstLease.attempts, 1);

    const staleHeartbeat = await cleanupClient.query(
      "SELECT private_media.heartbeat_view_once_upload_cleanup($1, $2, $3::timestamptz, 90000) AS lease",
      [firstLease.id, randomUUID(), new Date().toISOString()],
    );
    assert.equal(staleHeartbeat.rows[0].lease, null, "A stale cleanup lease token renewed a job.");

    const failedAt = new Date();
    const failed = await cleanupClient.query(
      "SELECT private_media.fail_view_once_upload_cleanup($1, $2, $3::timestamptz, 'storage_unavailable') AS state",
      [firstLease.id, firstLease.lease_token, failedAt.toISOString()],
    );
    assert.equal(failed.rows[0].state, "queued", "Transient cleanup failure was not scheduled for retry.");

    const staleComplete = await cleanupClient.query(
      "SELECT private_media.complete_view_once_upload_cleanup($1, $2, $3::timestamptz) AS completed",
      [firstLease.id, firstLease.lease_token, new Date(failedAt.getTime() + 2000).toISOString()],
    );
    assert.equal(staleComplete.rows[0].completed, false, "A stale cleanup lease completed a retried job.");

    const secondLeaseAt = new Date(failedAt.getTime() + 2000);
    const secondClaim = await cleanupClient.query(
      "SELECT * FROM private_media.claim_view_once_upload_cleanup($1::timestamptz, 90000)",
      [secondLeaseAt.toISOString()],
    );
    assert.equal(secondClaim.rowCount, 1, "Cleanup retry was not claimable after backoff.");
    assert.equal(secondClaim.rows[0].id, firstLease.id);
    assert.equal(secondClaim.rows[0].attempts, 2);

    await cleanupClient.query("RESET ROLE");
    await cleanupClient.query("SET LOCAL ROLE private_media_cleanup_storage_worker");
    const claims = {
      role: "private_media_cleanup_storage_worker",
      sub: "e7d9b4f2-8d4a-4f73-9f54-4d4a1d3c8b91",
      storage_operation: "delete",
      storage_bucket: bucket,
      storage_object_key: cleanupObjectKey,
      cleanup_job_id: secondClaim.rows[0].id,
      cleanup_lease_token: secondClaim.rows[0].lease_token,
    };
    await cleanupClient.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const exactAllowed = await cleanupClient.query(
      "SELECT private_media.view_once_cleanup_storage_delete_allows($1, $2) AS allowed",
      [bucket, cleanupObjectKey],
    );
    assert.equal(exactAllowed.rows[0].allowed, true, "A current exact-object cleanup lease was not authorized.");
    const wrongKey = await cleanupClient.query(
      "SELECT private_media.view_once_cleanup_storage_delete_allows($1, $2) AS allowed",
      [bucket, cleanupObjectKey + "-other"],
    );
    assert.equal(wrongKey.rows[0].allowed, false, "Cleanup token authorized a different object key.");
    const wrongLease = await cleanupClient.query(
      "SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ ...claims, cleanup_lease_token: randomUUID() })],
    );
    const staleLeaseAllowed = await cleanupClient.query(
      "SELECT private_media.view_once_cleanup_storage_delete_allows($1, $2) AS allowed",
      [bucket, cleanupObjectKey],
    );
    assert.equal(staleLeaseAllowed.rows[0].allowed, false, "A stale cleanup lease token authorized Storage deletion.");
    await cleanupClient.query("RESET ROLE");
    await cleanupClient.query("SET LOCAL ROLE private_media_cleanup_worker");

    const completed = await cleanupClient.query(
      "SELECT private_media.complete_view_once_upload_cleanup($1, $2, $3::timestamptz) AS completed",
      [secondClaim.rows[0].id, secondClaim.rows[0].lease_token,
        new Date(secondLeaseAt.getTime() + 1000).toISOString()],
    );
    assert.equal(completed.rows[0].completed, true, "Current cleanup lease could not complete.");

    const directTableRead = await cleanupClient.query("SAVEPOINT direct_read_probe")
      .then(() => cleanupClient.query("SELECT id FROM private_media.view_once_upload_cleanup_jobs LIMIT 1"))
      .then(() => ({ denied: false }))
      .catch(async error => {
        await cleanupClient.query("ROLLBACK TO SAVEPOINT direct_read_probe");
        return { denied: error.code === "42501" };
      });
    assert.equal(directTableRead.denied, true, "Cleanup worker unexpectedly has direct queue-table access.");
    await cleanupClient.query("COMMIT");
  } catch (error) {
    await cleanupClient.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    cleanupClient.release();
  }

  const expiredState = await pool.query(
    "SELECT state FROM private_media.view_once_upload_sessions WHERE id = $1",
    [cleanupSessionId],
  );
  assert.equal(expiredState.rows[0]?.state, "expired", "Queued cleanup did not invalidate the upload session first.");

  // Exercise the actual Storage DELETE endpoint with a signed custom-role JWT.
  // The wrong lease must fail; the current job/lease/key tuple must succeed.
  const storageCleanupSessionId = randomUUID();
  const storageCleanupAssetId = randomUUID();
  const storageCleanupObjectKey = "staging/view-once/" + storageCleanupSessionId;
  const storageCleanupBytes = Buffer.from("synthetic cleanup object");
  const storageCleanupHash = createHash("sha256").update(storageCleanupBytes).digest("hex");
  const storageObjectUrl = base + "/storage/v1/object/" + bucket + "/" +
    storageCleanupObjectKey.split("/").map(encodeURIComponent).join("/");
  let storageObjectUploaded = false;

  try {
    await pool.query(
      `INSERT INTO private_media.view_once_upload_sessions
         (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
          duration_ms, content_type, staging_object_key, state, created_at, expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 4000, 'video/mp4', $7,
               'created', now() - interval '2 hours', now() - interval '1 hour', now() - interval '2 hours')`,
      [storageCleanupSessionId, storageCleanupAssetId, owner.id, statusId,
        storageCleanupBytes.length, storageCleanupHash, storageCleanupObjectKey],
    );

    const objectUpload = await fetch(storageObjectUrl, {
      method: "POST",
      headers: {
        apikey: serviceKey, Authorization: "Bearer " + serviceKey,
        "Content-Type": "video/mp4", "x-upsert": "false",
      },
      body: storageCleanupBytes,
    });
    assert.ok(objectUpload.ok, "Could not create the synthetic cleanup Storage object: " + objectUpload.status);
    storageObjectUploaded = true;

    const claimClient = await pool.connect();
    let storageCleanupJob;
    try {
      await claimClient.query("BEGIN");
      await claimClient.query("SET LOCAL ROLE private_media_cleanup_worker");
      const enqueued = await claimClient.query(
        "SELECT private_media.enqueue_expired_view_once_upload_cleanup($1::timestamptz, 10) AS count",
        [new Date().toISOString()],
      );
      assert.equal(enqueued.rows[0].count, 1, "Storage cleanup fixture was not enqueued.");
      const claimed = await claimClient.query(
        "SELECT * FROM private_media.claim_view_once_upload_cleanup($1::timestamptz, 90000)",
        [new Date().toISOString()],
      );
      assert.equal(claimed.rowCount, 1, "Storage cleanup fixture was not claimed.");
      storageCleanupJob = claimed.rows[0];
      assert.equal(storageCleanupJob.staging_object_key, storageCleanupObjectKey);
      await claimClient.query("COMMIT");
    } catch (error) {
      await claimClient.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      claimClient.release();
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const makeCleanupToken = leaseToken => encodeJwt({
      iss: "supabase", aud: "authenticated", role: "private_media_cleanup_storage_worker",
      sub: randomUUID(), iat: nowSeconds, exp: nowSeconds + 60, jti: randomUUID(),
      storage_operation: "delete", storage_bucket: bucket,
      storage_object_key: storageCleanupObjectKey,
      cleanup_job_id: storageCleanupJob.id, cleanup_lease_token: leaseToken,
    });
    const wrongLeaseDelete = await fetch(storageObjectUrl, {
      method: "DELETE",
      headers: { apikey: apiKey, Authorization: "Bearer " + makeCleanupToken(randomUUID()) },
    });
    assert.ok([400, 401, 403, 404].includes(wrongLeaseDelete.status),
      "Storage accepted a cleanup token with the wrong lease: " + wrongLeaseDelete.status);

    const correctDelete = await fetch(storageObjectUrl, {
      method: "DELETE",
      headers: { apikey: apiKey, Authorization: "Bearer " + makeCleanupToken(storageCleanupJob.lease_token) },
    });
    assert.ok([200, 204].includes(correctDelete.status),
      "Storage rejected the exact active cleanup lease: " + correctDelete.status + " " + (await correctDelete.text()).slice(0, 250));
    storageObjectUploaded = false;

    const finishClient = await pool.connect();
    try {
      await finishClient.query("BEGIN");
      await finishClient.query("SET LOCAL ROLE private_media_cleanup_worker");
      const finished = await finishClient.query(
        "SELECT private_media.complete_view_once_upload_cleanup($1, $2, $3::timestamptz) AS completed",
        [storageCleanupJob.id, storageCleanupJob.lease_token, new Date().toISOString()],
      );
      assert.equal(finished.rows[0].completed, true, "Storage deletion could not be completed in the cleanup queue.");
      await finishClient.query("COMMIT");
    } catch (error) {
      await finishClient.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      finishClient.release();
    }

    const missing = await fetch(storageObjectUrl, {
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
    });
    assert.ok([400, 404].includes(missing.status), "Cleanup Storage object still exists after DELETE: " + missing.status);
  } finally {
    if (storageObjectUploaded) {
      await fetch(storageObjectUrl, {
        method: "DELETE",
        headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
      }).catch(() => {});
    }
    await pool.query("DELETE FROM private_media.view_once_upload_sessions WHERE id = $1", [storageCleanupSessionId]).catch(() => {});
  }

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
    cleanupQueue: { expiredSessionInvalidated: true, staleLeaseFenced: true, retryAndCompletion: true, directTableAccess: false, actualStorageDelete: true },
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
