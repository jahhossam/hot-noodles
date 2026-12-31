import test from "node:test";
import assert from "node:assert/strict";
import { PostgresCreatorLibraryPlaybackSessionRepository } from "../src/postgres-creator-library-playback-session-repository.js";

const viewerId = "33333333-3333-4333-8333-333333333333";
const creatorId = "11111111-1111-4111-8111-111111111111";
const assetId = "55555555-5555-4555-8555-555555555555";
const projectRef = "project";

function poolFor(responder) {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          return responder(sql, values);
        },
        release() {},
      };
    },
  };
}

test("creates a durable session and stores only a SHA-256 token hash", async () => {
  const pool = poolFor(sql => sql.includes("create_creator_library_playback_session")
    ? { rows: [{ created: true }] } : { rows: [] });
  const repository = new PostgresCreatorLibraryPlaybackSessionRepository({
    pool, now: () => new Date("2026-12-31T10:00:00.000Z"),
  });
  const session = await repository.create({ viewerId, creatorId, assetId, projectRef });
  assert.match(session.token, /^[A-Za-z0-9_-]{40,60}$/);
  assert.equal(session.idleExpiresAt, "2026-12-31T10:02:00.000Z");
  assert.equal(session.absoluteExpiresAt, "2026-12-31T14:00:00.000Z");
  const call = pool.calls.find(item => item.sql.includes("create_creator_library_playback_session"));
  assert.equal(call.values[1], viewerId);
  assert.equal(call.values[2], creatorId);
  assert.equal(call.values[3], assetId);
  assert.equal(call.values[4].length, 32);
  assert.notEqual(call.values[4].toString("utf8"), session.token);
  assert.ok(pool.calls.some(item => item.sql.includes('SET LOCAL ROLE "private_media_gateway"')));
});

test("authorizes a cookie through the atomic repository function and returns its viewer binding", async () => {
  const pool = poolFor(sql => sql.includes("authorize_creator_library_playback_session")
    ? { rows: [{ viewer_id: viewerId, session_id: "66666666-6666-4666-8666-666666666666" }] }
    : { rows: [] });
  const repository = new PostgresCreatorLibraryPlaybackSessionRepository({
    pool, now: () => new Date("2026-12-31T10:01:00.000Z"),
  });
  const result = await repository.authorize({
    token: "a".repeat(43), creatorId, assetId,
  });
  assert.equal(result.viewerId, viewerId);
  const call = pool.calls.find(item => item.sql.includes("authorize_creator_library_playback_session"));
  assert.equal(call.values[0].length, 32);
  assert.equal(call.values[1], creatorId);
  assert.equal(call.values[2], assetId);
});

test("rejects malformed cookie secrets without database access", async () => {
  const pool = poolFor(() => ({ rows: [] }));
  const repository = new PostgresCreatorLibraryPlaybackSessionRepository({ pool });
  assert.equal(await repository.authorize({ token: "not-a-token", creatorId, assetId }), null);
  assert.equal(pool.calls.length, 0);
});

test("revokes only the exact viewer, creator and asset session", async () => {
  const pool = poolFor(sql => sql.includes("revoke_creator_library_playback_session")
    ? { rows: [{ revoked: true }] } : { rows: [] });
  const repository = new PostgresCreatorLibraryPlaybackSessionRepository({ pool });
  assert.equal(await repository.revoke({ token: "b".repeat(43), viewerId, creatorId, assetId }), true);
  const call = pool.calls.find(item => item.sql.includes("revoke_creator_library_playback_session"));
  assert.deepEqual(call.values.slice(1, 4), [viewerId, creatorId, assetId]);
});
