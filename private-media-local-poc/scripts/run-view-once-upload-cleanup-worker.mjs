import { randomUUID } from "node:crypto";
import pg from "pg";
import { PostgresViewOnceUploadCleanupQueue } from "../src/view-once-upload-cleanup-queue.js";
import { createConfiguredSupabaseViewOnceStorage } from "../src/supabase-view-once-storage.js";
import { createViewOnceUploadCleanupWorker } from "../src/view-once-upload-cleanup-worker.js";

const databaseUrl = process.env.VIEW_ONCE_CLEANUP_DATABASE_URL;
if (!databaseUrl) throw new Error("VIEW_ONCE_CLEANUP_DATABASE_URL is required; use a dedicated login granted membership in private_media_cleanup_worker.");

const { Pool } = pg;
const pool = new Pool({ connectionString: databaseUrl, max: 2 });
const queue = new PostgresViewOnceUploadCleanupQueue({ pool });
const storage = createConfiguredSupabaseViewOnceStorage();
const worker = createViewOnceUploadCleanupWorker({
  queue,
  storage,
  workerId: process.env.VIEW_ONCE_CLEANUP_WORKER_ID || randomUUID(),
  leaseMs: Number(process.env.VIEW_ONCE_CLEANUP_LEASE_MS || 90_000),
  heartbeatEveryMs: Number(process.env.VIEW_ONCE_CLEANUP_HEARTBEAT_MS || 25_000),
});

let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pollMs = Math.max(500, Math.min(30_000, Number(process.env.VIEW_ONCE_CLEANUP_POLL_MS || 2000)));

try {
  while (!stopping) {
    try {
      const result = await worker.runOnce();
      if (!result.claimed) await sleep(pollMs);
      else if (!result.completed && result.retryState === "queued") await sleep(250);
    } catch (error) {
      const code = typeof error?.code === "string" && /^[a-z0-9_]{1,64}$/i.test(error.code)
        ? error.code.toLowerCase() : "cleanup_worker_error";
      process.stderr.write(JSON.stringify({ event: "view_once_cleanup_worker_error", code }) + "\n");
      await sleep(5000);
    }
  }
} finally {
  await pool.end();
}
