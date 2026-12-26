import test from "node:test";
import assert from "node:assert/strict";
import { PostgresCreatorLibraryReportRepository } from "../src/postgres-creator-library-report-repository.js";

const reportRow = {
  id: "report-1", reporter_id: "viewer-1", creator_id: "creator-1",
  asset_id: "video-1", category: "privacy_or_consent",
  explanation: "This video appears to show a person without permission.",
  evidence_references: ["https://evidence.example/item"],
  status: "submitted", submitted_at: "2026-12-25T10:00:00.000Z",
  reviewed_at: null, reviewed_by: null, resolution_action: null,
  internal_review_note: null, reporter_message: null,
};

function createPool(responder) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      return responder(sql, values);
    },
    release() { calls.push({ sql: "RELEASE", values: [] }); },
  };
  return {
    calls,
    async connect() { return client; },
    async query(sql, values = []) { return client.query(sql, values); },
  };
}

test("report submission validates fields and persists evidence with reporter identity", async () => {
  const pool = createPool(sql => sql.includes("INSERT INTO private_media.creator_library_reports")
    ? { rows: [reportRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repository = new PostgresCreatorLibraryReportRepository({ pool });
  const result = await repository.createReport({
    id: "report-1", reporterId: "viewer-1", creatorId: "creator-1",
    assetId: "video-1", category: "privacy_or_consent",
    explanation: reportRow.explanation, evidenceReferences: reportRow.evidence_references,
    submittedAt: reportRow.submitted_at,
  });
  assert.equal(result.reporterId, "viewer-1");
  assert.deepEqual(result.evidenceReferences, reportRow.evidence_references);
  const insert = pool.calls.find(call => call.sql.includes("INSERT INTO private_media.creator_library_reports"));
  assert.deepEqual(insert.values.slice(0, 4), ["report-1", "viewer-1", "creator-1", "video-1"]);
  assert.ok(pool.calls.some(call => call.sql.includes('SET LOCAL ROLE "private_media_gateway"')));
  await assert.rejects(repository.createReport({
    id: "bad", reporterId: "viewer-1", creatorId: "creator-1",
    assetId: "video-1", category: "unknown", explanation: "too short",
  }), /invalid/);
});

test("reporter lookup is scoped to both report and reporter", async () => {
  const pool = createPool(sql => sql.includes("WHERE id = $1 AND reporter_id = $2")
    ? { rows: [reportRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repository = new PostgresCreatorLibraryReportRepository({ pool });
  const result = await repository.getReportForReporter("report-1", "viewer-1");
  assert.equal(result.id, "report-1");
  const query = pool.calls.find(call => call.sql.includes("WHERE id = $1 AND reporter_id = $2"));
  assert.deepEqual(query.values, ["report-1", "viewer-1"]);
});

test("moderator transition locks report and commits status plus immutable history atomically", async () => {
  const calls = [];
  const triaged = { ...reportRow, status: "triaged", reviewed_at: "2026-12-25T10:05:00.000Z", reviewed_by: "moderator-1" };
  const pool = createPool(sql => {
    if (sql.includes("SELECT") && sql.includes("FOR UPDATE")) return { rows: [reportRow], rowCount: 1 };
    if (sql.includes("UPDATE private_media.creator_library_reports")) return { rows: [triaged], rowCount: 1 };
    if (sql.includes("INSERT INTO private_media.creator_library_report_review_history")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repository = new PostgresCreatorLibraryReportRepository({ pool });
  const result = await repository.transitionReport({
    reportId: "report-1", moderatorId: "moderator-1", toStatus: "triaged",
    internalReviewNote: "Reviewing the consent evidence.",
    reviewedAt: triaged.reviewed_at,
  });
  assert.equal(result.status, "triaged");
  const lock = pool.calls.findIndex(call => call.sql.includes("FOR UPDATE"));
  const update = pool.calls.findIndex(call => call.sql.includes("UPDATE private_media.creator_library_reports"));
  const history = pool.calls.findIndex(call => call.sql.includes("INSERT INTO private_media.creator_library_report_review_history"));
  const commit = pool.calls.findIndex(call => call.sql === "COMMIT");
  assert.ok(lock < update && update < history && history < commit);
  assert.ok(!pool.calls.some(call => /UPDATE|DELETE/.test(call.sql) && call.sql.includes("creator_library_report_review_history")));
});

test("closed reports cannot be reviewed again and actioned decisions require a resolution", async () => {
  const closed = { ...reportRow, status: "dismissed", reviewed_at: "2026-12-25T10:05:00.000Z", reviewed_by: "moderator-1" };
  const pool = createPool(sql => sql.includes("FOR UPDATE") ? { rows: [closed], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repository = new PostgresCreatorLibraryReportRepository({ pool });
  await assert.rejects(repository.transitionReport({
    reportId: "report-1", moderatorId: "moderator-2", toStatus: "triaged",
  }), /closed/);
  await assert.rejects(repository.transitionReport({
    reportId: "report-1", moderatorId: "moderator-2", toStatus: "actioned",
  }), /invalid/);
});

test("moderator history pagination validates cursors and uses descending database sequence", async () => {
  const pool = createPool(sql => sql.includes("FROM private_media.creator_library_report_review_history")
    ? { rows: [], rowCount: 0 } : { rows: [], rowCount: 0 });
  const repository = new PostgresCreatorLibraryReportRepository({ pool });
  const page = await repository.listReviewHistory({ reportId: "report-1", before: "12", limit: 10 });
  assert.deepEqual(page, { events: [], nextCursor: null, hasMore: false });
  const query = pool.calls.find(call => call.sql.includes("ORDER BY sequence DESC"));
  assert.deepEqual(query.values, ["report-1", "12", 11]);
  await assert.rejects(repository.listReviewHistory({ reportId: "report-1", before: "0" }), /invalid/);
});
