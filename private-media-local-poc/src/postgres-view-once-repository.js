import { PostgresViewOnceJobQueue } from "./view-once-job-queue.js";

const STATUS_TTL_MS = 12 * 60 * 60 * 1000;

function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Database returned an invalid timestamp.");
  return date.toISOString();
}

function statusFromRow(row) {
  return row ? {
    id: row.id,
    ownerId: row.owner_id,
    createdAt: iso(row.created_at),
    state: row.state,
  } : null;
}

function clipFromRow(row) {
  return row ? {
    id: row.clip_id,
    clipId: row.clip_id,
    statusId: row.status_id,
    ownerId: row.owner_id,
    objectKey: row.object_key,
    coverObjectKey: row.cover_object_key,
    durationMs: row.duration_ms,
    durationSeconds: row.duration_ms / 1000,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    contentType: row.content_type,
    publishedAt: iso(row.published_at),
    expiresAt: iso(row.expires_at),
    lifecycleState: row.state,
    removedAt: iso(row.removed_at),
    product: "view_once",
  } : null;
}

function claimFromRow(row) {
  return row ? {
    viewerId: row.viewer_id,
    ownerId: row.owner_id,
    clipId: row.clip_id,
    state: row.state,
    leaseId: row.lease_id,
    cookieTokenHash: row.cookie_token_hash
      ? (Buffer.isBuffer(row.cookie_token_hash) ? row.cookie_token_hash.toString("hex") : Buffer.from(row.cookie_token_hash).toString("hex"))
      : null,
    claimedAt: iso(row.claimed_at),
    playbackStartedAt: iso(row.playback_started_at),
    leaseExpiresAt: iso(row.lease_expires_at),
    completedAt: iso(row.completed_at),
    releasedAt: iso(row.released_at),
  } : null;
}

function uploadSessionFromRow(row) {
  return row ? {
    id: row.id,
    assetId: row.asset_id,
    product: "view_once",
    ownerId: row.owner_id,
    statusId: row.status_id,
    expectedSize: Number(row.expected_size),
    expectedSha256: row.expected_sha256,
    durationMs: row.duration_ms,
    durationSeconds: row.duration_ms / 1000,
    contentType: row.content_type,
    stagingObjectKey: row.staging_object_key,
    stagingKey: row.staging_object_key,
    coverStagingObjectKey: row.cover_staging_object_key,
    coverStagingKey: row.cover_staging_object_key,
    finalObjectKey: row.final_object_key,
    coverObjectKey: row.cover_object_key,
    uploadedSize: row.uploaded_size == null ? null : Number(row.uploaded_size),
    actualSha256: row.actual_sha256,
    processedObjectKey: row.processed_object_key,
    posterObjectKey: row.poster_object_key,
    processedSize: row.processed_size == null ? null : Number(row.processed_size),
    processedSha256: row.processed_sha256,
    posterSize: row.poster_size == null ? null : Number(row.poster_size),
    posterSha256: row.poster_sha256,
    processedDurationMs: row.processed_duration_ms,
    rightsAttestedAt: iso(row.rights_attested_at),
    rightsAttestedBy: row.rights_attested_by,
    moderationStatus: row.moderation_status,
    moderationReviewedAt: iso(row.moderation_reviewed_at),
    moderationReviewedBy: row.moderation_reviewed_by,
    moderationDecisionNote: row.moderation_decision_note,
    state: row.state,
    publishedClipId: row.published_clip_id,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    finalizedAt: iso(row.finalized_at),
    publishedAt: iso(row.published_at),
    updatedAt: iso(row.updated_at),
  } : null;
}

function replyFromRow(row) {
  return row ? {
    id: row.id,
    clipId: row.clip_id,
    ownerId: row.owner_id,
    senderId: row.sender_id,
    text: row.body,
    createdAt: iso(row.created_at),
  } : null;
}

function validateObjectKey(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") ||
      value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("A normalized private storage object key is required.");
  }
}

