#!/usr/bin/env node
/**
 * Dedicated View Once media processor.
 * Run only in an isolated, resource-limited worker environment.
 * This process never validates, approves, or publishes a clip.
 */
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { Pool } from "pg";
import { PostgresViewOnceJobQueue } from "../src/view-once-job-queue.js";
import { PostgresViewOnceProcessingRepository } from "../src/postgres-view-once-processing-repository.js";
import { createConfiguredSupabaseViewOnceStorage } from "../src/supabase-view-once-storage.js";
import { createViewOnceProcessingWorker } from "../src/view-once-processing-worker.js";
import { processViewOnce } from "./process-view-once-fixture.mjs";

const execFile = promisify(execFileCallback);
const DATABASE_ROLE = "private_media_worker";

function required(name) {
  const value = process.env[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing required environment variable: ${name}`);
  return value.trim();
}

function safeWorkerId() {
  const configured = process.env.VIEW_ONCE_PROCESSING_WORKER_ID;
  const value = configured || `view-once-${os.hostname()}-${process.pid}`;
  if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(value)) throw new Error("VIEW_ONCE_PROCESSING_WORKER_ID is invalid.");
  return value;
}

async function verifyMediaTools() {
  for (const binary of ["ffmpeg", "ffprobe"]) {
    await execFile(binary, ["-version"], { timeout: 10_000, maxBuffer: 64 * 1024 });
  }
}

function normalizedCode(error) {
  const code = typeof error?.code === "string" ? error.code.toLowerCase() : "worker_startup_failed";
  return /^[a-z0-9_]{1,64}$/.test(code) ? code : "worker_startup_failed";
}

async function main() {
  const databaseUrl = required("VIEW_ONCE_PROCESSING_DATABASE_URL");
  const supabaseUrl = required("SUPABASE_URL");
  const parsedUrl = new URL(supabaseUrl);
  if (parsedUrl.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsedUrl.hostname)) {
    throw new Error("SUPABASE_URL must use HTTPS.");
  }
  const pollMs = Number(process.env.VIEW_ONCE_PROCESSING_POLL_MS || 3000);
  if (!Number.isInteger(pollMs) || pollMs < 500 || pollMs > 60_000) {
    throw new Error("VIEW_ONCE_PROCESSING_POLL_MS must be between 500 and 60000.");
  }
  await verifyMediaTools();

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000,
    application_name: "hot-noodles-view-once-processing-worker",
  });
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await pool.query("SELECT 1");
    const queue = new PostgresViewOnceJobQueue({ pool, databaseRole: DATABASE_ROLE });
    const repository = new PostgresViewOnceProcessingRepository({ pool, databaseRole: DATABASE_ROLE });
    const storage = createConfiguredSupabaseViewOnceStorage({
      projectUrl: supabaseUrl,
      bucketId: required("SUPABASE_STORAGE_BUCKET"),
      publishableKey: required("SUPABASE_PUBLISHABLE_KEY"),
    });
    const worker = createViewOnceProcessingWorker({
      queue,
      repository,
      storage,
      processMedia: processViewOnce,
      workerId: safeWorkerId(),
      leaseMs: 90_000,
      heartbeatEveryMs: 25_000,
    });

    process.stdout.write("View Once processing worker started; publication remains approval-gated.\n");
    while (!stopping) {
      try {
        const result = await worker.runOnce();
        if (result.claimed) {
          process.stdout.write(JSON.stringify({
            event: result.completed ? "processing_completed" : "processing_not_completed",
            jobId: result.jobId,
            uploadSessionId: result.uploadSessionId,
            errorCode: result.errorCode || null,
          }) + "\n");
        } else {
          await delay(pollMs);
        }
      } catch (error) {
        process.stderr.write(JSON.stringify({ event: "worker_iteration_failed", errorCode: normalizedCode(error) }) + "\n");
        await delay(Math.min(pollMs * 2, 30_000));
      }
    }
    process.stdout.write("View Once processing worker stopping after current job.\n");
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}

main().catch(error => {
  process.stderr.write(JSON.stringify({ event: "worker_startup_failed", errorCode: normalizedCode(error) }) + "\n");
  process.exitCode = 1;
});
