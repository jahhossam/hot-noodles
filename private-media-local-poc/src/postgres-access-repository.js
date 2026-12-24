const SESSION_COLUMNS = `
  id, viewer_id, creator_id, asset_id, cookie_token_hash, state,
  created_at, last_activity_at, idle_expires_at, absolute_expires_at,
  revoked_at, expired_at
`;

function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Database returned an invalid timestamp.");
  return date.toISOString();
}

function membershipFromRow(row) {
  if (!row) return null;
  return {
    memberId: row.member_id,
    creatorId: row.creator_id,
    status: row.status,
    startedAt: iso(row.started_at),
    expiresAt: iso(row.expires_at),
    suspendedAt: iso(row.suspended_at),
    revokedAt: iso(row.revoked_at),
  };
}

function sessionFromRow(row) {
  if (!row) return null;
  const hash = row.cookie_token_hash;
  return {
    id: row.id,
    actorId: row.viewer_id,
    creatorId: row.creator_id,
    assetId: row.asset_id,
    cookieHash: Buffer.isBuffer(hash) ? hash.toString("hex") : Buffer.from(hash).toString("hex"),
    state: row.state,
    createdAt: iso(row.created_at),
    lastActivityAt: iso(row.last_activity_at),
    expiresAt: iso(row.idle_expires_at),
    absoluteExpiresAt: iso(row.absolute_expires_at),
    revokedAt: iso(row.revoked_at),
    expiredAt: iso(row.expired_at),
    purpose: "playback",
  };
}

function sessionValues(session) {
  if (!/^[a-f0-9]{64}$/i.test(session.cookieHash || "")) {
    throw new Error("Playback session cookieHash must be a SHA-256 hex digest.");
  }
  return [
    session.id, session.actorId, session.creatorId, session.assetId,
    Buffer.from(session.cookieHash, "hex"), session.state || "active",
    session.createdAt, session.lastActivityAt, session.expiresAt,
    session.absoluteExpiresAt,
  ];
}

function membershipIsActive(row, now) {
  const instant = new Date(now).getTime();
  return Boolean(row && row.status === "active" &&
    new Date(row.started_at).getTime() <= instant &&
    new Date(row.expires_at).getTime() > instant);
}

function sessionIsLive(row, now) {
  return Boolean(row && row.state === "active" &&
    new Date(row.idle_expires_at).getTime() > new Date(now).getTime() &&
    new Date(row.absolute_expires_at).getTime() > new Date(now).getTime());
}

export class PostgresAccessRepository {
  constructor({ pool, databaseRole = null }) {
    if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
      throw new TypeError("A pg-compatible pool with connect() and query() is required.");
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
      if (this.databaseRole) {
        await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      }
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

  async #insertSession(client, session) {
    const result = await client.query(
      `INSERT INTO private_media.playback_sessions
        (id, viewer_id, creator_id, asset_id, cookie_token_hash, state,
         created_at, last_activity_at, idle_expires_at, absolute_expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING ${SESSION_COLUMNS}`,
      sessionValues(session),
    );
    return sessionFromRow(result.rows[0]);
  }

