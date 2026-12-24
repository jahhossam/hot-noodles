import { randomUUID } from "node:crypto";

function validDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("A valid queue timestamp is required.");
  return date.toISOString();
}

export class PostgresViewOnceJobQueue {
  constructor({ pool, databaseRole = "private_media_worker" }) {
    if (!pool || typeof pool.connect !== "function") {
      throw new TypeError("A pg-compatible pool with connect() is required.");
    }
    if (databaseRole !== null && !/^[a-z_][a-z0-9_]*$/.test(databaseRole)) {
      throw new TypeError("databaseRole must be a simple lowercase PostgreSQL role name.");
    }
    this.pool = pool;
    this.databaseRole = databaseRole;
  }

  async #transaction(operation) {
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

  // Called by the trusted gateway as part of the upload-finalization transaction.
  // The unique upload_session_id makes retries idempotent.
  static async enqueueInTransaction(client, { jobId = randomUUID(), uploadSessionId, now }) {
    const instant = validDate(now);
    if (!/^[0-9a-f-]{36}$/i.test(jobId) || !/^[0-9a-f-]{36}$/i.test(uploadSessionId || "")) {
      throw new Error("Valid job and upload-session UUIDs are required.");
    }
    const result = await client.query(
      `INSERT INTO private_media.view_once_processing_jobs
        (id, upload_session_id, state, attempts, available_at, created_at, updated_at)
       VALUES ($1, $2, 'queued', 0, $3, $3, $3)
       ON CONFLICT DO NOTHING`,
      [jobId, uploadSessionId, instant],
    );
    // The gateway intentionally has INSERT-only access to the queue. Avoid a conflict target: PostgreSQL requires SELECT privilege on arbiter columns
    // even for DO NOTHING. A target-free DO NOTHING preserves INSERT-only access.
    return result.rowCount === 1
      ? { id: jobId, upload_session_id: uploadSessionId, state: "queued", attempts: 0, available_at: instant }
      : { duplicate: true, upload_session_id: uploadSessionId };
  }

  async claimNext({ workerId, now, leaseMs = 90_000 }) {
    const instant = validDate(now);
    if (typeof workerId !== "string" || !/^[a-zA-Z0-9._:-]{1,80}$/.test(workerId) ||
        !Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 10 * 60_000) {
      throw new Error("Worker identity or bounded processing lease is invalid.");
    }
    const leaseToken = randomUUID();
    return this.#transaction(async client => {
      const result = await client.query(
        `WITH exhausted AS (
           UPDATE private_media.view_once_processing_jobs
           SET state = 'dead', lease_token = NULL, leased_until = NULL,
               last_error_code = COALESCE(last_error_code, 'lease_exhausted'), updated_at = $1
           WHERE state = 'processing' AND leased_until <= $1 AND attempts >= max_attempts
           RETURNING id
         ), candidate AS (
           SELECT id FROM private_media.view_once_processing_jobs
           WHERE attempts < max_attempts AND
             ((state = 'queued' AND available_at <= $1)
              OR (state = 'processing' AND leased_until <= $1))
           ORDER BY available_at, created_at
           LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE private_media.view_once_processing_jobs job
         SET state = 'processing', attempts = job.attempts + 1,
             lease_token = $2, leased_until = $1::timestamptz + ($3 * interval '1 millisecond'),
             heartbeat_at = $1, updated_at = $1
         FROM candidate
         WHERE job.id = candidate.id AND job.attempts < job.max_attempts
         RETURNING job.id, job.upload_session_id, job.attempts, job.max_attempts,
                   job.lease_token, job.leased_until`,
        [instant, leaseToken, leaseMs],
      );
      return result.rows[0] || null;
    });
  }

  async heartbeat({ jobId, leaseToken, now, leaseMs = 90_000 }) {
    const instant = validDate(now);
    if (!Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 10 * 60_000) {
      throw new Error("Heartbeat lease duration is invalid.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_processing_jobs
         SET heartbeat_at = $3, leased_until = $3::timestamptz + ($4 * interval '1 millisecond'),
             updated_at = $3
         WHERE id = $1 AND state = 'processing' AND lease_token = $2
           AND leased_until > $3
         RETURNING id, leased_until`,
        [jobId, leaseToken, instant, leaseMs],
      );
      return result.rows[0] || null;
    });
  }

  async complete({ jobId, leaseToken, now }) {
    const instant = validDate(now);
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_processing_jobs
         SET state = 'completed', lease_token = NULL, leased_until = NULL,
             completed_at = $3, updated_at = $3
         WHERE id = $1 AND state = 'processing' AND lease_token = $2
           AND leased_until > $3
         RETURNING id, state, completed_at`,
        [jobId, leaseToken, instant],
      );
      return result.rows[0] || null;
    });
  }

  async fail({ jobId, leaseToken, now, errorCode }) {
    const instant = validDate(now);
    if (typeof errorCode !== "string" || !/^[a-z0-9_]{1,64}$/.test(errorCode)) {
      throw new Error("A normalized non-sensitive error code is required.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_processing_jobs
         SET state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
             available_at = CASE WHEN attempts >= max_attempts THEN available_at
               ELSE $3::timestamptz + LEAST(300, power(2, GREATEST(attempts - 1, 0))) * interval '1 second' END,
             lease_token = NULL, leased_until = NULL, last_error_code = $4, updated_at = $3
         WHERE id = $1 AND state = 'processing' AND lease_token = $2
           AND leased_until > $3
         RETURNING id, state, attempts, available_at, last_error_code`,
        [jobId, leaseToken, instant, errorCode],
      );
      return result.rows[0] || null;
    });
  }
}