export class PostgresViewOnceRepository {
  constructor({ pool, databaseRole = "private_media_gateway" }) {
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

  async createStatus({ statusId, ownerId, now }) {
    const instant = new Date(now);
    if (!statusId || !ownerId || !Number.isFinite(instant.getTime())) {
      throw new Error("Status ID, owner and a valid timestamp are required.");
    }
    return this.#transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [ownerId]);
      const existing = await client.query(
        `SELECT s.id, s.owner_id, s.created_at, s.state
         FROM private_media.view_once_statuses s
         WHERE s.owner_id = $1 AND s.state = 'active'
         LIMIT 1 FOR UPDATE`,
        [ownerId],
      );
      if (existing.rows[0]) return statusFromRow(existing.rows[0]);
      const inserted = await client.query(
        `INSERT INTO private_media.view_once_statuses (id, owner_id, created_at, state)
         VALUES ($1, $2, $3, 'active')
         RETURNING id, owner_id, created_at, state`,
        [statusId, ownerId, instant.toISOString()],
      );
      return statusFromRow(inserted.rows[0]);
    });
  }

  async createUploadSession({
    sessionId, assetId, ownerId, statusId, expectedSize, expectedSha256,
    durationMs, contentType = "video/mp4", stagingObjectKey, now, expiresAt,
  }) {
    validateObjectKey(stagingObjectKey);
    if (!stagingObjectKey.startsWith("staging/view-once/")) {
      throw new Error("View Once upload staging keys must use the dedicated staging prefix.");
    }
    const created = new Date(now);
    const expires = new Date(expiresAt);
    if (!sessionId || !assetId || !ownerId || !statusId ||
        !Number.isSafeInteger(expectedSize) || expectedSize < 1 || expectedSize > 50 * 1024 * 1024 ||
        !/^[a-f0-9]{64}$/i.test(expectedSha256 || "") ||
        !Number.isInteger(durationMs) || durationMs < 1 || durationMs > 10_000 ||
        contentType !== "video/mp4" || !Number.isFinite(created.getTime()) ||
        !Number.isFinite(expires.getTime()) || expires <= created) {
      throw new Error("View Once upload session metadata is invalid.");
    }
    return this.#transaction(async client => {
      const status = await client.query(
        `SELECT id, owner_id, state FROM private_media.view_once_statuses
         WHERE id = $1 FOR UPDATE`,
        [statusId],
      );
      if (!status.rows[0] || status.rows[0].owner_id !== ownerId || status.rows[0].state !== "active") return null;
      const inserted = await client.query(
        `INSERT INTO private_media.view_once_upload_sessions
          (id, asset_id, owner_id, status_id, expected_size, expected_sha256, duration_ms,
           content_type, staging_object_key, state, created_at, expires_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'created',$10,$11,$10)
         RETURNING *`,
        [sessionId, assetId, ownerId, statusId, expectedSize, expectedSha256.toLowerCase(),
          durationMs, contentType, stagingObjectKey, created.toISOString(), expires.toISOString()],
      );
      return uploadSessionFromRow(inserted.rows[0]);
    });
  }

  async attestUploadRights({ sessionId, ownerId }) {
    if (!sessionId || !ownerId) return null;
    return this.#transaction(async client => {
      const locked = await client.query(
        `SELECT * FROM private_media.view_once_upload_sessions
         WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [sessionId, ownerId],
      );
      const session = locked.rows[0];
      if (!session || session.state !== "created") return null;
      if (session.rights_attested_by === ownerId && session.rights_attested_at) {
        return uploadSessionFromRow(session);
      }
      if (session.rights_attested_by !== null || session.rights_attested_at !== null) return null;
      const updated = await client.query(
        `UPDATE private_media.view_once_upload_sessions
         SET rights_attested_by = $2, updated_at = statement_timestamp()
         WHERE id = $1 AND owner_id = $2 AND state = 'created'
           AND rights_attested_by IS NULL AND rights_attested_at IS NULL
         RETURNING *`,
        [sessionId, ownerId],
      );
      return uploadSessionFromRow(updated.rows[0]);
    });
  }

  async getUploadSession({ sessionId, ownerId }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT * FROM private_media.view_once_upload_sessions
         WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2)`,
        [sessionId, ownerId || null],
      );
      return uploadSessionFromRow(result.rows[0]);
    });
  }

  async getUploadSessionByAssetId({ assetId, ownerId }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT * FROM private_media.view_once_upload_sessions
         WHERE asset_id = $1 AND ($2::uuid IS NULL OR owner_id = $2)`,
        [assetId, ownerId || null],
      );
      return uploadSessionFromRow(result.rows[0]);
    });
  }

  async listModerationQueue({ moderatorId, limit = 30 }) {
    if (!moderatorId || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("A moderator identity and queue limit from 1 to 100 are required.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT * FROM private_media.list_view_once_moderation_queue($1, $2)",
        [moderatorId, limit],
      );
      return result.rows.map(row => ({
        sessionId: row.session_id,
        assetId: row.asset_id,
        ownerId: row.owner_id,
        submittedAt: iso(row.submitted_at),
        durationMs: row.duration_ms,
        processedSize: Number(row.processed_size),
        posterSize: Number(row.poster_size),
      }));
    });
  }

  async getModerationMedia({ moderatorId, sessionId }) {
    if (!moderatorId || !sessionId) return null;
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT * FROM private_media.get_view_once_moderation_media($1, $2)",
        [moderatorId, sessionId],
      );
      const row = result.rows[0];
      return row ? {
        sessionId: row.session_id,
        assetId: row.asset_id,
        objectKey: row.rendition_object_key,
        posterObjectKey: row.poster_object_key,
        contentType: row.content_type,
        durationMs: row.duration_ms,
        byteSize: Number(row.byte_size),
        sha256: row.sha256,
      } : null;
    });
  }

  async recordModerationPreview({ moderatorId, sessionId }) {
    if (!moderatorId || !sessionId) throw new Error("Moderator and session are required.");
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT private_media.record_view_once_moderation_preview($1, $2) AS previewed_at",
        [moderatorId, sessionId],
      );
      return iso(result.rows[0]?.previewed_at);
    });
  }

  async decideModeration({ moderatorId, sessionId, decision, note = null }) {
    if (!moderatorId || !sessionId || !["approved", "rejected"].includes(decision) ||
        (note != null && (typeof note !== "string" || note.length > 1000))) {
      throw new Error("A valid moderator decision is required.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        "SELECT * FROM private_media.decide_view_once_moderation($1, $2, $3, $4)",
        [moderatorId, sessionId, decision, note],
      );
      const row = result.rows[0];
      return row ? {
        sessionId: row.session_id,
        moderationStatus: row.moderation_status,
        reviewedAt: iso(row.reviewed_at),
        reviewedBy: row.reviewed_by,
        decisionNote: row.decision_note,
      } : null;
    });
  }

  async finalizeUploadSessionAndEnqueueJob({ sessionId, ownerId, patch = {}, now }) {
    const instant = new Date(now);
    if (!Number.isFinite(instant.getTime())) throw new Error("A valid finalization timestamp is required.");
    const columns = {
      finalObjectKey: "final_object_key",
      coverObjectKey: "cover_object_key",
      finalizedAt: "finalized_at",
    };
    const entries = Object.entries(patch);
    if (entries.length !== 3 || entries.some(([key]) => !Object.hasOwn(columns, key))) {
      throw new Error("Finalization requires final video key, cover key and finalized timestamp.");
    }
    for (const [key, value] of entries) {
      if (key.endsWith("ObjectKey") && value !== null) {
        validateObjectKey(value);
        const prefix = key === "finalObjectKey" ? "private/view-once/" : "private/view-once-covers/";
        if (!value.startsWith(prefix)) throw new Error("Finalized object key does not use its dedicated private prefix.");
      }
    }
    return this.#transaction(async client => {
      const values = [sessionId, ownerId, instant.toISOString()];
      const assignments = ["state = 'finalized'", "updated_at = $3"];
      for (const [key, value] of entries) {
        values.push(value);
        assignments.push(columns[key] + " = $" + values.length);
      }
      const result = await client.query(
        `UPDATE private_media.view_once_upload_sessions
         SET ${assignments.join(", ")}
         WHERE id = $1 AND owner_id = $2 AND state = 'finalizing'
         RETURNING *`,
        values,
      );
      if (!result.rows[0]) return null;
      await PostgresViewOnceJobQueue.enqueueInTransaction(client, {
        uploadSessionId: sessionId,
        now: instant.toISOString(),
      });
      return uploadSessionFromRow(result.rows[0]);
    });
  }

  async transitionUploadSession({ sessionId, ownerId, fromState, toState, patch = {}, now }) {
    const transitions = {
      created: ["receiving", "cancelled", "expired", "rejected"],
      receiving: ["created", "uploaded", "cancelled", "rejected"],
      uploaded: ["uploaded", "finalizing", "expired", "cancelled", "rejected"],
      finalizing: ["uploaded", "finalized", "rejected"],
      finalized: ["rejected"],
      processed: ["rejected"],
      validated: ["published", "rejected"],
    };
    if (!transitions[fromState]?.includes(toState)) return null;
    const columns = {
      uploadedSize: "uploaded_size",
      actualSha256: "actual_sha256",
      coverStagingObjectKey: "cover_staging_object_key",
      finalObjectKey: "final_object_key",
      coverObjectKey: "cover_object_key",
      finalizedAt: "finalized_at",
      publishedClipId: "published_clip_id",
      publishedAt: "published_at",
      processedObjectKey: "processed_object_key",
      posterObjectKey: "poster_object_key",
      processedSize: "processed_size",
      processedSha256: "processed_sha256",
      posterSize: "poster_size",
      posterSha256: "poster_sha256",
      processedDurationMs: "processed_duration_ms",
    };
    const entries = Object.entries(patch);
    if (entries.some(([key]) => !Object.hasOwn(columns, key))) {
      throw new Error("Upload session patch contains an unsupported field.");
    }
    for (const [key, value] of entries) {
      if (key.endsWith("ObjectKey") && value !== null) {
        validateObjectKey(value);
        const prefix = key === "coverStagingObjectKey" ? "staging/view-once-covers/"
          : key === "finalObjectKey" ? "private/view-once/"
          : key === "coverObjectKey" ? "private/view-once-covers/" : null;
        if (prefix && !value.startsWith(prefix)) {
          throw new Error("Upload session object key does not use its dedicated private prefix.");
        }
      }
    }
    const instant = new Date(now);
    if (!Number.isFinite(instant.getTime())) throw new Error("A valid upload session timestamp is required.");
    return this.#transaction(async client => {
      const values = [sessionId, ownerId, fromState, toState, instant.toISOString()];
      const assignments = ["state = $4", "updated_at = $5"];
      for (const [key, value] of entries) {
        values.push(value);
        assignments.push(columns[key] + " = $" + values.length);
      }
      const result = await client.query(
        `UPDATE private_media.view_once_upload_sessions
         SET ${assignments.join(", ")}
         WHERE id = $1 AND owner_id = $2 AND state = $3
         RETURNING *`,
        values,
      );
      return uploadSessionFromRow(result.rows[0]);
    });
  }

  async reclaimStaleFinalizingUploadSession({ sessionId, ownerId, now, staleAfterMs = 120_000 }) {
    const instant = new Date(now);
    if (!Number.isFinite(instant.getTime()) || !Number.isInteger(staleAfterMs) || staleAfterMs < 30_000) {
      throw new Error("A valid timestamp and bounded finalization lease are required.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_upload_sessions
         SET updated_at = $3
         WHERE id = $1 AND owner_id = $2 AND state = 'finalizing'
           AND updated_at <= $3::timestamptz - ($4 * interval '1 millisecond')
         RETURNING *`,
        [sessionId, ownerId, instant.toISOString(), staleAfterMs],
      );
      return uploadSessionFromRow(result.rows[0]);
    });
  }

  async publishUploadSession({ sessionId, ownerId, now }) {
    const published = new Date(now);
    if (!Number.isFinite(published.getTime())) throw new Error("A valid publication timestamp is required.");
    return this.#transaction(async client => {
      const locked = await client.query(
        `SELECT * FROM private_media.view_once_upload_sessions
         WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [sessionId, ownerId],
      );
      const session = locked.rows[0];
      if (!session || session.state !== "validated" ||
          !session.rights_attested_at || session.rights_attested_by !== ownerId ||
          session.moderation_status !== "approved" || !session.moderation_reviewed_at ||
          !session.moderation_reviewed_by) return null;

      // The database trigger independently verifies that the reviewer is
      // still active in the owner-managed moderator allowlist.
      const status = await client.query(
        `SELECT id, owner_id, state FROM private_media.view_once_statuses
         WHERE id = $1 FOR UPDATE`,
        [session.status_id],
      );
      if (!status.rows[0] || status.rows[0].owner_id !== ownerId || status.rows[0].state !== "active") return null;

      const count = await client.query(
        `SELECT count(*)::integer AS count
         FROM private_media.view_once_clips
         WHERE status_id = $1 AND state = 'published' AND expires_at > $2`,
        [session.status_id, published.toISOString()],
      );
      if (count.rows[0].count >= 6) throw new Error("A status can contain at most six unexpired clips.");

      const expiresAt = new Date(published.getTime() + STATUS_TTL_MS);
      const inserted = await client.query(
        `INSERT INTO private_media.view_once_clips
          (clip_id, status_id, owner_id, object_key, cover_object_key, duration_ms,
           byte_size, sha256, content_type, published_at, expires_at, state)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'published')
         RETURNING *`,
        [session.asset_id, session.status_id, ownerId, session.processed_object_key,
          session.poster_object_key, session.processed_duration_ms, session.processed_size,
          session.processed_sha256, "video/mp4", published.toISOString(), expiresAt.toISOString()],
      );
      const updated = await client.query(
        `UPDATE private_media.view_once_upload_sessions
         SET state = 'published', published_clip_id = asset_id,
             published_at = $3, updated_at = $3
         WHERE id = $1 AND owner_id = $2 AND state = 'validated'
         RETURNING id`,
        [sessionId, ownerId, published.toISOString()],
      );
      if (!updated.rows[0]) throw new Error("Upload session publication compare-and-set failed.");
      return clipFromRow(inserted.rows[0]);
    });
  }

  async publishClip({
    statusId, ownerId, clipId, objectKey, coverObjectKey = null, durationMs,
    byteSize, sha256, contentType = "video/mp4", publishedAt,
  }) {
    validateObjectKey(objectKey);
    if (coverObjectKey !== null) validateObjectKey(coverObjectKey);
    const published = new Date(publishedAt);
    if (!Number.isFinite(published.getTime())) throw new Error("A valid publication timestamp is required.");
    const session = await this.getUploadSessionByAssetId({ assetId: clipId, ownerId });
    if (!session || session.statusId !== statusId || session.state !== "validated" ||
        session.processedObjectKey !== objectKey ||
        session.posterObjectKey !== coverObjectKey ||
        session.processedDurationMs !== durationMs ||
        session.processedSize !== byteSize ||
        session.processedSha256 !== sha256?.toLowerCase() ||
        contentType !== "video/mp4") return null;
    return this.publishUploadSession({
      sessionId: session.id, ownerId, now: published.toISOString(),
    });
  }

  async getClip(clipId) {
    if (!clipId) return null;
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT * FROM private_media.view_once_clips WHERE clip_id = $1`,
        [clipId],
      );
      return clipFromRow(result.rows[0]);
    });
  }

  async removeClip({ ownerId, clipId, now }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_clips
         SET state = 'removed', removed_at = $3
         WHERE owner_id = $1 AND clip_id = $2 AND state = 'published'
         RETURNING *`,
        [ownerId, clipId, now],
      );
      return clipFromRow(result.rows[0]);
    });
  }

  async listRail({ viewerId, now }) {
    const instant = new Date(now);
    if (!Number.isFinite(instant.getTime())) throw new Error("A valid current timestamp is required.");
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT s.id AS status_id, s.owner_id,
                array_agg(c.clip_id ORDER BY c.published_at, c.clip_id) AS clip_ids,
                json_agg(json_build_object(
                  'clipId', c.clip_id,
                  'durationMs', c.duration_ms,
                  'publishedAt', c.published_at,
                  'expiresAt', c.expires_at
                ) ORDER BY c.published_at, c.clip_id) AS clips,
                count(*)::integer AS available_clip_count
         FROM private_media.view_once_statuses s
         JOIN private_media.view_once_clips c ON c.status_id = s.id
         LEFT JOIN private_media.view_once_claims claim
           ON claim.clip_id = c.clip_id AND claim.viewer_id = $1
         WHERE s.state = 'active' AND c.state = 'published' AND c.expires_at > $2
           AND (s.owner_id = $1 OR coalesce(claim.state, 'available') <> 'completed')
         GROUP BY s.id, s.owner_id
         ORDER BY min(c.published_at), s.id`,
        [viewerId, instant.toISOString()],
      );
      return result.rows.map(row => ({
        statusId: row.status_id,
        ownerId: row.owner_id,
        availableClipCount: row.available_clip_count,
        clipIds: row.clip_ids,
        clips: row.clips || [],
      }));
    });
  }

  async claimClip({ viewerId, clipId, leaseId, cookieTokenHash, now, leaseMs = 30_000 }) {
    const instant = new Date(now);
    if (!viewerId || !leaseId || !/^[a-f0-9]{64}$/i.test(cookieTokenHash || "") ||
        !Number.isFinite(instant.getTime()) ||
        !Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 120_000) {
      throw new Error("A viewer, lease ID, valid time and bounded lease duration are required.");
    }
    return this.#transaction(async client => {
      const clipResult = await client.query(
        `SELECT c.clip_id, c.owner_id, c.state, c.expires_at, s.state AS status_state
         FROM private_media.view_once_clips c
         JOIN private_media.view_once_statuses s ON s.id = c.status_id
         WHERE c.clip_id = $1 FOR UPDATE OF c`,
        [clipId],
      );
      const clip = clipResult.rows[0];
      if (!clip || clip.owner_id === viewerId || clip.state !== "published" ||
          clip.status_state !== "active" || new Date(clip.expires_at).getTime() <= instant.getTime()) return null;
      const result = await client.query(
        `INSERT INTO private_media.view_once_claims
          (viewer_id, clip_id, state, lease_id, cookie_token_hash, claimed_at, playback_started_at, lease_expires_at)
         VALUES ($1,$2,'reserved',$3,$4,$5,NULL,$6)
         ON CONFLICT (viewer_id, clip_id) DO UPDATE
           SET state = 'reserved', lease_id = EXCLUDED.lease_id,
               cookie_token_hash = EXCLUDED.cookie_token_hash,
               claimed_at = EXCLUDED.claimed_at, playback_started_at = NULL,
               lease_expires_at = EXCLUDED.lease_expires_at,
               completed_at = NULL, released_at = NULL
         WHERE private_media.view_once_claims.state <> 'completed'
           AND (private_media.view_once_claims.state <> 'reserved'
             OR private_media.view_once_claims.lease_expires_at <= EXCLUDED.claimed_at)
         RETURNING viewer_id, clip_id, state, lease_id, cookie_token_hash,
                   claimed_at, playback_started_at, lease_expires_at, completed_at, released_at`,
        [viewerId, clipId, leaseId, Buffer.from(cookieTokenHash, "hex"), instant.toISOString(),
          new Date(instant.getTime() + leaseMs).toISOString()],
      );
      if (!result.rows[0]) return null;
      return { ...claimFromRow(result.rows[0]), ownerId: clip.owner_id };
    });
  }

  async getActiveClaim({ viewerId, clipId, now }) {
    const result = await this.#transaction(client => client.query(
      `SELECT claim.viewer_id, claim.clip_id, claim.state, claim.lease_id,
              claim.cookie_token_hash, claim.claimed_at, claim.playback_started_at,
              claim.lease_expires_at, claim.completed_at, claim.released_at,
              clip.owner_id
       FROM private_media.view_once_claims claim
       JOIN private_media.view_once_clips clip ON clip.clip_id = claim.clip_id
       JOIN private_media.view_once_statuses status ON status.id = clip.status_id
       WHERE claim.viewer_id = $1 AND claim.clip_id = $2
         AND claim.state = 'reserved' AND claim.lease_expires_at > $3
         AND clip.state = 'published' AND clip.expires_at > $3
         AND status.state = 'active'`,
      [viewerId, clipId, now],
    ));
    return claimFromRow(result.rows[0]);
  }

  async getActiveClaimByCookie({ clipId, cookieTokenHash, now }) {
    if (!/^[a-f0-9]{64}$/i.test(cookieTokenHash || "")) return null;
    const result = await this.#transaction(client => client.query(
      `SELECT claim.viewer_id, claim.clip_id, claim.state, claim.lease_id,
              claim.cookie_token_hash, claim.claimed_at, claim.playback_started_at,
              claim.lease_expires_at, claim.completed_at, claim.released_at, clip.owner_id
       FROM private_media.view_once_claims claim
       JOIN private_media.view_once_clips clip ON clip.clip_id = claim.clip_id
       JOIN private_media.view_once_statuses status ON status.id = clip.status_id
       WHERE claim.clip_id = $1 AND claim.cookie_token_hash = $2
         AND claim.state = 'reserved' AND claim.lease_expires_at > $3
         AND clip.state = 'published' AND clip.expires_at > $3
         AND status.state = 'active'`,
      [clipId, Buffer.from(cookieTokenHash, "hex"), now],
    ));
    return claimFromRow(result.rows[0]);
  }

  async startPlaybackByCookie({ clipId, cookieTokenHash, now }) {
    if (!/^[a-f0-9]{64}$/i.test(cookieTokenHash || "")) return null;
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_claims claim
         SET playback_started_at = COALESCE(claim.playback_started_at, $3)
         FROM private_media.view_once_clips clip
         JOIN private_media.view_once_statuses status ON status.id = clip.status_id
         WHERE claim.clip_id = $1 AND claim.cookie_token_hash = $2
           AND claim.state = 'reserved' AND claim.lease_expires_at > $3
           AND clip.clip_id = claim.clip_id AND clip.state = 'published'
           AND clip.expires_at > $3 AND status.state = 'active'
         RETURNING claim.viewer_id, claim.clip_id, claim.state, claim.lease_id,
                   claim.cookie_token_hash, claim.claimed_at, claim.playback_started_at,
                   claim.lease_expires_at, claim.completed_at, claim.released_at,
                   clip.owner_id`,
        [clipId, Buffer.from(cookieTokenHash, "hex"), now],
      );
      return claimFromRow(result.rows[0]);
    });
  }

  async getClaim({ viewerId, clipId }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT viewer_id, clip_id, state, lease_id, claimed_at, lease_expires_at, completed_at, released_at
         FROM private_media.view_once_claims WHERE viewer_id = $1 AND clip_id = $2`,
        [viewerId, clipId],
      );
      return claimFromRow(result.rows[0]);
    });
  }

  async completeClipView({ viewerId, clipId, leaseId, now, playbackCompleted }) {
    if (playbackCompleted !== true) return null;
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_claims claim
         SET state = 'completed', lease_id = NULL, cookie_token_hash = NULL,
             lease_expires_at = NULL, completed_at = $4
         WHERE claim.viewer_id = $1 AND claim.clip_id = $2 AND claim.lease_id = $3
           AND claim.state = 'reserved' AND claim.lease_expires_at > $4
           AND claim.playback_started_at IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM private_media.view_once_clips clip
             JOIN private_media.view_once_statuses status ON status.id = clip.status_id
             WHERE clip.clip_id = claim.clip_id AND clip.state = 'published'
               AND clip.expires_at > $4 AND status.state = 'active'
               AND $4 >= claim.playback_started_at +
                 ((clip.duration_ms::double precision * 0.9) * interval '1 millisecond')
           )
         RETURNING claim.viewer_id, claim.clip_id, claim.state, claim.claimed_at,
                   claim.completed_at, claim.released_at`,
        [viewerId, clipId, leaseId, now],
      );
      return claimFromRow(result.rows[0]);
    });
  }

  async completeClipViewByCookie({ clipId, cookieTokenHash, now }) {
    if (!/^[a-f0-9]{64}$/i.test(cookieTokenHash || "")) return null;
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_claims claim
         SET state = 'completed', lease_id = NULL, cookie_token_hash = NULL,
             lease_expires_at = NULL, completed_at = $3
         FROM private_media.view_once_clips clip
         JOIN private_media.view_once_statuses status ON status.id = clip.status_id
         WHERE claim.clip_id = $1 AND claim.cookie_token_hash = $2
           AND claim.state = 'reserved' AND claim.lease_expires_at > $3
           AND claim.playback_started_at IS NOT NULL
           AND clip.clip_id = claim.clip_id AND clip.state = 'published'
           AND clip.expires_at > $3 AND status.state = 'active'
           AND $3 >= claim.playback_started_at +
             ((clip.duration_ms::double precision * 0.9) * interval '1 millisecond')
         RETURNING claim.viewer_id, claim.clip_id, claim.state, claim.lease_id,
                   claim.cookie_token_hash, claim.claimed_at, claim.playback_started_at,
                   claim.lease_expires_at, claim.completed_at, claim.released_at`,
        [clipId, Buffer.from(cookieTokenHash, "hex"), now],
      );
      return claimFromRow(result.rows[0]);
    });
  }

  async releaseInterruptedClaim({ viewerId, clipId, leaseId, now }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.view_once_claims
         SET state = 'available', lease_id = NULL, cookie_token_hash = NULL,
             playback_started_at = NULL, lease_expires_at = NULL, released_at = $4
         WHERE viewer_id = $1 AND clip_id = $2 AND lease_id = $3 AND state = 'reserved'
         RETURNING viewer_id`,
        [viewerId, clipId, leaseId, now],
      );
      return result.rowCount === 1;
    });
  }

  async sendPrivateReply({ clipId, senderId, replyId, text, now }) {
    const body = typeof text === "string" ? text.trim() : "";
    if (!body || body.length > 1000 || !replyId) throw new Error("A unique reply ID and reply of at most 1000 characters are required.");
    return this.#transaction(async client => {
      const result = await client.query(
        `INSERT INTO private_media.view_once_replies
          (id, clip_id, owner_id, sender_id, body, created_at)
         SELECT $1, clip.clip_id, clip.owner_id, $2, $3, $4
         FROM private_media.view_once_clips clip
         JOIN private_media.view_once_claims claim
           ON claim.clip_id = clip.clip_id AND claim.viewer_id = $2
         JOIN private_media.view_once_statuses status ON status.id = clip.status_id
         WHERE clip.clip_id = $5 AND clip.state = 'published' AND clip.expires_at > $4
           AND status.state = 'active' AND clip.owner_id <> $2
           AND (claim.state = 'completed' OR
             (claim.state = 'reserved' AND claim.lease_expires_at > $4))
         RETURNING id, clip_id, owner_id, sender_id, body, created_at`,
        [replyId, senderId, body, now, clipId],
      );
      return replyFromRow(result.rows[0]);
    });
  }

  async listPrivateReplies({ actorId, clipId }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT id, clip_id, owner_id, sender_id, body, created_at
         FROM private_media.view_once_replies
         WHERE clip_id = $1 AND (owner_id = $2 OR sender_id = $2)
         ORDER BY created_at, id`,
        [clipId, actorId],
      );
      return result.rows.map(replyFromRow);
    });
  }
}