  async getMembership(memberId, creatorId) {
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT creator_id, member_id, status, started_at, expires_at, suspended_at, revoked_at
         FROM private_media.creator_memberships
         WHERE member_id = $1 AND creator_id = $2`,
        [memberId, creatorId],
      );
      return membershipFromRow(result.rows[0]);
    });
  }

  async getPlaybackSession(sessionId) {
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT ${SESSION_COLUMNS} FROM private_media.playback_sessions WHERE id = $1`,
        [sessionId],
      );
      return sessionFromRow(result.rows[0]);
    });
  }

  async createPlaybackSession(session) {
    return this.#transaction(client => this.#insertSession(client, session));
  }

  async createAuthorizedPlaybackSession(session, now = new Date().toISOString()) {
    return this.#transaction(async client => {
      if (session.actorId !== session.creatorId) {
        const membership = await client.query(
          `SELECT status, started_at, expires_at FROM private_media.creator_memberships
           WHERE member_id = $1 AND creator_id = $2 FOR SHARE`,
          [session.actorId, session.creatorId],
        );
        if (!membershipIsActive(membership.rows[0], now)) return null;
      }
      return this.#insertSession(client, session);
    });
  }

  async touchPlaybackSession({ sessionId, actorId, now, idleTtlMs }) {
    return this.#transaction(async client => {
      const selected = await client.query(
        `SELECT ${SESSION_COLUMNS} FROM private_media.playback_sessions
         WHERE id = $1 FOR UPDATE`,
        [sessionId],
      );
      const row = selected.rows[0];
      if (!row || row.viewer_id !== actorId || row.state !== "active") return null;
      if (!sessionIsLive(row, now)) {
        await client.query(
          `UPDATE private_media.playback_sessions
           SET state = 'expired', expired_at = $2
           WHERE id = $1 AND state = 'active'`,
          [sessionId, now],
        );
        return null;
      }
      const result = await client.query(
        `UPDATE private_media.playback_sessions
         SET last_activity_at = $2,
             idle_expires_at = LEAST($2::timestamptz + ($3::bigint * interval '1 millisecond'), absolute_expires_at)
         WHERE id = $1
         RETURNING ${SESSION_COLUMNS}`,
        [sessionId, now, idleTtlMs],
      );
      return sessionFromRow(result.rows[0]);
    });
  }

  async authorizePlaybackRequest({ sessionId, actorId, assetId, now, idleTtlMs }) {
    return this.#transaction(async client => {
      // This initial read is intentionally unlocked: it obtains the membership
      // key. The membership row is locked before the session row everywhere.
      const binding = await client.query(
        `SELECT creator_id FROM private_media.playback_sessions WHERE id = $1`,
        [sessionId],
      );
      const creatorId = binding.rows[0]?.creator_id;
      if (!creatorId) return null;

      if (actorId !== creatorId) {
        const membership = await client.query(
          `SELECT status, started_at, expires_at FROM private_media.creator_memberships
           WHERE member_id = $1 AND creator_id = $2 FOR SHARE`,
          [actorId, creatorId],
        );
        if (!membershipIsActive(membership.rows[0], now)) return null;
      }

      const selected = await client.query(
        `SELECT ${SESSION_COLUMNS} FROM private_media.playback_sessions
         WHERE id = $1 FOR UPDATE`,
        [sessionId],
      );
      const row = selected.rows[0];
      if (!row || row.viewer_id !== actorId || row.creator_id !== creatorId ||
          row.asset_id !== assetId || row.state !== "active") return null;
      if (!sessionIsLive(row, now)) {
        await client.query(
          `UPDATE private_media.playback_sessions
           SET state = 'expired', expired_at = $2
           WHERE id = $1 AND state = 'active'`,
          [sessionId, now],
        );
        return null;
      }

      const updated = await client.query(
        `UPDATE private_media.playback_sessions
         SET last_activity_at = $2,
             idle_expires_at = LEAST($2::timestamptz + ($3::bigint * interval '1 millisecond'), absolute_expires_at)
         WHERE id = $1
         RETURNING ${SESSION_COLUMNS}`,
        [sessionId, now, idleTtlMs],
      );
      return sessionFromRow(updated.rows[0]);
    });
  }

  async rotatePlaybackSession({ previousSessionId, actorId, replacement, now }) {
    return this.#transaction(async client => {
      const binding = await client.query(
        `SELECT creator_id FROM private_media.playback_sessions WHERE id = $1`,
        [previousSessionId],
      );
      const creatorId = binding.rows[0]?.creator_id;
      if (!creatorId) return null;

      if (actorId !== creatorId) {
        const membership = await client.query(
          `SELECT status, started_at, expires_at FROM private_media.creator_memberships
           WHERE member_id = $1 AND creator_id = $2 FOR SHARE`,
          [actorId, creatorId],
        );
        if (!membershipIsActive(membership.rows[0], now)) return null;
      }

      const selected = await client.query(
        `SELECT ${SESSION_COLUMNS} FROM private_media.playback_sessions
         WHERE id = $1 FOR UPDATE`,
        [previousSessionId],
      );
      const previous = selected.rows[0];
      if (!previous || previous.viewer_id !== actorId || previous.creator_id !== creatorId ||
          previous.state !== "active") return null;
      if (!sessionIsLive(previous, now)) {
        await client.query(
          `UPDATE private_media.playback_sessions
           SET state = 'expired', expired_at = $2
           WHERE id = $1 AND state = 'active'`,
          [previousSessionId, now],
        );
        return null;
      }
      if (replacement.actorId !== actorId || replacement.creatorId !== creatorId ||
          replacement.assetId !== previous.asset_id ||
          iso(replacement.absoluteExpiresAt) !== iso(previous.absolute_expires_at)) {
        throw new Error("Replacement session must preserve viewer, creator, asset and absolute expiry.");
      }

      const revoked = await client.query(
        `UPDATE private_media.playback_sessions
         SET state = 'revoked', revoked_at = $2
         WHERE id = $1 AND state = 'active'
         RETURNING ${SESSION_COLUMNS}`,
        [previousSessionId, now],
      );
      if (!revoked.rows[0]) return null;
      const next = await this.#insertSession(client, replacement);
      return { previous: sessionFromRow(revoked.rows[0]), replacement: next };
    });
  }

  async revokePlaybackSession({ sessionId, actorId, now }) {
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.playback_sessions
         SET state = CASE WHEN state = 'active' THEN 'revoked' ELSE state END,
             revoked_at = CASE WHEN state = 'active' THEN $3 ELSE revoked_at END
         WHERE id = $1 AND viewer_id = $2
         RETURNING ${SESSION_COLUMNS}`,
        [sessionId, actorId, now],
      );
      return sessionFromRow(result.rows[0]);
    });
  }

  async revokePlaybackSessions({ actorId = null, creatorId = null, assetId = null, now }) {
    const filters = [];
    const values = [now];
    if (actorId !== null) { values.push(actorId); filters.push(`viewer_id = $${values.length}`); }
    if (creatorId !== null) { values.push(creatorId); filters.push(`creator_id = $${values.length}`); }
    if (assetId !== null) { values.push(assetId); filters.push(`asset_id = $${values.length}`); }
    if (!filters.length) throw new Error("At least one playback-session revocation filter is required.");
    return this.#transaction(async client => {
      const result = await client.query(
        `UPDATE private_media.playback_sessions
         SET state = 'revoked', revoked_at = $1
         WHERE state = 'active' AND ${filters.join(" AND ")}`,
        values,
      );
      return result.rowCount || 0;
    });
  }

  async transitionMembership({ memberId, creatorId, status, now }) {
    if (!["active", "suspended", "revoked"].includes(status)) {
      throw new Error("Unsupported membership status.");
    }
    return this.#transaction(async client => {
      const selected = await client.query(
        `SELECT creator_id, member_id, status, started_at, expires_at, suspended_at, revoked_at
         FROM private_media.creator_memberships
         WHERE member_id = $1 AND creator_id = $2 FOR UPDATE`,
        [memberId, creatorId],
      );
      const current = selected.rows[0];
      if (!current) return null;
      if (current.status === "revoked" && status !== "revoked") {
        throw new Error("Revoked membership is terminal.");
      }
      if (status === "active" && new Date(current.started_at).getTime() > new Date(now).getTime()) {
        throw new Error("Membership has not started.");
      }
      if (status === "active" && new Date(current.expires_at).getTime() <= new Date(now).getTime()) {
        throw new Error("Expired membership cannot be reinstated.");
      }
      const updated = await client.query(
        `UPDATE private_media.creator_memberships
         SET status = $3,
             suspended_at = CASE WHEN $3 = 'suspended' THEN $4 WHEN $3 = 'active' THEN NULL ELSE suspended_at END,
             revoked_at = CASE WHEN $3 = 'revoked' THEN $4 ELSE revoked_at END,
             updated_at = $4
         WHERE member_id = $1 AND creator_id = $2
         RETURNING creator_id, member_id, status, started_at, expires_at, suspended_at, revoked_at`,
        [memberId, creatorId, status, now],
      );
      if (status === "suspended" || status === "revoked") {
        await client.query(
          `UPDATE private_media.playback_sessions
           SET state = 'revoked', revoked_at = $3
           WHERE viewer_id = $1 AND creator_id = $2 AND state = 'active'`,
          [memberId, creatorId, now],
        );
      }
      return membershipFromRow(updated.rows[0]);
    });
  }
}
