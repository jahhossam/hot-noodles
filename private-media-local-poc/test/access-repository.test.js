import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryAccessRepository } from "../src/access-repository.js";

const NOW = "2026-12-23T12:00:00.000Z";
const membership = {
  memberId: "member-a",
  creatorId: "creator-a",
  status: "active",
  expiresAt: "2027-01-23T12:00:00.000Z",
};
const session = (overrides = {}) => ({
  id: "session-a",
  actorId: "member-a",
  creatorId: "creator-a",
  assetId: "asset-a",
  state: "active",
  createdAt: NOW,
  lastActivityAt: NOW,
  expiresAt: "2026-12-23T12:10:00.000Z",
  absoluteExpiresAt: "2026-12-23T13:00:00.000Z",
  cookieHash: "hash-only-not-a-real-secret",
  ...overrides,
});

test("repository scopes membership lookup by both member and creator", async () => {
  const repository = new InMemoryAccessRepository({ memberships: [membership] });
  assert.equal((await repository.getMembership("member-a", "creator-a")).status, "active");
  assert.equal(await repository.getMembership("member-a", "creator-b"), null);
  assert.equal(await repository.getMembership("member-b", "creator-a"), null);
});

test("session touch extends idle expiry but never the absolute expiry", async () => {
  const repository = new InMemoryAccessRepository({ playbackSessions: [session()] });
  const touched = await repository.touchPlaybackSession({
    sessionId: "session-a",
    actorId: "member-a",
    now: "2026-12-23T12:09:00.000Z",
    idleTtlMs: 10 * 60 * 1000,
  });
  assert.equal(touched.expiresAt, "2026-12-23T12:19:00.000Z");

  const absoluteLimitRepository = new InMemoryAccessRepository({
    playbackSessions: [session({
      id: "absolute-session",
      expiresAt: "2026-12-23T12:59:30.000Z",
    })],
  });
  const nearAbsoluteLimit = await absoluteLimitRepository.touchPlaybackSession({
    sessionId: "absolute-session",
    actorId: "member-a",
    now: "2026-12-23T12:59:00.000Z",
    idleTtlMs: 10 * 60 * 1000,
  });
  assert.equal(nearAbsoluteLimit.expiresAt, "2026-12-23T13:00:00.000Z");
});

test("session touch rejects wrong viewers and marks expired sessions", async () => {
  const repository = new InMemoryAccessRepository({ playbackSessions: [session()] });
  assert.equal(await repository.touchPlaybackSession({
    sessionId: "session-a", actorId: "another-member",
    now: NOW, idleTtlMs: 60_000,
  }), null);
  assert.equal(await repository.touchPlaybackSession({
    sessionId: "session-a", actorId: "member-a",
    now: "2026-12-23T12:11:00.000Z", idleTtlMs: 60_000,
  }), null);
  assert.equal((await repository.getPlaybackSession("session-a")).state, "expired");
});

