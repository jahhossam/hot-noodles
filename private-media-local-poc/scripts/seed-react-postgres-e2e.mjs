import { createHash } from "node:crypto";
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
    "INSERT INTO auth.users (id) VALUES ($1), ($2), ($3) ON CONFLICT (id) DO NOTHING",
    [ownerId, viewerId, secondViewerId, moderatorId],
  );
  await pool.query(
    `INSERT INTO private_media.view_once_statuses (id, owner_id, created_at, state)
     VALUES ($1, $2, now() - interval '1 minute', 'active')
     ON CONFLICT (id) DO NOTHING`,
    [statusId, ownerId],
  );
  await pool.query(
    `INSERT INTO private_media.view_once_clips
      (clip_id, status_id, owner_id, object_key, cover_object_key, duration_ms,
       byte_size, sha256, content_type, published_at, expires_at, state)
     VALUES ($1, $2, $3, $6, NULL, 5000,
       $4, $5, 'application/octet-stream', now() - interval '1 minute',
       now() + interval '11 hours 59 minutes', 'published')
     ON CONFLICT (clip_id) DO UPDATE SET
       status_id = EXCLUDED.status_id,
       owner_id = EXCLUDED.owner_id,
       object_key = EXCLUDED.object_key,
       duration_ms = EXCLUDED.duration_ms,
       byte_size = EXCLUDED.byte_size,
       sha256 = EXCLUDED.sha256,
       content_type = EXCLUDED.content_type,
       published_at = EXCLUDED.published_at,
       expires_at = EXCLUDED.expires_at,
       state = EXCLUDED.state`,
    [clipId, statusId, ownerId, media.bytes.length, sha256, objectKey],
  );
  process.stdout.write("Seeded synthetic React/PostgreSQL View Once fixture.\n");
} finally {
  await pool.end();
}
