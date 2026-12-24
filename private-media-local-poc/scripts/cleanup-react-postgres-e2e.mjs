import { Pool } from "pg";
import { SupabaseStorageAdapter } from "../src/supabase-storage.js";

const secretKey = process.env.SUPABASE_STORAGE_SECRET_KEY;
const supabaseUrl = process.env.SUPABASE_URL;
const bucket = process.env.SUPABASE_STORAGE_BUCKET;
if (!secretKey || !supabaseUrl || !bucket) {
  process.stdout.write("Supabase Storage cleanup skipped: credentials are not configured.\n");
  process.exit(0);
}

const storage = new SupabaseStorageAdapter({ supabaseUrl, secretKey, bucket });
const keys = new Set([process.env.PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY].filter(Boolean));
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl) {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const clipsTable = await pool.query("SELECT to_regclass('private_media.view_once_clips') IS NOT NULL AS table_present");
    if (clipsTable.rows[0].table_present) {
      const rows = await pool.query(
        "SELECT object_key AS key FROM private_media.view_once_clips WHERE owner_id = $1",
        [process.env.PRIVATE_MEDIA_TEST_CREATOR_ID],
      );
      for (const row of rows.rows) if (row.key) keys.add(row.key);
    }
    const uploadsTable = await pool.query("SELECT to_regclass('private_media.view_once_upload_sessions') IS NOT NULL AS exists");
    if (uploadsTable.rows[0].exists) {
      const rows = await pool.query(
        `SELECT staging_object_key AS key FROM private_media.view_once_upload_sessions WHERE owner_id = $1
         UNION SELECT cover_staging_object_key FROM private_media.view_once_upload_sessions WHERE owner_id = $1
         UNION SELECT final_object_key FROM private_media.view_once_upload_sessions WHERE owner_id = $1
         UNION SELECT cover_object_key FROM private_media.view_once_upload_sessions WHERE owner_id = $1`,
        [process.env.PRIVATE_MEDIA_TEST_CREATOR_ID],
      );
      for (const row of rows.rows) if (row.key) keys.add(row.key);
    }
  } finally {
    await pool.end();
  }
}

for (const key of keys) {
  await storage.deleteObject(key);
  process.stdout.write("Deleted isolated E2E Storage object: " + key + "\n");
}
