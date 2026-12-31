import test from "node:test";
import assert from "node:assert/strict";
import { PostgresCreatorLibraryAccessRepository } from "../src/postgres-creator-library-access-repository.js";

function createPool(responder = () => ({ rows: [], rowCount: 0 })) {
  const calls = [];
  const client = {
    async query(text, values = []) {
      calls.push({ text, values });
      return responder(text, values);
    },
    release() { calls.push({ text: "RELEASE", values: [] }); },
  };
  return {
    calls,
    async connect() { return client; },
    async query(text, values = []) { return client.query(text, values); },
  };
}

const grantRow = {
  id: "grant-1",
  viewer_id: "viewer-1",
  creator_id: "creator-1",
  asset_id: "video-1",
  state: "active",
  created_at: "2026-12-25T10:00:00.000Z",
  expires_at: "2026-12-25T10:05:00.000Z",
  revoked_at: null,
  expired_at: null,
};

test("download grants are inserted with viewer, creator and asset bindings", async () => {
  const pool = createPool((sql) => sql.includes("INSERT INTO private_media.creator_library_download_grants")
    ? { rows: [grantRow], rowCount: 1 } : { rows: [], rowCount: 0 });
  const repository = new PostgresCreatorLibraryAccessRepository({ pool });
  const grant = await repository.createDownloadGrant({
    id: "grant-1", actorId: "viewer-1", creatorId: "creator-1", assetId: "video-1",
    createdAt: grantRow.created_at, expiresAt: grantRow.expires_at,
  });
  assert.equal(grant.actorId, "viewer-1");
  assert.equal(grant.creatorId, "creator-1");
  assert.equal(grant.assetId, "video-1");
  assert.ok(pool.calls.some(call => call.text.includes('SET LOCAL ROLE "private_media_gateway"')));
  const insert = pool.calls.find(call => call.text.includes("INSERT INTO private_media.creator_library_download_grants"));
  assert.deepEqual(insert.values.slice(0, 4), ["grant-1", "viewer-1", "creator-1", "video-1"]);
});

test("download grant lookup expires stale grants and requires the matching viewer", async () => {
  const pool = createPool((sql) => sql.includes("FROM private_media.creator_library_download_grants")
    && sql.includes("WHERE id = $1 AND viewer_id = $2")
    ? { rows: [grantRow], rowCount: 1 } : { rows: [], rowCount: 1 });
  const repository = new PostgresCreatorLibraryAccessRepository({ pool });
  const result = await repository.getActiveDownloadGrant("grant-1", "viewer-1", "2026-12-25T10:01:00.000Z");
  assert.equal(result.actorId, "viewer-1");
  const update = pool.calls.find(call => call.text.includes("SET state = 'expired'"));
  const select = pool.calls.find(call => call.text.includes("WHERE id = $1 AND viewer_id = $2"));
  assert.ok(update);
  assert.ok(select);
  assert.deepEqual(select.values, ["grant-1", "viewer-1", "2026-12-25T10:01:00.000Z"]);
});

test("grant revocation requires an explicit scope and supports asset-specific invalidation", async () => {
  const pool = createPool(() => ({ rows: [], rowCount: 2 }));
  const repository = new PostgresCreatorLibraryAccessRepository({ pool });
  await assert.rejects(repository.revokeDownloadGrants({ now: grantRow.created_at }), /scope/);
  const count = await repository.revokeDownloadGrants({
    assetId: "video-1", creatorId: "creator-1", now: grantRow.created_at,
  });
  assert.equal(count, 2);
  const update = pool.calls.find(call => call.text.includes("SET state = 'revoked'"));
  assert.deepEqual(update.values, [grantRow.created_at, "creator-1", "video-1"]);
});

test("access audit is append-only through the repository and paginates by database cursor", async () => {
  const eventRow = {
    sequence: "42",
    occurred_at: "2026-12-25T10:00:00.000Z",
    creator_id: "creator-1",
    asset_id: "video-1",
    actor_id: "viewer-1",
    action: "playback_read",
    decision: "allow",
    reason_code: "playback_session_valid",
    http_status: 206,
    method: "GET",
    range_requested: true,
  };
  const pool = createPool((sql) => {
    if (sql.includes("INSERT INTO private_media.creator_library_access_audit")) return { rows: [eventRow], rowCount: 1 };
    if (sql.includes("SELECT count(*)")) return { rows: [{ retained_events: "9" }], rowCount: 1 };
    if (sql.includes("FROM private_media.creator_library_access_audit")) return { rows: [eventRow], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const repository = new PostgresCreatorLibraryAccessRepository({ pool });
  const appended = await repository.appendAccessAudit({
    occurredAt: eventRow.occurred_at, creatorId: "creator-1", assetId: "video-1",
    actorId: "viewer-1", action: "playback_read", decision: "allow",
    reasonCode: "playback_session_valid", httpStatus: 206, method: "GET", rangeRequested: true,
  });
  assert.equal(appended.sequence, "42");
  const page = await repository.listAccessAudit({ creatorId: "creator-1", before: "100", limit: 1 });
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].sequence, "42");
  assert.equal(page.retainedEvents, 9);
  assert.equal(page.hasMore, false);
  const query = pool.calls.find(call => call.text.includes("ORDER BY sequence DESC"));
  assert.deepEqual(query.values, ["creator-1", "100", 2]);
  assert.ok(!pool.calls.some(call => /UPDATE|DELETE/.test(call.text) && call.text.includes("creator_library_access_audit")));
});

test("audit validation rejects unsupported methods and malformed cursors", async () => {
  const pool = createPool();
  const repository = new PostgresCreatorLibraryAccessRepository({ pool });
  await assert.rejects(repository.appendAccessAudit({
    occurredAt: grantRow.created_at, action: "x", reasonCode: "x",
    decision: "allow", httpStatus: 200, method: "OPTIONS",
  }), /invalid/);
  await assert.rejects(repository.listAccessAudit({ creatorId: "creator-1", before: "0", limit: 10 }), /cursor/);
  assert.equal(pool.calls.length, 0);
});
