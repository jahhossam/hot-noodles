import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { pathToFileURL } from "node:url";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";
import { createCreatorLibraryStorageCleanup } from "../src/creator-library-storage-cleanup.js";

function required(env, name) {
  if (typeof env[name] !== "string" || !env[name].trim()) {
    throw new Error("Creator Library cleanup worker configuration error: " + name + " is required.");
  }
  return env[name];
}

function config(env) {
  const databaseUrl = new URL(required(env, "CREATOR_LIBRARY_CLEANUP_DATABASE_URL"));
  if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
      !databaseUrl.username || !databaseUrl.password) {
    throw new Error("Creator Library cleanup worker requires a dedicated PostgreSQL login URL.");
  }
  const local = ["localhost", "127.0.0.1", "::1"].includes(databaseUrl.hostname);
  if (!local && !["require", "verify-ca", "verify-full"].includes(databaseUrl.searchParams.get("sslmode"))) {
    throw new Error("Remote cleanup-worker PostgreSQL connections must require TLS.");
  }
  const supabaseUrl = new URL(required(env, "SUPABASE_URL"));
  const localSupabase = supabaseUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(supabaseUrl.hostname);
  if (supabaseUrl.protocol !== "https:" && !localSupabase) {
    throw new Error("Remote Supabase Storage must use HTTPS.");
  }
  if (!env.SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SIGNING_JWK &&
      !env.SUPABASE_CREATOR_LIBRARY_CLEANUP_LEGACY_JWT_SECRET) {
    throw new Error("A dedicated cleanup-worker ES256 JWK or explicit legacy HS256 secret is required.");
  }
  if (env.SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SIGNING_JWK &&
      env.SUPABASE_CREATOR_LIBRARY_CLEANUP_LEGACY_JWT_SECRET) {
    throw new Error("Configure only one cleanup-worker JWT signing key.");
  }
  return {
    databaseUrl: databaseUrl.toString(),
    supabaseUrl: supabaseUrl.origin,
    publishableKey: required(env, "SUPABASE_PUBLISHABLE_KEY"),
    workerSubject: required(env, "SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SUBJECT"),
    signingJwk: env.SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SIGNING_JWK || null,
    legacyJwtSecret: env.SUPABASE_CREATOR_LIBRARY_CLEANUP_LEGACY_JWT_SECRET || null,
  };
}

export async function runCreatorLibraryCleanupWorker({
  env = process.env,
  fetchImpl = fetch,
  sleep = delay,
  maxIdleMs = 1000,
  signal,
} = {}) {
  const settings = config(env);
  const pool = new Pool({
    connectionString: settings.databaseUrl,
    max: 3,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 15000,
    application_name: "creator-library-cleanup-worker",
  });
  let stopping = false;
  const stop = () => { stopping = true; };
  const repository = new PostgresCreatorLibraryVideoRepository({
    pool, gatewayRole: null, workerRole: "private_media_creator_library_cleanup_worker",
  });
  const storage = createCreatorLibraryStorageCleanup({
    projectUrl: settings.supabaseUrl,
    bucketId: "creator-library-staging",
    publishableKey: settings.publishableKey,
    tokenIssuerOptions: {
      signingJwk: settings.signingJwk,
      legacyJwtSecret: settings.legacyJwtSecret,
      subject: settings.workerSubject,
    },
    fetchImpl,
  });

  try {
    const role = await pool.query(
      `SELECT pg_has_role(current_user, 'private_media_creator_library_cleanup_worker', 'MEMBER') AS member,
              r.rolsuper, r.rolinherit, r.rolbypassrls
       FROM pg_roles AS r WHERE r.rolname = current_user`,
    );
    const current = role.rows?.[0];
    if (!current || current.member !== true || current.rolsuper !== false ||
        current.rolinherit !== false || current.rolbypassrls !== false) {
      throw new Error("Cleanup worker database login must be a dedicated NOINHERIT, NOBYPASSRLS member of private_media_creator_library_cleanup_worker.");
    }

    while (!stopping && !signal?.aborted) {
      const job = await repository.claimNextCleanupJob();
      if (!job) {
        await sleep(maxIdleMs);
        continue;
      }
      try {
        await storage.deleteStagingObject({ cleanupJob: job });
        const completed = await repository.completeCleanupJob({
          jobId: job.id, leaseToken: job.leaseToken,
        });
        if (!completed) {
          // A reclaimed lease will retry the idempotent Storage DELETE (404 is success).
          continue;
        }
      } catch (error) {
        const errorCode = typeof error?.code === "string" && /^[a-z0-9_]{1,100}$/i.test(error.code)
          ? error.code : "storage_cleanup_failed";
        await repository.failCleanupJob({
          jobId: job.id, leaseToken: job.leaseToken, errorCode,
        });
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  try {
    await runCreatorLibraryCleanupWorker({ signal: controller.signal });
  } catch (error) {
    process.stderr.write("Creator Library cleanup worker stopped: " +
      (typeof error?.message === "string" ? error.message : "unknown failure") + "\\n");
    process.exitCode = 1;
  }
}
