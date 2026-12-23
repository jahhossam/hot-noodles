import test from "node:test";
import assert from "node:assert/strict";
import { PostgresAccessRepository } from "../src/postgres-access-repository.js";
import { getMembershipState } from "../src/policy.js";

const NOW = "2026-12-23T12:00:00.000Z";
const HASH = "a".repeat(64);
const membershipRow = (overrides = {}) => ({
  member_id: "member-1",
  creator_id: "creator-1",
  status: "active",
  started_at: new Date("2026-12-20T12:00:00.000Z"),
  expires_at: new Date("2027-01-20T12:00:00.000Z"),
  suspended_at: null,
  revoked_at: null,
  ...overrides,
});
const sessionRow = (overrides = {}) => ({
  id: "session-1",
  viewer_id: "member-1",
  creator_id: "creator-1",
  asset_id: "asset-1",
  cookie_token_hash: Buffer.from(HASH, "hex"),
  state: "active",
  created_at: new Date("2026-12-23T11:55:00.000Z"),
  last_activity_at: new Date("2026-12-23T11:55:00.000Z"),
  idle_expires_at: new Date("2026-12-23T12:10:00.000Z"),
  absolute_expires_at: new Date("2026-12-23T13:00:00.000Z"),
  revoked_at: null,
  expired_at: null,
  ...overrides,
});
const sessionInput = (overrides = {}) => ({
  id: "session-1",
  actorId: "member-1",
  creatorId: "creator-1",
  assetId: "asset-1",
  cookieHash: HASH,
  state: "active",
  createdAt: "2026-12-23T12:00:00.000Z",
  lastActivityAt: "2026-12-23T12:00:00.000Z",
  expiresAt: "2026-12-23T12:10:00.000Z",
  absoluteExpiresAt: "2026-12-23T13:00:00.000Z",
  ...overrides,
});

class FakePool {
  constructor(handler) {
    this.handler = handler;
    this.calls = [];
    this.released = 0;
    this.client = {
      query: async (sql, values = []) => {
        this.calls.push({ sql: String(sql), values });
        return this.handler(String(sql), values);
      },
      release: () => { this.released += 1; },
    };
  }
  async connect() { return this.client; }
  async query(sql, values = []) {
    this.calls.push({ sql: String(sql), values, direct: true });
    return this.handler(String(sql), values);
  }
}

test("authorized session creation locks membership before inserting session", async () => {
  const pool = new FakePool(sql => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: 0 };
    if (sql.includes("creator_memberships") && sql.includes("FOR SHARE")) {
      return { rows: [{ status: "active", started_at: new Date("2026-12-20T12:00:00.000Z"), expires_at: new Date("2027-01-20T12:00:00.000Z") }] };
    }
    if (sql.includes("INSERT INTO private_media.playback_sessions")) {
      return { rows: [sessionRow()] };
    }
    throw new Error("Unexpected SQL: " + sql);
  });
  const repository = new PostgresAccessRepository({ pool });
  const result = await repository.createAuthorizedPlaybackSession(sessionInput(), NOW);
  assert.equal(result.id, "session-1");
  const membershipLock = pool.calls.findIndex(call => call.sql.includes("creator_memberships") && call.sql.includes("FOR SHARE"));
  const insert = pool.calls.findIndex(call => call.sql.includes("INSERT INTO private_media.playback_sessions"));
  assert.ok(membershipLock > 0 && insert > membershipLock);
  assert.equal(pool.calls[0].sql, "BEGIN");
  assert.equal(pool.calls.at(-1).sql, "COMMIT");
  assert.equal(pool.released, 1);
});

test("session creation fails closed when membership is expired", async () => {
  const pool = new FakePool(sql => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: 0 };
    if (sql.includes("creator_memberships")) {
      return { rows: [{ status: "active", started_at: new Date("2026-12-20T12:00:00.000Z"), expires_at: new Date("2026-12-23T11:59:59.000Z") }] };
    }
    throw new Error("Session insert must not run for expired membership.");
  });
  const repository = new PostgresAccessRepository({ pool });
  assert.equal(await repository.createAuthorizedPlaybackSession(sessionInput(), NOW), null);
  assert.equal(pool.calls.some(call => call.sql.includes("INSERT INTO")), false);
  assert.equal(pool.calls.at(-1).sql, "COMMIT");
});

test("media authorization locks membership before session and updates idle expiry", async () => {
  const pool = new FakePool(sql => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT creator_id FROM private_media.playback_sessions")) {
      return { rows: [{ creator_id: "creator-1" }] };
    }
    if (sql.includes("creator_memberships") && sql.includes("FOR SHARE")) {
      return { rows: [{ status: "active", started_at: new Date("2026-12-20T12:00:00.000Z"), expires_at: new Date("2027-01-20T12:00:00.000Z") }] };
    }
    if (sql.includes("FROM private_media.playback_sessions") && sql.includes("FOR UPDATE")) {
      return { rows: [sessionRow()] };
    }
    if (sql.includes("UPDATE private_media.playback_sessions") && sql.includes("idle_expires_at")) {
      return { rows: [sessionRow({ idle_expires_at: new Date("2026-12-23T12:10:00.000Z") })] };
    }
    throw new Error("Unexpected SQL: " + sql);
  });
  const repository = new PostgresAccessRepository({ pool });
  const result = await repository.authorizePlaybackRequest({
    sessionId: "session-1", actorId: "member-1", assetId: "asset-1",
    now: NOW, idleTtlMs: 10 * 60 * 1000,
  });
  assert.equal(result.expiresAt, "2026-12-23T12:10:00.000Z");
  const membershipLock = pool.calls.findIndex(call => call.sql.includes("creator_memberships") && call.sql.includes("FOR SHARE"));
  const sessionLock = pool.calls.findIndex(call => call.sql.includes("FROM private_media.playback_sessions") && call.sql.includes("FOR UPDATE"));
  assert.ok(membershipLock > 0 && sessionLock > membershipLock);
});

