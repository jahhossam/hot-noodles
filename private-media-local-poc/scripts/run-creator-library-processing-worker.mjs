import { Pool } from "pg";
import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { createCreatorLibraryProcessingStorageTokenIssuer } from "../src/creator-library-storage-token-issuer.js";
import { createCreatorLibraryProcessingSourceDownloader } from "../src/creator-library-processing-source-downloader.js";
import { createCreatorLibraryVideoProcessor } from "../src/creator-library-video-processor.js";
import { createClamAvMalwareScanner } from "../src/creator-library-malware-scanner.js";
import { createDockerSandboxSpawn } from "../src/creator-library-docker-sandbox.js";
import { createCreatorLibraryProcessingOutputRegistry } from "../src/creator-library-processing-output-registry.js";
import { createCreatorLibraryProcessingWorker } from "../src/creator-library-processing-worker.js";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";
import { verifyCreatorLibraryXfsProjectQuota } from "../src/creator-library-xfs-quota-preflight.js";

function required(env, key) {
  if (typeof env[key] !== "string" || !env[key].trim()) throw new Error(key + " is required.");
  return env[key].trim();
}

function configuration(env) {
  const databaseUrl = new URL(required(env, "CREATOR_LIBRARY_PROCESSING_DATABASE_URL"));
  if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
      !databaseUrl.username || !databaseUrl.password) {
    throw new Error("CREATOR_LIBRARY_PROCESSING_DATABASE_URL must be a credentialed PostgreSQL URL.");
  }
  const login = decodeURIComponent(databaseUrl.username).toLowerCase();
  if (["postgres", "service_role", "supabase_admin", "authenticator", "private_media_creator_library_worker"].includes(login)) {
    throw new Error("Use a dedicated processing database login, never an administrative or capability role.");
  }
  if (!["localhost", "127.0.0.1", "::1"].includes(databaseUrl.hostname) &&
      !["require", "verify-ca", "verify-full"].includes(databaseUrl.searchParams.get("sslmode"))) {
    throw new Error("Remote processing database connections must require TLS.");
  }
  const supabaseUrl = new URL(required(env, "SUPABASE_URL"));
  const localSupabase = supabaseUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(supabaseUrl.hostname);
  if (supabaseUrl.protocol !== "https:" && !localSupabase) throw new Error("Remote Supabase URLs must use HTTPS.");
  const projectRef = required(env, "SUPABASE_PROJECT_REF");
  if (!/^[a-z0-9][a-z0-9-]{4,62}$/.test(projectRef)) throw new Error("SUPABASE_PROJECT_REF is invalid.");
  const signingJwk = env.SUPABASE_CREATOR_LIBRARY_PROCESSING_STORAGE_WORKER_SIGNING_JWK || null;
  const legacyJwtSecret = env.SUPABASE_CREATOR_LIBRARY_PROCESSING_LEGACY_JWT_SECRET || null;
  if (Boolean(signingJwk) === Boolean(legacyJwtSecret)) {
    throw new Error("Configure exactly one processing Storage signing key.");
  }
  const workerSubject = required(env, "SUPABASE_CREATOR_LIBRARY_PROCESSING_STORAGE_WORKER_SUBJECT");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workerSubject)) {
    throw new Error("Processing Storage worker subject must be a UUID.");
  }
  const pollMs = env.CREATOR_LIBRARY_PROCESSING_POLL_MS === undefined ? 1500 : Number(env.CREATOR_LIBRARY_PROCESSING_POLL_MS);
  if (!Number.isInteger(pollMs) || pollMs < 250 || pollMs > 60_000) throw new Error("Processing poll interval must be between 250 and 60000 ms.");
  const workspaceRoot = required(env, "CREATOR_LIBRARY_PROCESSING_WORKSPACE");
  if (!isAbsolute(workspaceRoot)) throw new Error("CREATOR_LIBRARY_PROCESSING_WORKSPACE must be an absolute path on the dedicated quota-controlled volume.");
  const projectId = Number(required(env, "CREATOR_LIBRARY_XFS_PROJECT_ID"));
  const hardLimitBlocks = Number(required(env, "CREATOR_LIBRARY_XFS_HARD_LIMIT_BLOCKS"));
  if (!Number.isSafeInteger(projectId) || projectId < 1 || !Number.isSafeInteger(hardLimitBlocks) || hardLimitBlocks < 1) {
    throw new Error("CREATOR_LIBRARY_XFS_PROJECT_ID and CREATOR_LIBRARY_XFS_HARD_LIMIT_BLOCKS must be positive integers.");
  }
  return {
    databaseUrl: databaseUrl.toString(),
    supabaseUrl: supabaseUrl.origin,
    publishableKey: required(env, "SUPABASE_PUBLISHABLE_KEY"),
    projectRef, signingJwk, legacyJwtSecret, workerSubject, pollMs, workspaceRoot, projectId, hardLimitBlocks,
  };
}

