import { createHash, randomBytes, randomUUID } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hashToken = token => createHash("sha256").update(token, "utf8").digest();

function validateIds({ viewerId, creatorId, assetId }) {
  if (![viewerId, creatorId, assetId].every(value => UUID.test(value || ""))) {
    throw new TypeError("Playback session viewer, creator and asset IDs must be UUIDs.");
  }
}

/** Durable native-video sessions. The raw cookie secret is never persisted. */
export class PostgresCreatorLibraryPlaybackSessionRepository {
  constructor({ pool, databaseRole = "private_media_gateway", now = () => new Date() }) {
    if (!pool || typeof pool.connect !== "function") throw new TypeError("A pg-compatible pool is required.");
    if (databaseRole !== null && !/^[a-z_][a-z0-9_]*$/.test(databaseRole)) {
      throw new TypeError("databaseRole must be a simple lowercase PostgreSQL role name.");
    }
    if (typeof now !== "function") throw new TypeError("now must be a function.");
    this.pool = pool;
    this.databaseRole = databaseRole;
    this.now = now;
  }

  async #query(sql, values) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await client.query(sql, values);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async create({ viewerId, creatorId, assetId, projectRef, idleSeconds = 120, absoluteSeconds = 14400 }) {
    validateIds({ viewerId, creatorId, assetId });
    if (!/^[a-z0-9][a-z0-9-]{4,62}$/.test(projectRef || "") ||
        !Number.isInteger(idleSeconds) || idleSeconds < 30 || idleSeconds > 600 ||
        !Number.isInteger(absoluteSeconds) || absoluteSeconds < 300 || absoluteSeconds > 14400) {
      throw new TypeError("Playback session project or expiry configuration is invalid.");
    }
    const token = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Playback session clock is invalid.");
    const createdAt = now.toISOString();
    const idleExpiresAt = new Date(now.getTime() + idleSeconds * 1000).toISOString();
    const absoluteExpiresAt = new Date(now.getTime() + absoluteSeconds * 1000).toISOString();
    const result = await this.#query(
      "SELECT private_media.create_creator_library_playback_session($1,$2,$3,$4,$5,$6,$7,$8,$9) AS created",
      [id, viewerId, creatorId, assetId, hashToken(token), createdAt, idleExpiresAt, absoluteExpiresAt, projectRef],
    );
    if (result.rows[0]?.created !== true) return null;
    return { id, token, idleExpiresAt, absoluteExpiresAt };
  }

  async authorize({ token, creatorId, assetId, idleSeconds = 120 }) {
    validateIds({ viewerId: "00000000-0000-4000-8000-000000000000", creatorId, assetId });
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(token) ||
        !Number.isInteger(idleSeconds) || idleSeconds < 30 || idleSeconds > 600) return null;
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Playback session clock is invalid.");
    const result = await this.#query(
      "SELECT viewer_id, session_id FROM private_media.authorize_creator_library_playback_session($1,$2,$3,$4,$5)",
      [hashToken(token), creatorId, assetId, now.toISOString(), idleSeconds],
    );
    const row = result.rows[0];
    return row ? { viewerId: row.viewer_id, sessionId: row.session_id } : null;
  }

  async revoke({ token, viewerId, creatorId, assetId }) {
    validateIds({ viewerId, creatorId, assetId });
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return false;
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Playback session clock is invalid.");
    const result = await this.#query(
      "SELECT private_media.revoke_creator_library_playback_session($1,$2,$3,$4,$5) AS revoked",
      [hashToken(token), viewerId, creatorId, assetId, now.toISOString()],
    );
    return result.rows[0]?.revoked === true;
  }
}
