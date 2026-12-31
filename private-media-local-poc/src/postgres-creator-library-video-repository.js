import { randomUUID } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MIME = /^video\/(mp4|quicktime|webm)$/i;
const iso = value => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("A valid timestamp is required.");
  return date.toISOString();
};
const uploadFromRow = row => row && ({
  id: row.id, creatorId: row.creator_id, createdBy: row.created_by,
  stagingBucket: row.staging_bucket, stagingObjectKey: row.staging_object_key,
  expectedContentType: row.expected_content_type, expectedSizeBytes: Number(row.expected_size_bytes),
  expectedSha256: row.expected_sha256, uploadedSha256: row.uploaded_sha256 ?? null,
  state: row.state, expiresAt: iso(row.expires_at),
  failureCode: row.failure_code, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  uploadedAt: row.uploaded_at ? iso(row.uploaded_at) : null,
  processedAt: row.processed_at ? iso(row.processed_at) : null,
});
const jobFromRow = row => row && ({
  id: row.id, uploadSessionId: row.upload_session_id, state: row.state,
  attempts: row.attempts, maxAttempts: row.max_attempts, availableAt: iso(row.available_at),
  leaseToken: row.lease_token, leasedUntil: row.leased_until ? iso(row.leased_until) : null,
  heartbeatAt: row.heartbeat_at ? iso(row.heartbeat_at) : null,
  lastErrorCode: row.last_error_code, completedAt: row.completed_at ? iso(row.completed_at) : null,
});
const cleanupFromRow = row => row && ({
  id: row.id, uploadSessionId: row.upload_session_id, creatorId: row.creator_id,
  stagingBucket: row.staging_bucket, stagingObjectKey: row.staging_object_key,
  state: row.state, attempts: row.attempts, maxAttempts: row.max_attempts,
  availableAt: iso(row.available_at), leaseToken: row.lease_token,
  leasedUntil: row.leased_until ? iso(row.leased_until) : null,
  heartbeatAt: row.heartbeat_at ? iso(row.heartbeat_at) : null,
  lastErrorCode: row.last_error_code,
  completedAt: row.completed_at ? iso(row.completed_at) : null,
});
const CLEANUP_COLUMNS = "id, upload_session_id, creator_id, staging_bucket, staging_object_key, state, attempts, max_attempts, available_at, lease_token, leased_until, heartbeat_at, last_error_code, completed_at";
const UPLOAD_COLUMNS = "id, creator_id, created_by, staging_bucket, staging_object_key, expected_content_type, expected_size_bytes, expected_sha256, uploaded_sha256, state, expires_at, failure_code, created_at, updated_at, uploaded_at, processed_at";
const JOB_COLUMNS = "id, upload_session_id, state, attempts, max_attempts, available_at, lease_token, leased_until, heartbeat_at, last_error_code, completed_at";

