const REPORT_COLUMNS = `
  id, reporter_id, creator_id, asset_id, category, explanation,
  evidence_references, status, submitted_at, reviewed_at, reviewed_by,
  resolution_action, internal_review_note, reporter_message
`;

const HISTORY_COLUMNS = `
  sequence, report_id, from_status, to_status, moderator_id,
  resolution_action, internal_review_note, reporter_message, occurred_at
`;

function timestamp(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Database returned an invalid timestamp.");
  return date.toISOString();
}

function reportFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    reporterId: row.reporter_id,
    creatorId: row.creator_id,
    assetId: row.asset_id,
    category: row.category,
    explanation: row.explanation,
    evidenceReferences: row.evidence_references || [],
    status: row.status,
    submittedAt: timestamp(row.submitted_at),
    reviewedAt: timestamp(row.reviewed_at),
    reviewedBy: row.reviewed_by,
    resolutionAction: row.resolution_action,
    internalReviewNote: row.internal_review_note,
    reporterMessage: row.reporter_message,
  };
}

function historyFromRow(row) {
  if (!row) return null;
  return {
    sequence: String(row.sequence),
    reportId: row.report_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    moderatorId: row.moderator_id,
    resolutionAction: row.resolution_action,
    internalReviewNote: row.internal_review_note,
    reporterMessage: row.reporter_message,
    occurredAt: timestamp(row.occurred_at),
  };
}

/** Durable Creator Library report lifecycle; route authorization remains at the gateway boundary. */
export class PostgresCreatorLibraryReportRepository {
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

  async createReport({
    id, reporterId, creatorId, assetId, category, explanation,
    evidenceReferences = [], submittedAt = new Date().toISOString(),
  }) {
    const categories = new Set([
      "copyright_or_rights", "privacy_or_consent", "harmful_or_illegal_content",
      "impersonation_or_fraud", "other",
    ]);
    if (!id || !reporterId || !creatorId || !assetId ||
        typeof assetId !== "string" || assetId.trim().length < 1 || assetId.length > 200 ||
        !categories.has(category) || typeof explanation !== "string" ||
        explanation.trim().length < 20 || explanation.trim().length > 2000 ||
        !Array.isArray(evidenceReferences) || evidenceReferences.length > 5 ||
        evidenceReferences.some(value => typeof value !== "string" || !value.trim() || value.length > 500)) {
      throw new TypeError("Creator Library report fields are incomplete or invalid.");
    }
    return this.#transaction(async client => {
      const result = await client.query(
        `INSERT INTO private_media.creator_library_reports
          (id, reporter_id, creator_id, asset_id, category, explanation, evidence_references, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING ${REPORT_COLUMNS}`,
        [id, reporterId, creatorId, assetId, category, explanation.trim(), evidenceReferences, submittedAt],
      );
      return reportFromRow(result.rows[0]);
    });
  }

  async getReportForReporter(reportId, reporterId) {
    if (!reportId || !reporterId) throw new TypeError("Report and reporter IDs are required.");
    return this.#transaction(async client => {
      const result = await client.query(
        `SELECT ${REPORT_COLUMNS}
         FROM private_media.creator_library_reports
         WHERE id = $1 AND reporter_id = $2`,
        [reportId, reporterId],
      );
      return reportFromRow(result.rows[0]);
    });
  }

  async listReports({ status = null, creatorId = null, reporterId = null, limit = 50 }) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        (status !== null && !["submitted", "triaged", "actioned", "dismissed"].includes(status)) ||
        (creatorId !== null && !creatorId) || (reporterId !== null && !reporterId)) {
      throw new TypeError("Report filters or page limit are invalid.");
    }
    return this.#transaction(async client => {
      const values = [];
      const filters = [];
      if (status !== null) { values.push(status); filters.push(`status = $${values.length}`); }
      if (creatorId !== null) { values.push(creatorId); filters.push(`creator_id = $${values.length}`); }
      if (reporterId !== null) { values.push(reporterId); filters.push(`reporter_id = $${values.length}`); }
      values.push(limit);
      const result = await client.query(
        `SELECT ${REPORT_COLUMNS}
         FROM private_media.creator_library_reports
         ${filters.length ? `WHERE ${filters.join(" AND ")}` : ""}
         ORDER BY submitted_at DESC, id DESC
         LIMIT $${values.length}`,
        values,
      );
      return result.rows.map(reportFromRow);
    });
  }

  async transitionReport({
    reportId, moderatorId, toStatus, resolutionAction = null,
    internalReviewNote = null, reporterMessage = null,
    reviewedAt = new Date().toISOString(),
  }) {
    if (!reportId || !moderatorId || !["triaged", "actioned", "dismissed"].includes(toStatus) ||
        (resolutionAction !== null && !["no_content_change", "content_removed", "referred_for_follow_up"].includes(resolutionAction)) ||
        (internalReviewNote !== null && (typeof internalReviewNote !== "string" || internalReviewNote.length > 2000)) ||
        (reporterMessage !== null && (typeof reporterMessage !== "string" || reporterMessage.length > 500)) ||
        (toStatus === "actioned" && resolutionAction === null)) {
      throw new TypeError("Moderator decision is incomplete or invalid.");
    }
    return this.#transaction(async client => {
      const currentResult = await client.query(
        `SELECT ${REPORT_COLUMNS}
         FROM private_media.creator_library_reports
         WHERE id = $1
         FOR UPDATE`,
        [reportId],
      );
      const current = reportFromRow(currentResult.rows[0]);
      if (!current) return null;
      if (!["submitted", "triaged"].includes(current.status)) {
        throw new Error("A closed report cannot be reviewed again.");
      }
      if (current.status === toStatus) throw new Error("Report is already in that review state.");
      const updatedResult = await client.query(
        `UPDATE private_media.creator_library_reports
         SET status = $2, reviewed_at = $3, reviewed_by = $4,
             resolution_action = $5, internal_review_note = $6, reporter_message = $7
         WHERE id = $1
         RETURNING ${REPORT_COLUMNS}`,
        [reportId, toStatus, reviewedAt, moderatorId, resolutionAction, internalReviewNote, reporterMessage],
      );
      await client.query(
        `INSERT INTO private_media.creator_library_report_review_history
          (report_id, from_status, to_status, moderator_id, resolution_action,
           internal_review_note, reporter_message, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [reportId, current.status, toStatus, moderatorId, resolutionAction, internalReviewNote, reporterMessage, reviewedAt],
      );
      return reportFromRow(updatedResult.rows[0]);
    });
  }

  async listReviewHistory({ reportId, before = null, limit = 50 }) {
    if (!reportId || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        (before !== null && !/^[1-9][0-9]*$/.test(String(before)))) {
      throw new TypeError("Report ID, cursor and limit are invalid.");
    }
    return this.#transaction(async client => {
      const values = [reportId];
      const cursorClause = before === null ? "" : (values.push(String(before)), ` AND sequence < $${values.length}::bigint`);
      values.push(limit + 1);
      const result = await client.query(
        `SELECT ${HISTORY_COLUMNS}
         FROM private_media.creator_library_report_review_history
         WHERE report_id = $1${cursorClause}
         ORDER BY sequence DESC
         LIMIT $${values.length}`,
        values,
      );
      const hasMore = result.rows.length > limit;
      const events = result.rows.slice(0, limit).map(historyFromRow);
      return {
        events,
        nextCursor: hasMore && events.length ? events[events.length - 1].sequence : null,
        hasMore,
      };
    });
  }
}
