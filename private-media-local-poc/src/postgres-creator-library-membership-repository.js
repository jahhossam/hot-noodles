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
}