/** Durable Creator Library upload and processing state. It never writes Storage objects itself. */
export class PostgresCreatorLibraryVideoRepository {
  constructor({ pool, gatewayRole = "private_media_gateway", workerRole = "private_media_creator_library_worker", maxUploadBytes = 300 * 1024 * 1024 }) {
    if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
      throw new TypeError("A pg-compatible pool with connect() and query() is required.");
    }
    for (const role of [gatewayRole, workerRole]) {
      if (role !== null && !/^[a-z_][a-z0-9_]*$/.test(role)) throw new TypeError("Database role must be a simple lowercase PostgreSQL role name.");
    }
    if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) throw new TypeError("maxUploadBytes must be a positive safe integer.");
    this.pool = pool;
    this.gatewayRole = gatewayRole;
    this.workerRole = workerRole;
    this.maxUploadBytes = maxUploadBytes;
  }

  async #tx(role, operation) {
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (role) await client.query(`SET LOCAL ROLE "${role}"`);
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (began) { try { await client.query("ROLLBACK"); } catch {} }
      throw error;
    } finally { client.release(); }
  }

  async createUploadSession({ id = randomUUID(), creatorId, createdBy, contentType, sizeBytes, sha256 = null, expiresAt, now = new Date().toISOString() }) {
    const created = iso(now), expires = iso(expiresAt);
    if (!UUID.test(id) || !UUID.test(creatorId || "") || !UUID.test(createdBy || "") ||
        creatorId !== createdBy || !MIME.test(contentType || "") ||
        !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > this.maxUploadBytes ||
        (sha256 !== null && !SHA256.test(sha256)) || new Date(expires).getTime() <= new Date(created).getTime()) {
      throw new TypeError("Creator-owned video upload details are incomplete or invalid.");
    }
    const objectKey = `${creatorId}/${id}/source`;
    return this.#tx(this.gatewayRole, async client => {
      const result = await client.query(
        `INSERT INTO private_media.creator_library_upload_sessions
          (id, creator_id, created_by, staging_object_key, expected_content_type,
           expected_size_bytes, expected_sha256, expires_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         RETURNING ${UPLOAD_COLUMNS}`,
        [id, creatorId, createdBy, objectKey, contentType.toLowerCase(), sizeBytes, sha256?.toLowerCase() ?? null, expires, created],
      );
      return uploadFromRow(result.rows[0]);
    });
  }

  async getUploadSession({ uploadId, creatorId, now = new Date().toISOString() }) {
    if (!UUID.test(uploadId || "") || !UUID.test(creatorId || "")) throw new TypeError("Valid upload and creator IDs are required.");
    const at = iso(now);
    return this.#tx(this.gatewayRole, async client => {
      const result = await client.query(
        `SELECT ${UPLOAD_COLUMNS} FROM private_media.creator_library_upload_sessions
         WHERE id = $1 AND creator_id = $2 AND expires_at > $3`,
        [uploadId, creatorId, at],
      );
      return uploadFromRow(result.rows[0]);
    });
  }

  async markUploadComplete({ uploadId, creatorId, uploadedAt = new Date().toISOString(), actualSizeBytes, actualSha256 }) {
    const at = iso(uploadedAt);
    if (!UUID.test(uploadId || "") || !UUID.test(creatorId || "") ||
        !Number.isSafeInteger(actualSizeBytes) || actualSizeBytes < 1 || !SHA256.test(actualSha256 || "")) {
      throw new TypeError("Completed upload verification metadata is invalid.");
    }
    return this.#tx(this.gatewayRole, async client => {
      const result = await client.query(
        `UPDATE private_media.creator_library_upload_sessions
         SET state = 'uploaded', uploaded_sha256 = $5, uploaded_at = $3, updated_at = $3
         WHERE id = $1 AND creator_id = $2 AND state IN ('created','uploading')
           AND expires_at > $3 AND expected_size_bytes = $4
           AND (expected_sha256 IS NULL OR expected_sha256 = $5)
         RETURNING ${UPLOAD_COLUMNS}`,
        [uploadId, creatorId, at, actualSizeBytes, actualSha256.toLowerCase()],
      );
      return uploadFromRow(result.rows[0]);
    });
  }

  async enqueueProcessing({ uploadId, creatorId, jobId = randomUUID(), now = new Date().toISOString(), maxAttempts = 5 }) {
    const at = iso(now);
    if (!UUID.test(uploadId || "") || !UUID.test(creatorId || "") || !UUID.test(jobId) ||
        !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new TypeError("Processing queue request is invalid.");
    return this.#tx(this.gatewayRole, async client => {
      const updated = await client.query(
        `UPDATE private_media.creator_library_upload_sessions
         SET state = 'processing', updated_at = $3
         WHERE id = $1 AND creator_id = $2 AND state = 'uploaded'
         RETURNING ${UPLOAD_COLUMNS}`,
        [uploadId, creatorId, at],
      );
      if (!updated.rows[0]) return null;
      const job = await client.query(
        `INSERT INTO private_media.creator_library_processing_jobs
          (id, upload_session_id, state, attempts, max_attempts, available_at, created_at, updated_at)
         VALUES ($1,$2,'queued',0,$3,$4,$4,$4)`,
        [jobId, uploadId, maxAttempts, at],
      );
      if (job.rowCount !== 1) throw new Error("Processing job was not created.");
      const queuedJob = jobFromRow({
        id: jobId, upload_session_id: uploadId, state: "queued", attempts: 0,
        max_attempts: maxAttempts, available_at: at, lease_token: null,
        leased_until: null, heartbeat_at: null, last_error_code: null, completed_at: null,
      });
      return { upload: uploadFromRow(updated.rows[0]), job: queuedJob };
    });
  }

  async claimNextProcessingJob({ now = new Date().toISOString(), leaseMs = 120_000 }) {
    const at = iso(now);
    if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 900_000) throw new TypeError("Worker lease duration is outside the permitted range.");
    return this.#tx(this.workerRole, async client => {
      const selected = await client.query(
        `SELECT ${JOB_COLUMNS} FROM private_media.creator_library_processing_jobs
         WHERE (state = 'queued' AND available_at <= $1)
            OR (state = 'processing' AND leased_until <= $1)
         ORDER BY available_at, created_at
         LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [at],
      );
      const row = selected.rows[0];
      if (!row) return null;
      if (row.state === "processing" && row.attempts >= row.max_attempts) {
        const dead = await client.query(
          `UPDATE private_media.creator_library_processing_jobs
           SET state = 'dead', lease_token = NULL, leased_until = NULL,
               heartbeat_at = NULL, last_error_code = 'lease_exhausted', updated_at = $2
           WHERE id = $1 RETURNING ${JOB_COLUMNS}`,
          [row.id, at],
        );
        await client.query(
          `UPDATE private_media.creator_library_upload_sessions
           SET state = 'rejected', failure_code = 'lease_exhausted', updated_at = $2
           WHERE id = $1 AND state = 'processing'`,
          [row.upload_session_id, at],
        );
        return jobFromRow(dead.rows[0]);
      }
      const leaseToken = randomUUID();
      const updated = await client.query(
        `UPDATE private_media.creator_library_processing_jobs
         SET state = 'processing', attempts = attempts + 1, lease_token = $2,
             leased_until = $3, heartbeat_at = $1, updated_at = $1
         WHERE id = $4
         RETURNING ${JOB_COLUMNS}`,
        [at, leaseToken, new Date(new Date(at).getTime() + leaseMs).toISOString(), row.id],
      );
      return jobFromRow(updated.rows[0]);
    });
  }

  async loadProcessingInput({ uploadSessionId, jobId, leaseToken, now = new Date().toISOString() }) {
    const at = iso(now);
    if (!UUID.test(uploadSessionId || "") || !UUID.test(jobId || "") || !UUID.test(leaseToken || "")) {
      throw new TypeError("A valid upload session and active processing lease are required.");
    }
    return this.#tx(this.workerRole, async client => {
      const result = await client.query(
        `SELECT session.id, session.creator_id, session.staging_bucket,
                session.staging_object_key, session.expected_content_type,
                session.expected_size_bytes, session.uploaded_sha256,
                session.state, session.expires_at
         FROM private_media.creator_library_upload_sessions AS session
         JOIN private_media.creator_library_processing_jobs AS job
           ON job.upload_session_id = session.id
         WHERE session.id = $1 AND job.id = $2 AND job.lease_token = $3
           AND job.state = 'processing' AND job.leased_until > $4
           AND session.state = 'processing'
         LIMIT 1`,
        [uploadSessionId, jobId, leaseToken, at],
      );
      const row = result.rows[0];
      if (!row || !SHA256.test(row.uploaded_sha256 || "") ||
          row.staging_bucket !== "creator-library-staging" ||
          row.staging_object_key !== row.creator_id + "/" + row.id + "/source" ||
          !Number.isSafeInteger(Number(row.expected_size_bytes)) ||
          Number(row.expected_size_bytes) < 1 || !MIME.test(row.expected_content_type || "")) return null;
      return {
        sessionId: row.id,
        creatorId: row.creator_id,
        state: row.state,
        stagingBucket: row.staging_bucket,
        stagingObjectKey: row.staging_object_key,
        contentType: row.expected_content_type,
        expectedSizeBytes: Number(row.expected_size_bytes),
        expectedSha256: row.uploaded_sha256,
        expiresAt: iso(row.expires_at),
      };
    });
  }

  async heartbeatProcessingJob({ jobId, leaseToken, now = new Date().toISOString(), leaseMs = 120_000 }) {
    const at = iso(now);
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") ||
        !Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 900_000) throw new TypeError("Processing lease heartbeat is invalid.");
    return this.#tx(this.workerRole, async client => {
      const result = await client.query(
        `UPDATE private_media.creator_library_processing_jobs
         SET leased_until = $4, heartbeat_at = $3, updated_at = $3
         WHERE id = $1 AND lease_token = $2 AND state = 'processing' AND leased_until > $3
         RETURNING ${JOB_COLUMNS}`,
        [jobId, leaseToken, at, new Date(new Date(at).getTime() + leaseMs).toISOString()],
      );
      return jobFromRow(result.rows[0]) ?? null;
    });
  }

  async failProcessingJob({ jobId, leaseToken, errorCode, now = new Date().toISOString(), retryDelayMs = 30_000 }) {
    const at = iso(now);
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") ||
        typeof errorCode !== "string" || !/^[a-z0-9_]{1,100}$/i.test(errorCode) ||
        !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 86_400_000) throw new TypeError("Processing failure details are invalid.");
    return this.#tx(this.workerRole, async client => {
      const result = await client.query(
        `UPDATE private_media.creator_library_processing_jobs
         SET state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
             available_at = $3, lease_token = NULL, leased_until = NULL,
             heartbeat_at = NULL, last_error_code = $4, updated_at = $3
         WHERE id = $1 AND lease_token = $2 AND state = 'processing' AND leased_until > $3
         RETURNING ${JOB_COLUMNS}`,
        [jobId, leaseToken, new Date(new Date(at).getTime() + retryDelayMs).toISOString(), errorCode],
      );
      const job = jobFromRow(result.rows[0]);
      if (job?.state === "dead") {
        await client.query(
          `UPDATE private_media.creator_library_upload_sessions
           SET state = 'rejected', failure_code = $2, updated_at = $3
           WHERE id = (SELECT upload_session_id
             FROM private_media.creator_library_processing_jobs WHERE id = $1)
             AND state = 'processing'`,
          [jobId, errorCode, at],
        );
      }
      return job;
    });
  }

  async completeProcessingJob({ jobId, leaseToken, asset, now = new Date().toISOString() }) {
    const at = iso(now);
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") || !asset ||
        !UUID.test(asset.id || "") || !UUID.test(asset.videoMediaId || "") ||
        (asset.posterMediaId !== null && asset.posterMediaId !== undefined && !UUID.test(asset.posterMediaId)) ||
        typeof asset.title !== "string" || !asset.title.trim() || asset.title.trim().length > 120 ||
        typeof asset.description !== "string" || asset.description.length > 3000 ||
        !Number.isFinite(asset.durationSeconds) || asset.durationSeconds <= 0) throw new TypeError("Processed Creator Library asset metadata is invalid.");
    return this.#tx(this.workerRole, async client => {
      const locked = await client.query(
        `SELECT job.id, job.upload_session_id, session.creator_id
         FROM private_media.creator_library_processing_jobs job
         JOIN private_media.creator_library_upload_sessions session ON session.id = job.upload_session_id
         WHERE job.id = $1 AND job.lease_token = $2 AND job.state = 'processing'
           AND job.leased_until > $3 AND session.state = 'processing'
         FOR UPDATE OF job, session`,
        [jobId, leaseToken, at],
      );
      const source = locked.rows[0];
      if (!source) return null;
      const inserted = await client.query(
        `INSERT INTO private_media.creator_library_assets
          (id, creator_id, upload_session_id, video_media_id, poster_media_id,
           title, description, duration_seconds, lifecycle, moderation_status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft','pending',$9,$9)`,
        [asset.id, source.creator_id, source.upload_session_id, asset.videoMediaId,
          asset.posterMediaId ?? null, asset.title.trim(), asset.description, asset.durationSeconds, at],
      );
      if (inserted.rowCount !== 1) throw new Error("Creator Library draft asset was not registered.");
      const registeredAsset = {
        id: asset.id, creator_id: source.creator_id, upload_session_id: source.upload_session_id,
        video_media_id: asset.videoMediaId, poster_media_id: asset.posterMediaId ?? null,
        title: asset.title.trim(), description: asset.description, duration_seconds: asset.durationSeconds,
        lifecycle: "draft", moderation_status: "pending", created_at: at,
      };
      const session = await client.query(
        `UPDATE private_media.creator_library_upload_sessions
         SET state = 'processed', processed_at = $2, updated_at = $2
         WHERE id = $1 AND state = 'processing' RETURNING id`,
        [source.upload_session_id, at],
      );
      if (session.rowCount !== 1) throw new Error("Upload session processing fence was lost.");
      const job = await client.query(
        `UPDATE private_media.creator_library_processing_jobs
         SET state = 'completed', lease_token = NULL, leased_until = NULL,
             heartbeat_at = NULL, completed_at = $3, updated_at = $3
         WHERE id = $1 AND lease_token = $2 AND state = 'processing' AND leased_until > $3
         RETURNING ${JOB_COLUMNS}`,
        [jobId, leaseToken, at],
      );
      if (job.rowCount !== 1) throw new Error("Processing job lease fence was lost.");
      return { asset: registeredAsset, job: jobFromRow(job.rows[0]) };
    });
  }
  async cancelUploadSession({ uploadId, creatorId, now = new Date().toISOString() }) {
    const at = iso(now);
    if (!UUID.test(uploadId || "") || !UUID.test(creatorId || "")) {
      throw new TypeError("Valid upload and creator IDs are required.");
    }
    return this.#tx(this.gatewayRole, async client => {
      const changed = await client.query(
        `UPDATE private_media.creator_library_upload_sessions
         SET state = 'cancelled', updated_at = $3
         WHERE id = $1 AND creator_id = $2
           AND state IN ('created', 'uploading', 'uploaded')
           AND expires_at > $3
         RETURNING id, creator_id, staging_bucket, staging_object_key, state`,
        [uploadId, creatorId, at],
      );
      let session = changed.rows[0] ?? null;
      if (!session) {
        const expired = await client.query(
          `UPDATE private_media.creator_library_upload_sessions
           SET state = 'expired', updated_at = $3
           WHERE id = $1 AND creator_id = $2
             AND state IN ('created', 'uploading', 'uploaded')
             AND expires_at <= $3
           RETURNING id, creator_id, staging_bucket, staging_object_key, state`,
          [uploadId, creatorId, at],
        );
        session = expired.rows[0] ?? null;
      }
      if (!session) {
        const existing = await client.query(
          `SELECT id, creator_id, staging_bucket, staging_object_key, state
           FROM private_media.creator_library_upload_sessions
           WHERE id = $1 AND creator_id = $2`,
          [uploadId, creatorId],
        );
        session = existing.rows[0] ?? null;
      }
      if (!session) return null;
      if (!["cancelled", "expired"].includes(session.state)) {
        return { uploadState: session.state, cleanupJob: null };
      }
      await client.query(
        `INSERT INTO private_media.creator_library_upload_cleanup_jobs
          (upload_session_id, creator_id, staging_bucket, staging_object_key, state, attempts, available_at)
         VALUES ($1,$2,$3,$4,'queued',0,$5)
         ON CONFLICT (upload_session_id) DO NOTHING`,
        [session.id, session.creator_id, session.staging_bucket, session.staging_object_key, at],
      );
      const queued = await client.query(
        `SELECT ${CLEANUP_COLUMNS}
         FROM private_media.creator_library_upload_cleanup_jobs
         WHERE upload_session_id = $1`,
        [session.id],
      );
      return { uploadState: session.state, cleanupJob: cleanupFromRow(queued.rows[0]) ?? null };
    });
  }

  async expireUploadSessions({ now = new Date().toISOString(), batchSize = 100 }) {
    const at = iso(now);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new TypeError("Expiry batch size must be between 1 and 500.");
    }
    return this.#tx(this.gatewayRole, async client => {
      const result = await client.query(
        `WITH candidates AS (
           SELECT id FROM private_media.creator_library_upload_sessions
           WHERE state IN ('created', 'uploading', 'uploaded') AND expires_at <= $1
           ORDER BY expires_at, created_at
           FOR UPDATE SKIP LOCKED
           LIMIT $2
         ),
         expired AS (
           UPDATE private_media.creator_library_upload_sessions AS s
           SET state = 'expired', updated_at = $1
           FROM candidates AS c
           WHERE s.id = c.id
           RETURNING s.id, s.creator_id, s.staging_bucket, s.staging_object_key
         )
         INSERT INTO private_media.creator_library_upload_cleanup_jobs
           (upload_session_id, creator_id, staging_bucket, staging_object_key, state, attempts, available_at)
         SELECT id, creator_id, staging_bucket, staging_object_key, 'queued', 0, $1
         FROM expired
         ON CONFLICT (upload_session_id) DO NOTHING
         RETURNING id`,
        [at, batchSize],
      );
      return { queued: result.rowCount ?? result.rows.length };
    });
  }

  async claimNextCleanupJob({ now = new Date().toISOString(), leaseMs = 60_000 }) {
    const at = iso(now);
    if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 300_000) {
      throw new TypeError("Cleanup lease duration is outside the permitted range.");
    }
    return this.#tx("private_media_creator_library_cleanup_worker", async client => {
      const selected = await client.query(
        `SELECT ${CLEANUP_COLUMNS}
         FROM private_media.creator_library_upload_cleanup_jobs
         WHERE (state = 'queued' AND available_at <= $1)
            OR (state = 'processing' AND leased_until <= $1)
         ORDER BY available_at, created_at
         LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [at],
      );
      const row = selected.rows[0];
      if (!row) return null;
      if (row.state === "processing" && row.attempts >= row.max_attempts) {
        const dead = await client.query(
          `UPDATE private_media.creator_library_upload_cleanup_jobs
           SET state = 'dead', lease_token = NULL, leased_until = NULL,
               heartbeat_at = NULL, last_error_code = 'lease_exhausted', updated_at = $2
           WHERE id = $1 RETURNING ${CLEANUP_COLUMNS}`,
          [row.id, at],
        );
        return cleanupFromRow(dead.rows[0]);
      }
      const leaseToken = randomUUID();
      const updated = await client.query(
        `UPDATE private_media.creator_library_upload_cleanup_jobs
         SET state = 'processing', attempts = attempts + 1, lease_token = $2,
             leased_until = $3, heartbeat_at = $1, updated_at = $1
         WHERE id = $4 RETURNING ${CLEANUP_COLUMNS}`,
        [at, leaseToken, new Date(new Date(at).getTime() + leaseMs).toISOString(), row.id],
      );
      return cleanupFromRow(updated.rows[0]);
    });
  }

  async completeCleanupJob({ jobId, leaseToken, now = new Date().toISOString() }) {
    const at = iso(now);
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "")) {
      throw new TypeError("Cleanup job and lease IDs are required.");
    }
    return this.#tx("private_media_creator_library_cleanup_worker", async client => {
      const result = await client.query(
        `UPDATE private_media.creator_library_upload_cleanup_jobs
         SET state = 'completed', lease_token = NULL, leased_until = NULL,
             heartbeat_at = NULL, completed_at = $3, updated_at = $3
         WHERE id = $1 AND lease_token = $2 AND state = 'processing'
           AND leased_until > $3
         RETURNING ${CLEANUP_COLUMNS}`,
        [jobId, leaseToken, at],
      );
      return cleanupFromRow(result.rows[0]) ?? null;
    });
  }

  async failCleanupJob({ jobId, leaseToken, errorCode, now = new Date().toISOString(), retryDelayMs = 30_000 }) {
    const at = iso(now);
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") ||
        typeof errorCode !== "string" || !/^[a-z0-9_]{1,100}$/i.test(errorCode) ||
        !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 86_400_000) {
      throw new TypeError("Cleanup failure details are invalid.");
    }
    return this.#tx("private_media_creator_library_cleanup_worker", async client => {
      const result = await client.query(
        `UPDATE private_media.creator_library_upload_cleanup_jobs
         SET state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
             available_at = $3, lease_token = NULL, leased_until = NULL,
             heartbeat_at = NULL, last_error_code = $4, updated_at = $3
         WHERE id = $1 AND lease_token = $2 AND state = 'processing'
           AND leased_until > $5
         RETURNING ${CLEANUP_COLUMNS}`,
        [jobId, leaseToken, new Date(new Date(at).getTime() + retryDelayMs).toISOString(), errorCode, at],
      );
      return cleanupFromRow(result.rows[0]) ?? null;
    });
  }

}
