import { randomUUID } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA = /^[a-f0-9]{64}$/i;
const PROFILE = "hn-view-once-v1";

class LeaseFenceLost extends Error {}

class ValidatorDatabase {
  constructor({ pool, databaseRole = "private_media_validator" }) {
    if (!pool?.connect) throw new TypeError("A pg-compatible pool is required.");
    if (databaseRole !== null && !/^[a-z_][a-z0-9_]*$/.test(databaseRole)) throw new TypeError("Invalid validator database role.");
    this.pool = pool;
    this.databaseRole = databaseRole;
  }
  async transaction(fn) {
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (began) try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }
}

export class PostgresViewOnceValidationQueue extends ValidatorDatabase {
  async claimNext({ workerId, leaseMs = 90_000 }) {
    if (typeof workerId !== "string" || !/^[a-zA-Z0-9._:-]{1,80}$/.test(workerId) ||
        !Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 600_000) {
      throw new Error("Validation worker identity or lease is invalid.");
    }
    const token = randomUUID();
    return this.transaction(async client => {
      const result = await client.query(
        `WITH exhausted AS (
           UPDATE private_media.view_once_validation_jobs
           SET state='dead', lease_token=NULL, leased_until=NULL,
               last_error_code=COALESCE(last_error_code,'lease_exhausted'), updated_at=statement_timestamp()
           WHERE state='processing' AND leased_until <= statement_timestamp() AND attempts >= max_attempts
           RETURNING id
         ), candidate AS (
           SELECT id FROM private_media.view_once_validation_jobs
           WHERE attempts < max_attempts AND
             ((state='queued' AND available_at <= statement_timestamp()) OR
              (state='processing' AND leased_until <= statement_timestamp()))
           ORDER BY available_at, created_at
           LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE private_media.view_once_validation_jobs j
         SET state='processing', attempts=j.attempts+1, lease_token=$1,
             leased_until=statement_timestamp()+($2 * interval '1 millisecond'),
             updated_at=statement_timestamp()
         FROM candidate WHERE j.id=candidate.id
         RETURNING j.id,j.upload_session_id,j.attempts,j.max_attempts,j.lease_token,j.leased_until`,
        [token, leaseMs],
      );
      return result.rows[0] || null;
    });
  }

  async heartbeat({ jobId, leaseToken, leaseMs = 90_000 }) {
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") ||
        !Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 600_000) throw new Error("Invalid validation heartbeat.");
    return this.transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_validation_jobs
         SET leased_until=statement_timestamp()+($3 * interval '1 millisecond'),
             updated_at=statement_timestamp()
         WHERE id=$1 AND state='processing' AND lease_token=$2 AND leased_until>statement_timestamp()
         RETURNING id,leased_until`,
        [jobId, leaseToken, leaseMs],
      );
      return result.rows[0] || null;
    });
  }

  async fail({ jobId, leaseToken, errorCode }) {
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") ||
        typeof errorCode !== "string" || !/^[a-z0-9_]{1,64}$/.test(errorCode)) throw new Error("Invalid validation failure report.");
    return this.transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_validation_jobs
         SET state=CASE WHEN attempts>=max_attempts THEN 'dead' ELSE 'queued' END,
             available_at=CASE WHEN attempts>=max_attempts THEN available_at ELSE
               statement_timestamp()+LEAST(300,power(2,GREATEST(attempts-1,0)))*interval '1 second' END,
             lease_token=NULL,leased_until=NULL,last_error_code=$3,updated_at=statement_timestamp()
         WHERE id=$1 AND state='processing' AND lease_token=$2 AND leased_until>statement_timestamp()
         RETURNING id,state`,
        [jobId, leaseToken, errorCode],
      );
      return result.rows[0] || null;
    });
  }
}

export class PostgresViewOnceValidationRepository extends ValidatorDatabase {
  async loadValidationInput({ uploadSessionId }) {
    if (!UUID.test(uploadSessionId || "")) throw new Error("Invalid upload session ID.");
    return this.transaction(async client => {
      const result = await client.query(
        `SELECT id,owner_id,state,expires_at,rights_attested_at,rights_attested_by,
                processed_object_key,poster_object_key,processed_size,processed_sha256,
                poster_size,poster_sha256,processed_duration_ms
         FROM private_media.view_once_upload_sessions
         WHERE id=$1 AND state='processed'
           AND rights_attested_at IS NOT NULL AND rights_attested_by=owner_id
           AND expires_at>statement_timestamp()
           AND EXISTS (SELECT 1 FROM private_media.view_once_validation_jobs j
             WHERE j.upload_session_id=view_once_upload_sessions.id AND j.state='processing')`,
        [uploadSessionId],
      );
      const row = result.rows[0];
      return row ? {
        sessionId: row.id, ownerId: row.owner_id, state: row.state,
        expiresAt: new Date(row.expires_at).toISOString(),
        rightsAttestedAt: new Date(row.rights_attested_at).toISOString(),
        rightsAttestedBy: row.rights_attested_by,
        renditionKey: row.processed_object_key, posterKey: row.poster_object_key,
        renditionSize: Number(row.processed_size), renditionSha256: row.processed_sha256,
        posterSize: Number(row.poster_size), posterSha256: row.poster_sha256,
        durationMs: Number(row.processed_duration_ms),
      } : null;
    });
  }

  async completeValidationJob({ jobId, leaseToken, uploadSessionId, profile, manifestSha256 }) {
    if (!UUID.test(jobId || "") || !UUID.test(leaseToken || "") || !UUID.test(uploadSessionId || "") ||
        profile !== PROFILE || !SHA.test(manifestSha256 || "")) throw new Error("Validation evidence or lease metadata is invalid.");
    try {
      return await this.transaction(async client => {
        const lock = await client.query(
          `SELECT id FROM private_media.view_once_validation_jobs
           WHERE id=$1 AND upload_session_id=$2 AND state='processing'
             AND lease_token=$3 AND leased_until>statement_timestamp() FOR UPDATE`,
          [jobId, uploadSessionId, leaseToken],
        );
        if (!lock.rows[0]) throw new LeaseFenceLost();
        const updated = await client.query(
          `UPDATE private_media.view_once_upload_sessions
           SET state='validated',validated_at=statement_timestamp(),
               validation_profile=$3,validation_manifest_sha256=$4,
               validation_job_id=$2,validation_lease_token=$5,updated_at=statement_timestamp()
           WHERE id=$1 AND state='processed' AND expires_at>statement_timestamp()
           RETURNING id`,
          [uploadSessionId, jobId, profile, manifestSha256.toLowerCase(), leaseToken],
        );
        if (!updated.rows[0]) throw new LeaseFenceLost();
        const completed = await client.query(
          `UPDATE private_media.view_once_validation_jobs
           SET state='completed',lease_token=NULL,leased_until=NULL,
               completed_at=statement_timestamp(),updated_at=statement_timestamp()
           WHERE id=$1 AND upload_session_id=$2 AND state='processing'
             AND lease_token=$3 AND leased_until>statement_timestamp()
           RETURNING id`,
          [jobId, uploadSessionId, leaseToken],
        );
        if (!completed.rows[0]) throw new LeaseFenceLost();
        return true;
      });
    } catch (error) {
      if (error instanceof LeaseFenceLost) return false;
      throw error;
    }
  }
}
