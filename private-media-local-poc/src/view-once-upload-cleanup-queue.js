function validDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("A valid cleanup queue timestamp is required.");
  return date.toISOString();
}

export class PostgresViewOnceUploadCleanupQueue {
  constructor({ pool, databaseRole = "private_media_cleanup_worker" }) {
    if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required.");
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
      if (began) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async enqueueExpired({ now, batchSize = 100 }) {
    const instant = validDate(now);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new TypeError("Cleanup enqueue batch size must be between 1 and 500.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT private_media.enqueue_expired_view_once_upload_cleanup($1::timestamptz, $2) AS enqueued",
        [instant, batchSize],
      );
      return result.rows[0]?.enqueued ?? 0;
    });
  }

  async claimNext({ now, leaseMs = 90_000 }) {
    const instant = validDate(now);
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT * FROM private_media.claim_view_once_upload_cleanup($1::timestamptz, $2)",
        [instant, leaseMs],
      );
      return result.rows[0] || null;
    });
  }

  async heartbeat({ jobId, leaseToken, now, leaseMs = 90_000 }) {
    const instant = validDate(now);
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT private_media.heartbeat_view_once_upload_cleanup($1, $2, $3::timestamptz, $4) AS leased_until",
        [jobId, leaseToken, instant, leaseMs],
      );
      return result.rows[0]?.leased_until || null;
    });
  }

  async complete({ jobId, leaseToken, now }) {
    const instant = validDate(now);
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT private_media.complete_view_once_upload_cleanup($1, $2, $3::timestamptz) AS completed",
        [jobId, leaseToken, instant],
      );
      return result.rows[0]?.completed === true;
    });
  }

  async fail({ jobId, leaseToken, now, errorCode }) {
    const instant = validDate(now);
    if (typeof errorCode !== "string" || !/^[a-z0-9_]{1,64}$/.test(errorCode)) {
      throw new TypeError("A normalized cleanup error code is required.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT private_media.fail_view_once_upload_cleanup($1, $2, $3::timestamptz, $4) AS state",
        [jobId, leaseToken, instant, errorCode],
      );
      return result.rows[0]?.state || null;
    });
  }
}
