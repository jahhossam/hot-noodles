import { createHash } from "node:crypto";
import { Pool } from "pg";
import { storageSeed } from "../src/fixtures.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the React/PostgreSQL View Once seed.");

export const TEST_IDS = Object.freeze({
  ownerId: "10000000-0000-4000-8000-000000000001",
  viewerId: "10000000-0000-4000-8000-000000000002",
  secondViewerId: "10000000-0000-4000-8000-000000000003",
  statusId: "10000000-0000-4000-8000-000000000004",
  clipId: "10000000-0000-4000-8000-000000000005",
});

const media = storageSeed.find(item => item.key === "fixture/view-once/clip-a");
if (!media) throw new Error("Synthetic View Once media fixture is missing.");
const sha256 = createHash("sha256").update(media.bytes).digest("hex");
const pool = new Pool({ connectionString: databaseUrl, max: 2 });

try {
  const { ownerId, viewerId, secondViewerId, statusId, clipId } = TEST_IDS;
  await pool.query(
    "INSERT INTO auth.users (id) VALUES ($1), ($2), ($3) ON CONFLICT (id) DO NOTHING",
    [ownerId, viewerId, secondViewerId],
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
     VALUES ($1, $2, $3, 'fixture/view-once/clip-a', NULL, 5000,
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
    [clipId, statusId, ownerId, media.bytes.length, sha256],
  );
  process.stdout.write("Seeded synthetic React/PostgreSQL View Once fixture.\n");
} finally {
  await pool.end();
}
