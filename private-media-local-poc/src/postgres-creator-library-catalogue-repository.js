const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function iso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Database returned an invalid catalogue timestamp.");
  return date.toISOString();
}

/** Read-only Creator Library catalogue. Members can only receive approved published assets. */
export class PostgresCreatorLibraryCatalogueRepository {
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

  async listCatalogue({ creatorId, viewerId, creatorView = false, limit = 25, beforeCreatedAt = null, beforeId = null }) {
    if (!UUID.test(creatorId || "") || !UUID.test(viewerId || "") ||
        typeof creatorView !== "boolean" || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
        ((beforeCreatedAt === null) !== (beforeId === null)) ||
        (beforeCreatedAt !== null && (!Number.isFinite(new Date(beforeCreatedAt).getTime()) || !UUID.test(beforeId)))) {
      throw new TypeError("Creator Library catalogue query is invalid.");
    }
    if (creatorView && creatorId !== viewerId) {
      throw new TypeError("Creator catalogue access requires the creator identity.");
    }
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await client.query(
        `SELECT id, creator_id, title, description, duration_seconds,
                poster_media_id, lifecycle, moderation_status, downloads_enabled,
                created_at, published_at
         FROM private_media.creator_library_assets
         WHERE creator_id = $1
           AND lifecycle <> 'removed'
           AND ($2::boolean OR (lifecycle = 'published' AND moderation_status = 'approved'))
           AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
         ORDER BY created_at DESC, id DESC
         LIMIT $5`,
        [creatorId, creatorView, beforeCreatedAt, beforeId, limit + 1],
      );
      await client.query("COMMIT");
      const hasMore = result.rows.length > limit;
      const rows = result.rows.slice(0, limit);
      const assets = rows.map(row => ({
        id: row.id,
        creatorId: row.creator_id,
        title: row.title,
        description: row.description,
        durationSeconds: Number(row.duration_seconds),
        posterMediaId: row.poster_media_id,
        lifecycle: row.lifecycle,
        moderationStatus: row.moderation_status,
        downloadsEnabled: Boolean(row.downloads_enabled),
        createdAt: iso(row.created_at),
        publishedAt: row.published_at ? iso(row.published_at) : null,
      }));
      const last = rows[rows.length - 1];
      return {
        assets,
        hasMore,
        nextCursor: hasMore && last ? {
          createdAt: iso(last.created_at),
          id: last.id,
        } : null,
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
