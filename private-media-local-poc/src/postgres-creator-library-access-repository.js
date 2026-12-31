const GRANT_COLUMNS = `
  id, viewer_id, creator_id, asset_id, state, created_at, expires_at,
  revoked_at, expired_at
`;

const AUDIT_COLUMNS = `
  sequence, occurred_at, creator_id, asset_id, actor_id, action, decision,
  reason_code, http_status, method, range_requested
`;

function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Database returned an invalid timestamp.");
  return date.toISOString();
}

function grantFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    actorId: row.viewer_id,
    creatorId: row.creator_id,
    assetId: row.asset_id,
    state: row.state,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    revokedAt: iso(row.revoked_at),
    expiredAt: iso(row.expired_at),
    purpose: "download",
  };
}

function auditFromRow(row) {
  if (!row) return null;
  return {
    sequence: String(row.sequence),
    occurredAt: iso(row.occurred_at),
    creatorId: row.creator_id,
    assetId: row.asset_id,
    actorId: row.actor_id,
    action: row.action,
    decision: row.decision,
    reasonCode: row.reason_code,
    httpStatus: row.http_status,
    method: row.method,
    rangeRequested: row.range_requested,
  };
}

/**
 * Durable Creator Library access state.
 *
 * This repository deliberately does not resolve asset IDs to media_objects:
 * the current media-finalize pipeline registers image media, while the local
 * Creator Library fixture models video assets. The canonical video mapping
 * must be established before production route wiring.
 */
export class PostgresCreatorLibraryAccessRepository {
  constructor({ pool, databaseRole = "private_media_gateway" }) {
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

  async createDownloadGrant({ id, actorId, creatorId, assetId, createdAt, expiresAt }) {
    if (!id || !actorId || !creatorId || !assetId || !createdAt || !expiresAt ||
        new Date(expiresAt).getTime() <= new Date(createdAt).getTime()) {
      throw new TypeError("A complete, correctly-expiring download grant is required.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        `INSERT INTO private_media.creator_library_download_grants
          (id, viewer_id, creator_id, asset_id, state, created_at, expires_at)
         VALUES ($1, $2, $3, $4, 'active', $5, $6)
         RETURNING ${GRANT_COLUMNS}`,
        [id, actorId, creatorId, assetId, createdAt, expiresAt],
      );
      return grantFromRow(result.rows[0]);
    });
  }

  async getActiveDownloadGrant(grantId, actorId, now = new Date().toISOString()) {
    return this.#transaction(async client => {
      await client.query(
        `UPDATE private_media.creator_library_download_grants
         SET state = 'expired', expired_at = $3
         WHERE id = $1 AND viewer_id = $2 AND state = 'active' AND expires_at <= $3`,
        [grantId, actorId, now],
      );
      const result = await client.query(
        `SELECT ${GRANT_COLUMNS}
         FROM private_media.creator_library_download_grants
         WHERE id = $1 AND viewer_id = $2 AND state = 'active' AND expires_at > $3`,
        [grantId, actorId, now],
      );
      return grantFromRow(result.rows[0]);
    });
  }

  async revokeDownloadGrants({ actorId = null, creatorId = null, assetId = null, now }) {
    if (!now || (actorId === null && creatorId === null && assetId === null)) {
      throw new TypeError("A timestamp and at least one grant-revocation scope are required.");
    }
    return this.#transaction(async client => {
      const values = [now];
      const filters = ["state = 'active'"];
      if (actorId !== null) { values.push(actorId); filters.push(`viewer_id = $${values.length}`); }
      if (creatorId !== null) { values.push(creatorId); filters.push(`creator_id = $${values.length}`); }
      if (assetId !== null) { values.push(assetId); filters.push(`asset_id = $${values.length}`); }
      const result = await client.query(
        `UPDATE private_media.creator_library_download_grants
         SET state = 'revoked', revoked_at = $1
         WHERE ${filters.join(" AND ")} RETURNING id`,
        values,
      );
      return result.rowCount || 0;
    });
  }

  async appendAccessAudit(event) {
    const allowedMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
    if (!event || !event.occurredAt || !event.action || !event.reasonCode ||
        !["allow", "deny"].includes(event.decision) ||
        !Number.isInteger(event.httpStatus) || event.httpStatus < 100 || event.httpStatus > 599 ||
        !allowedMethods.has(event.method)) {
      throw new TypeError("Access audit event is incomplete or invalid.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        `INSERT INTO private_media.creator_library_access_audit
          (occurred_at, creator_id, asset_id, actor_id, action, decision,
           reason_code, http_status, method, range_requested)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING ${AUDIT_COLUMNS}`,
        [
          event.occurredAt, event.creatorId ?? null, event.assetId ?? null,
          event.actorId ?? null, event.action, event.decision, event.reasonCode,
          event.httpStatus, event.method, Boolean(event.rangeRequested),
        ],
      );
      return auditFromRow(result.rows[0]);
    });
  }

  async listAccessAudit({ creatorId, before = null, limit = 50 }) {
    if (!creatorId || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        (before !== null && !/^[1-9][0-9]*$/.test(String(before)))) {
      throw new TypeError("A creator ID, valid audit cursor and limit from 1 to 100 are required.");
    }
    return this.#transaction(async client => {
      const values = [creatorId];
      let cursorClause = "";
      if (before !== null) {
        values.push(String(before));
        cursorClause = ` AND sequence < $${values.length}::bigint`;
      }
      values.push(limit + 1);
      const rows = await client.query(
        `SELECT ${AUDIT_COLUMNS}
         FROM private_media.creator_library_access_audit
         WHERE creator_id = $1${cursorClause}
         ORDER BY sequence DESC
         LIMIT $${values.length}`,
        values,
      );
      const hasMore = rows.rows.length > limit;
      const page = rows.rows.slice(0, limit).map(auditFromRow);
      const count = await client.query(
        `SELECT count(*)::text AS retained_events
         FROM private_media.creator_library_access_audit WHERE creator_id = $1`,
        [creatorId],
      );
      return {
        events: page,
        nextCursor: hasMore && page.length ? page[page.length - 1].sequence : null,
        retainedEvents: Number(count.rows[0]?.retained_events || 0),
        hasMore,
      };
    });
  }
}