test("renewal locks membership before session and performs revoke plus insert in one transaction", async () => {
  const pool = new FakePool(sql => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT creator_id FROM private_media.playback_sessions")) {
      return { rows: [{ creator_id: "creator-1" }] };
    }
    if (sql.includes("creator_memberships") && sql.includes("FOR SHARE")) {
      return { rows: [{ status: "active", started_at: new Date("2026-12-20T12:00:00.000Z"), expires_at: new Date("2027-01-20T12:00:00.000Z") }] };
    }
    if (sql.includes("FROM private_media.playback_sessions") && sql.includes("FOR UPDATE")) {
      return { rows: [sessionRow()] };
    }
    if (sql.includes("UPDATE private_media.playback_sessions") && sql.includes("revoked_at")) {
      return { rows: [sessionRow({ state: "revoked", revoked_at: new Date(NOW) })] };
    }
    if (sql.includes("INSERT INTO private_media.playback_sessions")) {
      return { rows: [sessionRow({ id: "session-2" })] };
    }
    throw new Error("Unexpected SQL: " + sql);
  });
  const repository = new PostgresAccessRepository({ pool });
  const result = await repository.rotatePlaybackSession({
    previousSessionId: "session-1", actorId: "member-1",
    replacement: sessionInput({ id: "session-2" }), now: NOW,
  });
  assert.equal(result.previous.state, "revoked");
  assert.equal(result.replacement.id, "session-2");
  const membershipLock = pool.calls.findIndex(call => call.sql.includes("creator_memberships") && call.sql.includes("FOR SHARE"));
  const sessionLock = pool.calls.findIndex(call => call.sql.includes("FROM private_media.playback_sessions") && call.sql.includes("FOR UPDATE"));
  const revoke = pool.calls.findIndex(call => call.sql.includes("UPDATE private_media.playback_sessions") && call.sql.includes("revoked_at"));
  const insert = pool.calls.findIndex(call => call.sql.includes("INSERT INTO private_media.playback_sessions"));
  assert.ok(membershipLock < sessionLock && sessionLock < revoke && revoke < insert);
  assert.equal(pool.calls.at(-1).sql, "COMMIT");
});

test("membership suspension updates membership then revokes sessions in the same transaction", async () => {
  const pool = new FakePool(sql => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: 0 };
    if (sql.includes("creator_memberships") && sql.includes("FOR UPDATE")) {
      return { rows: [membershipRow()] };
    }
    if (sql.includes("UPDATE private_media.creator_memberships")) {
      return { rows: [membershipRow({ status: "suspended", suspended_at: new Date(NOW) })] };
    }
    if (sql.includes("UPDATE private_media.playback_sessions")) return { rows: [], rowCount: 3 };
    throw new Error("Unexpected SQL: " + sql);
  });
  const repository = new PostgresAccessRepository({ pool });
  const result = await repository.transitionMembership({
    memberId: "member-1", creatorId: "creator-1", status: "suspended", now: NOW,
  });
  assert.equal(result.status, "suspended");
  const lock = pool.calls.findIndex(call => call.sql.includes("creator_memberships") && call.sql.includes("FOR UPDATE"));
  const updateMembership = pool.calls.findIndex(call => call.sql.includes("UPDATE private_media.creator_memberships"));
  const revokeSessions = pool.calls.findIndex(call => call.sql.includes("UPDATE private_media.playback_sessions"));
  assert.ok(lock < updateMembership && updateMembership < revokeSessions);
});

test("database failures roll back and release the connection", async () => {
  const pool = new FakePool(sql => {
    if (sql === "BEGIN") return { rows: [] };
    if (sql.includes("INSERT INTO private_media.playback_sessions")) throw new Error("synthetic database failure");
    if (sql === "ROLLBACK") return { rows: [] };
    throw new Error("Unexpected SQL: " + sql);
  });
  const repository = new PostgresAccessRepository({ pool });
  await assert.rejects(repository.createPlaybackSession(sessionInput()), /synthetic database failure/);
  assert.ok(pool.calls.some(call => call.sql === "ROLLBACK"));
  assert.equal(pool.calls.some(call => call.sql === "COMMIT"), false);
  assert.equal(pool.released, 1);
});

test("membership state helper accepts Date/ISO timestamps and enforces start and expiry", () => {
  assert.equal(getMembershipState({ status: "active", expiresAt: "2026-12-23T11:59:59.000Z" }, NOW), "expired");
  assert.equal(getMembershipState({ status: "active", expiresAt: new Date("2027-01-20T12:00:00.000Z") }, NOW), "active");
  assert.equal(getMembershipState({ status: "suspended", expiresAt: "2027-01-20T12:00:00.000Z" }, NOW), "suspended");
  assert.equal(getMembershipState({ status: "active", startedAt: "2026-12-23T12:00:01.000Z", expiresAt: "2027-01-20T12:00:00.000Z" }, NOW), "not_started");
});
