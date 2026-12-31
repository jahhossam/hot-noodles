function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Database returned an invalid membership timestamp.");
  return date.toISOString();
}

/** Read-only membership authorization queries for the production gateway. */
export class PostgresCreatorLibraryMembershipRepository {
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

  async getMembership({ creatorId, memberId, now = new Date().toISOString() }) {
    if (!creatorId || !memberId || !Number.isFinite(new Date(now).getTime())) {
      throw new TypeError("Creator, member and valid authorization timestamp are required.");
    }
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await client.query(
        `SELECT id, creator_id, member_id, state, starts_at, ends_at,
                suspended_at, created_at, updated_at
         FROM private_media.creator_library_memberships
         WHERE creator_id = $1 AND member_id = $2
         LIMIT 1`,
        [creatorId, memberId],
      );
      const row = result.rows[0];
      await client.query("COMMIT");
      if (!row) return null;
      const startsAt = iso(row.starts_at);
      const endsAt = iso(row.ends_at);
      const isCurrent = row.state === "active" &&
        new Date(startsAt).getTime() <= new Date(now).getTime() &&
        (endsAt === null || new Date(endsAt).getTime() > new Date(now).getTime());
      return {
        id: row.id,
        creatorId: row.creator_id,
        memberId: row.member_id,
        state: isCurrent ? "active" : row.state === "active" ? "expired" : row.state,
        active: isCurrent,
        startsAt,
        endsAt,
        suspendedAt: iso(row.suspended_at),
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      };
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Creator-only membership state change. The owner check is repeated in SQL,
   * and the audit event is committed atomically with the membership update.
   */
  async setMembershipState({ creatorId, memberId, actorId, state, reason = null, now = new Date().toISOString() }) {
    if (!creatorId || !memberId || actorId !== creatorId ||
        !["suspended", "active"].includes(state) ||
        !Number.isFinite(new Date(now).getTime()) ||
        (reason !== null && (typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 240))) {
      throw new TypeError("A creator-authorized membership state change is required.");
    }
    if (creatorId === memberId) throw new TypeError("Creators cannot change their own membership.");
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await client.query(
        `UPDATE private_media.creator_library_memberships
         SET state = $4,
             suspended_at = CASE WHEN $4 = 'suspended' THEN $5::timestamptz ELSE NULL END,
             suspended_by = CASE WHEN $4 = 'suspended' THEN $1::uuid ELSE NULL END,
             suspension_reason = CASE WHEN $4 = 'suspended' THEN $6::text ELSE NULL END
         WHERE creator_id = $1 AND member_id = $2
           AND state = $3
         RETURNING id, creator_id, member_id, state, starts_at, ends_at,
                   suspended_at, created_at, updated_at`,
        [creatorId, memberId, state === "suspended" ? "active" : "suspended", state, now, reason?.trim() || null],
      );
      const row = result.rows[0];
      if (!row) {
        await client.query("COMMIT");
        return null;
      }
      await client.query(
        `INSERT INTO private_media.creator_library_access_audit
          (occurred_at, creator_id, actor_id, action, decision, reason_code, http_status, method)
         VALUES ($1, $2, $2, $3, 'allow', $4, 200, 'PATCH')`,
        [now, creatorId, state === "suspended" ? "membership.suspend" : "membership.reinstate",
          state === "suspended" ? "creator_membership_suspended" : "creator_membership_reinstated"],
      );
      await client.query("COMMIT");
      return {
        id: row.id,
        creatorId: row.creator_id,
        memberId: row.member_id,
        state: row.state,
        startsAt: iso(row.starts_at),
        endsAt: iso(row.ends_at),
        suspendedAt: iso(row.suspended_at),
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
        active: row.state === "active" && new Date(iso(row.starts_at)).getTime() <= new Date(now).getTime() &&
          (row.ends_at == null || new Date(iso(row.ends_at)).getTime() > new Date(now).getTime()),
      };
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

}
