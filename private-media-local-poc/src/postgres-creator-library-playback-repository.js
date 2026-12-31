const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Gateway-only lookup of a currently playable, exact Creator Library video. */
export class PostgresCreatorLibraryPlaybackRepository {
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

  async getPlaybackTarget({ creatorId, assetId, viewerId, projectRef }) {
    if (!UUID.test(creatorId || "") || !UUID.test(assetId || "") ||
        !UUID.test(viewerId || "") || !/^[a-z0-9][a-z0-9-]{4,62}$/.test(projectRef || "")) {
      throw new TypeError("Creator Library playback identity and project reference are invalid.");
    }
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (this.databaseRole) await client.query(`SET LOCAL ROLE "${this.databaseRole}"`);
      const result = await client.query(
        `SELECT asset_id, creator_id, upload_session_id, object_key, mime_type, size_bytes
         FROM private_media.get_creator_library_playback_target($1, $2, $3, $4)`,
        [creatorId, assetId, viewerId, projectRef],
      );
      await client.query("COMMIT");
      const row = result.rows[0];
      if (!row) return null;
      const expectedKey = row.creator_id + "/" + row.upload_session_id + "/video.mp4";
      if (row.object_key !== expectedKey || row.mime_type !== "video/mp4" ||
          !Number.isSafeInteger(Number(row.size_bytes)) || Number(row.size_bytes) < 1) {
        throw new Error("Playback target did not match the canonical private video object.");
      }
      return {
        assetId: row.asset_id,
        creatorId: row.creator_id,
        uploadSessionId: row.upload_session_id,
        objectKey: row.object_key,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes),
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