async function verifyDatabaseRole(pool) {
  const result = await pool.query(`
    SELECT current_user AS login_name, role.rolsuper, role.rolinherit, role.rolbypassrls,
           pg_has_role(current_user, 'private_media_creator_library_worker', 'MEMBER') AS is_worker_member
    FROM pg_roles AS role
    WHERE role.rolname = current_user
  `);
  const row = result.rows[0];
  if (!row || row.rolsuper || row.rolinherit || row.rolbypassrls || !row.is_worker_member) {
    throw new Error("Processing database login must be NOINHERIT, NOSUPERUSER, NOBYPASSRLS and a member of private_media_creator_library_worker.");
  }
}

const config = configuration(process.env);
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 3,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 30_000,
  application_name: "creator-library-processing-worker",
});
let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

try {
  const workspace = await lstat(config.workspaceRoot).catch(() => null);
  if (!workspace || !workspace.isDirectory() || workspace.isSymbolicLink()) {
    throw new Error("Creator Library processing workspace must already exist as a real directory on the dedicated quota-controlled volume.");
  }
  await verifyCreatorLibraryXfsProjectQuota({
    workspaceRoot: config.workspaceRoot,
    projectId: config.projectId,
    hardLimitBlocks: config.hardLimitBlocks,
  });
  process.stdout.write("Creator Library XFS project hard quota verified.\\n");
  await verifyDatabaseRole(pool);
  const issueStorageToken = createCreatorLibraryProcessingStorageTokenIssuer({
    signingJwk: config.signingJwk,
    legacyJwtSecret: config.legacyJwtSecret,
    subject: config.workerSubject,
  });
  const downloadSource = createCreatorLibraryProcessingSourceDownloader({
    supabaseUrl: config.supabaseUrl,
    publishableKey: config.publishableKey,
    projectRef: config.projectRef,
    issueToken: issueStorageToken,
  });
  const sandboxSpawn = createDockerSandboxSpawn({
    image: required(process.env, "CREATOR_LIBRARY_SANDBOX_IMAGE"),
    dockerPath: process.env.CREATOR_LIBRARY_DOCKER_PATH || "/usr/bin/docker",
    clamAvDatabasePath: process.env.CREATOR_LIBRARY_CLAMAV_DATABASE_PATH || "/var/lib/clamav",
  });
  const malwareScanner = createClamAvMalwareScanner({
    spawnProcess: sandboxSpawn,
    binary: process.env.CREATOR_LIBRARY_CLAMSCAN_PATH || "clamscan",
    timeoutMs: 120_000,
  });
  const processor = createCreatorLibraryVideoProcessor({
    downloadSource,
    scanSource: ({ filePath, signal }) => malwareScanner.scan({ filePath, signal }),
    spawnProcess: sandboxSpawn,
    workspaceRoot: config.workspaceRoot,
  });
  const outputRegistry = createCreatorLibraryProcessingOutputRegistry({
    supabaseUrl: config.supabaseUrl,
    publishableKey: config.publishableKey,
    projectRef: config.projectRef,
    issueToken: issueStorageToken,
  });
  const repository = new PostgresCreatorLibraryVideoRepository({
      pool, gatewayRole: null, workerRole: "private_media_creator_library_worker",
    });
  const worker = createCreatorLibraryProcessingWorker({
    repository, processor, outputRegistry,
  });

  while (!stopping) {
    try {
      const result = await worker.runOnce();
      if (result.claimed) {
        process.stdout.write(JSON.stringify({
          event: result.completed ? "creator_library_job_completed" : "creator_library_job_failed",
          jobId: result.jobId,
          assetId: result.assetId,
          errorCode: result.errorCode,
        }) + "\n");
      } else {
        await new Promise(resolve => setTimeout(resolve, config.pollMs));
      }
    } catch {
      process.stderr.write("Creator Library processing worker iteration failed.\n");
      await new Promise(resolve => setTimeout(resolve, config.pollMs));
    }
  }
} finally {
  await pool.end();
}
