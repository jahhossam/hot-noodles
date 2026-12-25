#!/usr/bin/env node
/** Dedicated second-pass technical validator; never approves or publishes. */
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { Pool } from "pg";
import { PostgresViewOnceValidationQueue, PostgresViewOnceValidationRepository } from "../src/postgres-view-once-validation-repository.js";
import { createConfiguredSupabaseViewOnceStorage } from "../src/supabase-view-once-storage.js";
import { createViewOnceValidationWorker } from "../src/view-once-validation-worker.js";
import { validateViewOnceRendition } from "./validate-view-once-rendition.mjs";

const execFile = promisify(execFileCallback);
function required(name) {
  const value = process.env[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing required environment variable: ${name}`);
  return value.trim();
}
function workerId() {
  const value = process.env.VIEW_ONCE_VALIDATION_WORKER_ID || `view-once-validator-${os.hostname()}-${process.pid}`;
  if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(value)) throw new Error("VIEW_ONCE_VALIDATION_WORKER_ID is invalid.");
  return value;
}
function errorCode(error) {
  const code = typeof error?.code === "string" ? error.code.toLowerCase() : "validator_startup_failed";
  return /^[a-z0-9_]{1,64}$/.test(code) ? code : "validator_startup_failed";
}
async function main() {
  const databaseUrl = required("VIEW_ONCE_VALIDATION_DATABASE_URL");
  const supabaseUrl = required("SUPABASE_URL");
  const parsed = new URL(supabaseUrl);
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("SUPABASE_URL must use HTTPS.");
  const pollMs = Number(process.env.VIEW_ONCE_VALIDATION_POLL_MS || 3000);
  if (!Number.isInteger(pollMs) || pollMs < 500 || pollMs > 60_000) throw new Error("VIEW_ONCE_VALIDATION_POLL_MS must be between 500 and 60000.");
  for (const binary of ["ffmpeg", "ffprobe"]) await execFile(binary, ["-version"], { timeout: 10_000, maxBuffer: 64 * 1024 });

  const pool = new Pool({
    connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000, application_name: "hot-noodles-view-once-validation-worker",
  });
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await pool.query("SELECT 1");
    const queue = new PostgresViewOnceValidationQueue({ pool, databaseRole: "private_media_validator" });
    const repository = new PostgresViewOnceValidationRepository({ pool, databaseRole: "private_media_validator" });
    const storage = createConfiguredSupabaseViewOnceStorage({
      projectUrl: supabaseUrl,
      bucketId: required("SUPABASE_STORAGE_BUCKET"),
      publishableKey: required("SUPABASE_PUBLISHABLE_KEY"),
    });
    const worker = createViewOnceValidationWorker({
      queue, repository, storage, validateMedia: validateViewOnceRendition,
      workerId: workerId(), leaseMs: 90_000, heartbeatEveryMs: 25_000,
    });
    process.stdout.write("View Once independent technical validator started; moderation and publication remain separate.\n");
    while (!stopping) {
      try {
        const result = await worker.runOnce();
        if (result.claimed) process.stdout.write(JSON.stringify({
          event: result.completed ? "technical_validation_passed" : "technical_validation_not_passed",
          jobId: result.jobId, uploadSessionId: result.uploadSessionId,
          errorCode: result.errorCode || null,
        }) + "\n");
        else await delay(pollMs);
      } catch (error) {
        process.stderr.write(JSON.stringify({ event: "validator_iteration_failed", errorCode: errorCode(error) }) + "\n");
        await delay(Math.min(pollMs * 2, 30_000));
      }
    }
    process.stdout.write("View Once technical validator stopping after current job.\n");
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}
main().catch(error => {
  process.stderr.write(JSON.stringify({ event: "validator_startup_failed", errorCode: errorCode(error) }) + "\n");
  process.exitCode = 1;
});