test("concurrent renewal attempts allow exactly one atomic rotation", async () => {
  const repository = new InMemoryAccessRepository({ playbackSessions: [session()] });
  const replacement = session({
    id: "session-b",
    createdAt: "2026-12-23T12:05:00.000Z",
    lastActivityAt: "2026-12-23T12:05:00.000Z",
    expiresAt: "2026-12-23T12:15:00.000Z",
  });
  const attempts = await Promise.all([
    repository.rotatePlaybackSession({
      previousSessionId: "session-a", actorId: "member-a", replacement,
      now: "2026-12-23T12:05:00.000Z",
    }),
    repository.rotatePlaybackSession({
      previousSessionId: "session-a", actorId: "member-a",
      replacement: { ...replacement, id: "session-c" },
      now: "2026-12-23T12:05:00.000Z",
    }),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal((await repository.getPlaybackSession("session-a")).state, "revoked");
});

test("suspending or revoking a membership invalidates all sessions for that creator", async () => {
  const repository = new InMemoryAccessRepository({
    memberships: [membership],
    playbackSessions: [
      session(),
      session({ id: "other-creator", creatorId: "creator-b" }),
      session({ id: "other-viewer", actorId: "member-b" }),
    ],
  });
  const changed = await repository.transitionMembership({
    memberId: "member-a", creatorId: "creator-a", status: "suspended", now: NOW,
  });
  assert.equal(changed.status, "suspended");
  assert.equal((await repository.getPlaybackSession("session-a")).state, "revoked");
  assert.equal((await repository.getPlaybackSession("other-creator")).state, "active");
  assert.equal((await repository.getPlaybackSession("other-viewer")).state, "active");

  await repository.transitionMembership({
    memberId: "member-a", creatorId: "creator-a", status: "active",
    now: "2026-12-23T12:01:00.000Z",
  });
  assert.equal((await repository.getPlaybackSession("session-a")).state, "revoked");
});

test("membership revocation is terminal and expiry cannot be reinstated", async () => {
  const repository = new InMemoryAccessRepository({
    memberships: [
      membership,
      { ...membership, memberId: "expired-member", expiresAt: "2026-12-23T11:00:00.000Z" },
    ],
  });
  await repository.transitionMembership({
    memberId: "member-a", creatorId: "creator-a", status: "revoked", now: NOW,
  });
  await assert.rejects(repository.transitionMembership({
    memberId: "member-a", creatorId: "creator-a", status: "active", now: NOW,
  }), /terminal/);
  await assert.rejects(repository.transitionMembership({
    memberId: "expired-member", creatorId: "creator-a", status: "active", now: NOW,
  }), /Expired/);
});

test("every media request atomically checks current membership and advances idle expiry", async () => {
  const repository = new InMemoryAccessRepository({
    memberships: [membership],
    playbackSessions: [session()],
  });
  const authorized = await repository.authorizePlaybackRequest({
    sessionId: "session-a",
    actorId: "member-a",
    assetId: "asset-a",
    now: "2026-12-23T12:09:00.000Z",
    idleTtlMs: 10 * 60 * 1000,
  });
  assert.equal(authorized.expiresAt, "2026-12-23T12:19:00.000Z");

  await repository.transitionMembership({
    memberId: "member-a", creatorId: "creator-a", status: "suspended", now: NOW,
  });
  assert.equal(await repository.authorizePlaybackRequest({
    sessionId: "session-a", actorId: "member-a", assetId: "asset-a",
    now: "2026-12-23T12:09:30.000Z", idleTtlMs: 10 * 60 * 1000,
  }), null);
});

test("a new process-local repository has no prior sessions or memberships", async () => {
  const firstProcess = new InMemoryAccessRepository({
    memberships: [membership], playbackSessions: [session()],
  });
  assert.ok(await firstProcess.getPlaybackSession("session-a"));
  const restartedProcess = new InMemoryAccessRepository();
  assert.equal(await restartedProcess.getPlaybackSession("session-a"), null);
  assert.equal(await restartedProcess.getMembership("member-a", "creator-a"), null);
});

test("playback session creation atomically requires a current creator membership", async () => {
  const repository = new InMemoryAccessRepository({ memberships: [membership] });
  const validSession = session();
  assert.ok(await repository.createAuthorizedPlaybackSession(validSession, NOW));
  const denied = session({ id: "session-without-membership", actorId: "member-b" });
  assert.equal(await repository.createAuthorizedPlaybackSession(denied, NOW), null);

  await repository.transitionMembership({
    memberId: "member-a", creatorId: "creator-a", status: "revoked", now: NOW,
  });
  const afterRevocation = session({ id: "session-after-revoke" });
  assert.equal(await repository.createAuthorizedPlaybackSession(afterRevocation, NOW), null);
});

test("future-start memberships cannot create or authorize playback sessions", async () => {
  const futureMembership = {
    ...membership,
    startedAt: "2026-12-23T12:01:00.000Z",
  };
  const repository = new InMemoryAccessRepository({
    memberships: [futureMembership],
    playbackSessions: [session()],
  });
  assert.equal(await repository.createAuthorizedPlaybackSession(
    session({ id: "too-early-session" }), NOW,
  ), null);
  assert.equal(await repository.authorizePlaybackRequest({
    sessionId: "session-a", actorId: "member-a", assetId: "asset-a",
    now: NOW, idleTtlMs: 60_000,
  }), null);
});
