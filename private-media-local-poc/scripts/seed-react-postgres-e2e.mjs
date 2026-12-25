import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { Pool } from "pg";
import { storageSeed } from "../src/fixtures.js";
import { SupabaseStorageAdapter } from "../src/supabase-storage.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the React/PostgreSQL View Once seed.");

export const TEST_IDS = Object.freeze({
  ownerId: "10000000-0000-4000-8000-000000000001",
  viewerId: "10000000-0000-4000-8000-000000000002",
  secondViewerId: "10000000-0000-4000-8000-000000000003",
  statusId: "10000000-0000-4000-8000-000000000004",
  clipId: "10000000-0000-4000-8000-000000000005",
  moderatorId: "10000000-0000-4000-8000-000000000006",
  uploadSessionId: "10000000-0000-4000-8000-000000000007",
});

const media = storageSeed.find(item => item.key === "fixture/view-once/clip-a");
if (!media) throw new Error("Synthetic View Once media fixture is missing.");
const sha256 = createHash("sha256").update(media.bytes).digest("hex");
const storageConfigured = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_STORAGE_SECRET_KEY && process.env.SUPABASE_STORAGE_BUCKET);
const runKey = (process.env.GITHUB_RUN_ID || "local") + "-" + (process.env.GITHUB_RUN_ATTEMPT || "1");
const objectKey = storageConfigured
  ? "private/view-once-processed/ci-react-e2e/" + runKey + "/seed-view-once.mp4"
  : "private/view-once-processed/e2e-fixture/seed-view-once.mp4";
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, "PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY=" + objectKey + "\n");
const storage = storageConfigured ? new SupabaseStorageAdapter({
  supabaseUrl: process.env.SUPABASE_URL,
  secretKey: process.env.SUPABASE_STORAGE_SECRET_KEY,
  bucket: process.env.SUPABASE_STORAGE_BUCKET,
}) : null;
if (storage) await storage.uploadFile(objectKey, media.bytes, "application/octet-stream");
const pool = new Pool({ connectionString: databaseUrl, max: 2 });

try {
  const { ownerId, viewerId, secondViewerId, statusId, clipId, moderatorId, uploadSessionId } = TEST_IDS;
  await pool.query(
    "INSERT INTO auth.users (id) VALUES ($1), ($2), ($3), ($4) ON CONFLICT (id) DO NOTHING",
    [ownerId, viewerId, secondViewerId, moderatorId],
  );
  await pool.query(
    `INSERT INTO private_media.view_once_statuses (id, owner_id, created_at, state)
     VALUES ($1, $2, now() - interval '1 minute', 'active')
     ON CONFLICT (id) DO NOTHING`,
    [statusId, ownerId],
  );
  const posterBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const posterSha256 = createHash("sha256").update(posterBytes).digest("hex");
  const posterKey = "private/view-once-posters/e2e-fixture/seed-view-once.jpg";
  const publishedAt = new Date(Date.now() - 60_000);
  const expiresAt = new Date(publishedAt.getTime() + 12 * 60 * 60 * 1000);
  await pool.query(
    "INSERT INTO private_media.view_once_moderators (user_id, active) VALUES ($1, true)",
    [moderatorId],
  );
  await pool.query(
    `INSERT INTO private_media.view_once_upload_sessions
      (id, asset_id, owner_id, status_id, expected_size, expected_sha256,
       duration_ms, content_type, staging_object_key, state, created_at, expires_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,5000,'video/mp4',$7,'created',now()-interval '2 minutes',now()+interval '30 minutes',now())`,
    [uploadSessionId, clipId, ownerId, statusId, media.bytes.length, sha256,
      "staging/view-once/" + uploadSessionId],
  );
  await pool.query(
    `UPDATE private_media.view_once_upload_sessions
     SET state='processed', uploaded_size=expected_size, actual_sha256=expected_sha256,
         final_object_key=$2, finalized_at=$3, processed_object_key=$4,
         poster_object_key=$5, processed_size=expected_size, processed_sha256=expected_sha256,
         poster_size=4, poster_sha256=$6, processed_duration_ms=5000,
         rights_attested_by=owner_id
     WHERE id=$1`,
    [uploadSessionId, "private/view-once/" + clipId, publishedAt.toISOString(),
      objectKey, posterKey, posterSha256],
  );
  const validationJobId = randomUUID();
  const validationLease = randomUUID();
  await pool.query(
    `INSERT INTO private_media.view_once_validation_jobs (id, upload_session_id)
     VALUES ($1,$2)`,
    [validationJobId, uploadSessionId],
  );
  const validationClient = await pool.connect();
  try {
    await validationClient.query("BEGIN");
    await validationClient.query('SET LOCAL ROLE "private_media_validator"');
    await validationClient.query(
      `UPDATE private_media.view_once_validation_jobs
       SET state='processing', attempts=1, lease_token=$2,
           leased_until=statement_timestamp()+interval '90 seconds'
       WHERE id=$1`,
      [validationJobId, validationLease],
    );
    await validationClient.query(
      `UPDATE private_media.view_once_upload_sessions
       SET state='validated', validation_profile='hn-view-once-v1',
           validation_manifest_sha256=$3, validation_job_id=$2,
           validation_lease_token=$4
       WHERE id=$1`,
      [uploadSessionId, validationJobId, "ab".repeat(32), validationLease],
    );
    await validationClient.query(
      `UPDATE private_media.view_once_validation_jobs
       SET state='completed', lease_token=NULL, leased_until=NULL,
           completed_at=statement_timestamp()
       WHERE id=$1`,
      [validationJobId],
    );
    await validationClient.query("COMMIT");
  } catch (error) {
    await validationClient.query("ROLLBACK");
    throw error;
  } finally { validationClient.release(); }
  await pool.query(
    "SELECT private_media.record_view_once_moderation_preview($1,$2)",
    [moderatorId, uploadSessionId],
  );
  await pool.query(
    "SELECT * FROM private_media.decide_view_once_moderation($1,$2,'approved',NULL)",
    [moderatorId, uploadSessionId],
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO private_media.view_once_clips
        (clip_id, status_id, owner_id, object_key, cover_object_key, duration_ms,
         byte_size, sha256, content_type, published_at, expires_at, state)
       VALUES ($1,$2,$3,$6,$7,5000,$4,$5,'video/mp4',$8,$9,'published')`,
      [clipId, statusId, ownerId, media.bytes.length, sha256, objectKey, posterKey,
        publishedAt.toISOString(), expiresAt.toISOString()],
    );
    await client.query(
      `UPDATE private_media.view_once_upload_sessions
       SET state='published', published_clip_id=asset_id, published_at=$2
       WHERE id=$1`,
      [uploadSessionId, publishedAt.toISOString()],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  process.stdout.write("Seeded synthetic React/PostgreSQL View Once fixture.\n");

} finally {
  await pool.end();
}
