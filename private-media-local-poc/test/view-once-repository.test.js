import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryViewOnceRepository } from "../src/view-once-repository.js";

const T0 = "2026-12-24T10:00:00.000Z";
const plus = (ms, base = T0) => new Date(Date.parse(base) + ms).toISOString();
async function fixture() {
  const repository = new InMemoryViewOnceRepository();
  await repository.createStatus({ statusId: "status-a", ownerId: "owner-a", now: T0 });
  await repository.publishClip({
    statusId: "status-a", ownerId: "owner-a", clipId: "clip-a",
    objectKey: "view-once/owner-a/clip-a.mp4", durationMs: 10_000, publishedAt: T0,
  });
  return repository;
}

test("publishes clips with an independent twelve-hour expiry", async () => {
  const repository = await fixture();
  await repository.publishClip({
    statusId: "status-a", ownerId: "owner-a", clipId: "clip-b",
    objectKey: "view-once/owner-a/clip-b.mp4", durationMs: 4_000,
    publishedAt: plus(60 * 60 * 1000),
  });
  const rail = await repository.listRail({ viewerId: "viewer-a", now: plus(11 * 60 * 60 * 1000) });
  assert.equal(rail[0].availableClipCount, 2);
  const later = await repository.listRail({ viewerId: "viewer-a", now: plus(12 * 60 * 60 * 1000 + 1) });
  assert.deepEqual(later[0].clipIds, ["clip-b"]);
  assert.equal((await repository.listRail({ viewerId: "viewer-a", now: plus(13 * 60 * 60 * 1000 + 1) })).length, 0);
});

test("enforces six unexpired clips per owner status and ten-second maximum", async () => {
  const repository = new InMemoryViewOnceRepository();
  await repository.createStatus({ statusId: "s", ownerId: "o", now: T0 });
  for (let i = 0; i < 6; i++) {
    await repository.publishClip({
      statusId: "s", ownerId: "o", clipId: "c" + i, objectKey: "private/c" + i,
      durationMs: 10_000, publishedAt: plus(i * 1000),
    });
  }
  await assert.rejects(repository.publishClip({
    statusId: "s", ownerId: "o", clipId: "c6", objectKey: "private/c6",
    durationMs: 1000, publishedAt: plus(7000),
  }), /six/);
  await assert.rejects(repository.publishClip({
    statusId: "s", ownerId: "o", clipId: "too-long", objectKey: "private/too-long",
    durationMs: 10_001, publishedAt: plus(8000),
  }), /10 seconds/);
});

test("only the owner can publish or remove clips", async () => {
  const repository = await fixture();
  assert.equal(await repository.removeClip({ ownerId: "attacker", clipId: "clip-a", now: T0 }), null);
  assert.equal((await repository.listRail({ viewerId: "viewer-a", now: T0 }))[0].availableClipCount, 1);
  const removed = await repository.removeClip({ ownerId: "owner-a", clipId: "clip-a", now: T0 });
  assert.equal(removed.state, "removed");
  assert.equal(await repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "blocked", now: T0 }), null);
});

test("claim is exclusive across devices and completion consumes exactly once", async () => {
  const repository = await fixture();
  const attempts = await Promise.all([
    repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-1", cookieTokenHash: "a".repeat(64), now: T0 }),
    repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-2", cookieTokenHash: "b".repeat(64), now: T0 }),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  const winner = attempts.find(Boolean);
  assert.ok(await repository.startPlaybackByCookie({
    clipId: "clip-a", cookieTokenHash: winner.cookieTokenHash, now: T0,
  }));
  assert.equal(await repository.getActiveClaimByCookie({
    clipId: "clip-a", cookieTokenHash: "f".repeat(64), now: T0,
  }), null);
  assert.equal(await repository.completeClipViewByCookie({
    clipId: "clip-a", cookieTokenHash: winner.cookieTokenHash, now: plus(8999),
  }), null);
  const completed = await repository.completeClipViewByCookie({
    clipId: "clip-a", cookieTokenHash: winner.cookieTokenHash, now: plus(9000),
  });
  assert.equal(completed.state, "completed");
  assert.equal(await repository.claimClip({
    viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-3", now: plus(11_000),
  }), null);
  assert.equal(await repository.getActiveClaimByCookie({
    clipId: "clip-a", cookieTokenHash: winner.cookieTokenHash, now: plus(11_000),
  }), null);
  assert.equal((await repository.listRail({ viewerId: "viewer-a", now: plus(11_000) })).length, 0);
});

test("interrupted playback can be retried after release or lease expiry", async () => {
  const repository = await fixture();
  assert.ok(await repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-1", now: T0 }));
  assert.equal(await repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-2", now: plus(1000) }), null);
  assert.equal(await repository.releaseInterruptedClaim({
    viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-1", now: plus(2000),
  }), true);
  assert.ok(await repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-2", now: plus(2001) }));
  assert.ok(await repository.claimClip({
    viewerId: "viewer-b", clipId: "clip-a", leaseId: "lease-b", now: plus(2001),
  }));
  assert.ok(await repository.claimClip({
    viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease-3", now: plus(123_000),
  }));
});

test("owner cannot consume own status and expired or removed clips cannot be claimed", async () => {
  const repository = await fixture();
  assert.equal(await repository.claimClip({ viewerId: "owner-a", clipId: "clip-a", leaseId: "x", now: T0 }), null);
  assert.equal(await repository.claimClip({
    viewerId: "viewer-a", clipId: "clip-a", leaseId: "x", now: plus(12 * 60 * 60 * 1000),
  }), null);
});

test("private replies are visible only to their sender and the clip owner", async () => {
  const repository = await fixture();
  const claim = await repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease", cookieTokenHash: "c".repeat(64), now: T0 });
  assert.ok(claim);
  assert.ok(await repository.sendPrivateReply({
    clipId: "clip-a", senderId: "viewer-a", replyId: "reply-a", text: "Nice moment", now: T0,
  }));
  assert.equal((await repository.listPrivateReplies({ actorId: "owner-a", clipId: "clip-a" })).length, 1);
  assert.equal((await repository.listPrivateReplies({ actorId: "viewer-a", clipId: "clip-a" })).length, 1);
  assert.equal((await repository.listPrivateReplies({ actorId: "viewer-b", clipId: "clip-a" })).length, 0);
  assert.equal((await repository.listPrivateReplies({ actorId: "stranger", clipId: "clip-a" })).length, 0);
});

test("upload sessions enforce owner scope and compare-and-set lifecycle transitions", async () => {
  const repository = await fixture();
  const session = await repository.createUploadSession({
    sessionId: "upload-session-a", assetId: "asset-a", ownerId: "owner-a",
    statusId: "status-a", expectedSize: 1000, expectedSha256: "a".repeat(64),
    durationMs: 5_000, contentType: "video/mp4",
    stagingObjectKey: "staging/view-once/upload-session-a",
    now: T0, expiresAt: plus(60 * 60 * 1000),
  });
  assert.equal(session.state, "created");
  assert.equal(await repository.getUploadSession({ sessionId: session.id, ownerId: "other-owner" }), null);

  const receiving = await repository.transitionUploadSession({
    sessionId: session.id, ownerId: "owner-a", fromState: "created", toState: "receiving", now: plus(1),
  });
  assert.equal(receiving.state, "receiving");
  assert.equal(await repository.transitionUploadSession({
    sessionId: session.id, ownerId: "owner-a", fromState: "created", toState: "receiving", now: plus(2),
  }), null);

  const uploaded = await repository.transitionUploadSession({
    sessionId: session.id, ownerId: "owner-a", fromState: "receiving", toState: "uploaded",
    patch: { uploadedSize: 1000, actualSha256: "a".repeat(64) }, now: plus(3),
  });
  assert.equal(uploaded.state, "uploaded");

  const finalizing = await repository.transitionUploadSession({
    sessionId: session.id, ownerId: "owner-a", fromState: "uploaded", toState: "finalizing", now: plus(4),
  });
  assert.equal(finalizing.state, "finalizing");
  const recoveryAttempts = await Promise.all([
    repository.reclaimStaleFinalizingUploadSession({
      sessionId: session.id, ownerId: "owner-a", now: plus(5 * 60 * 1000 + 4), staleAfterMs: 5 * 60 * 1000,
    }),
    repository.reclaimStaleFinalizingUploadSession({
      sessionId: session.id, ownerId: "owner-a", now: plus(5 * 60 * 1000 + 4), staleAfterMs: 5 * 60 * 1000,
    }),
  ]);
  assert.equal(recoveryAttempts.filter(Boolean).length, 1);
  const recoveryLease = recoveryAttempts.find(Boolean);
  const finalizedAt = plus(5 * 60 * 1000 + 5);
  const finalizedSession = await repository.finalizeUploadSessionAndEnqueueJob({
    sessionId: session.id, ownerId: "owner-a",
    patch: {
      finalObjectKey: "private/view-once/asset-a.mp4",
      coverObjectKey: "private/view-once-covers/asset-a.jpg",
      finalizedAt,
    },
    now: finalizedAt,
  });
  assert.equal(recoveryLease.state, "finalizing");
  assert.equal(finalizedSession.state, "finalized");
  const queuedJob = await repository.getProcessingJobForUploadSession(session.id);
  assert.equal(queuedJob.state, "queued");
  assert.equal(queuedJob.attempts, 0);
  assert.equal(await repository.finalizeUploadSessionAndEnqueueJob({
    sessionId: session.id, ownerId: "owner-a",
    patch: {
      finalObjectKey: "private/view-once/asset-a.mp4",
      coverObjectKey: "private/view-once-covers/asset-a.jpg",
      finalizedAt,
    },
    now: finalizedAt,
  }), null);
  assert.equal((await repository.getProcessingJobForUploadSession(session.id)).id, queuedJob.id);

  const validated = await repository.transitionUploadSession({
    sessionId: session.id, ownerId: "owner-a", fromState: "finalized", toState: "processed", patch: {
      processedObjectKey: "private/view-once-processed/asset-a.mp4",
      posterObjectKey: "private/view-once-posters/asset-a.jpg",
      processedSize: 900, processedSha256: "b".repeat(64),
      posterSize: 120, posterSha256: "c".repeat(64), processedDurationMs: 5000,
    }, now: plus(6),
  });
  assert.equal(validated.state, "processed");
  const approved = await repository.transitionUploadSession({
    sessionId: session.id, ownerId: "owner-a", fromState: "processed", toState: "validated", now: plus(7),
  });
  assert.equal(approved.state, "validated");
  const publishedClip = await repository.publishUploadSession({
    sessionId: session.id, ownerId: "owner-a", now: plus(7),
  });
  assert.equal(publishedClip.id, "asset-a");
  assert.equal(publishedClip.objectKey, "private/view-once-processed/asset-a.mp4");
  assert.equal(publishedClip.coverObjectKey, "private/view-once-posters/asset-a.jpg");
  assert.equal(publishedClip.byteSize, 900);
  assert.equal(publishedClip.sha256, "b".repeat(64));
  assert.equal((await repository.getUploadSessionByAssetId({ assetId: "asset-a", ownerId: "owner-a" })).state, "published");
});

test("expired reservations cannot send replies, but completed viewers retain private reply access", async () => {
  const repository = await fixture();
  const expired = await repository.claimClip({
    viewerId: "viewer-a", clipId: "clip-a", leaseId: "expired-lease",
    cookieTokenHash: "e".repeat(64), now: T0, leaseMs: 1_000,
  });
  assert.ok(expired);
  assert.equal(await repository.sendPrivateReply({
    clipId: "clip-a", senderId: "viewer-a", replyId: "expired-reply",
    text: "Too late", now: plus(1_001),
  }), null);

  const completed = await repository.claimClip({
    viewerId: "viewer-b", clipId: "clip-a", leaseId: "completed-lease",
    cookieTokenHash: "f".repeat(64), now: T0, leaseMs: 20_000,
  });
  assert.ok(completed);
  assert.ok(await repository.startPlaybackByCookie({
    clipId: "clip-a", cookieTokenHash: completed.cookieTokenHash, now: T0,
  }));
  assert.ok(await repository.completeClipView({
    viewerId: "viewer-b", clipId: "clip-a", leaseId: completed.leaseId,
    now: plus(10_000), playbackCompleted: true,
  }));
  assert.ok(await repository.sendPrivateReply({
    clipId: "clip-a", senderId: "viewer-b", replyId: "completed-reply",
    text: "Watched it", now: plus(21_000),
  }));
});

test("a new repository instance has no previous claims or private replies", async () => {
  const repository = await fixture();
  const claim = await repository.claimClip({ viewerId: "viewer-a", clipId: "clip-a", leaseId: "lease", cookieTokenHash: "d".repeat(64), now: T0 });
  await repository.startPlaybackByCookie({
    clipId: "clip-a", cookieTokenHash: claim.cookieTokenHash, now: T0,
  });
  await repository.completeClipView({
    viewerId: "viewer-a", clipId: "clip-a", leaseId: claim.leaseId,
    now: plus(10_000), playbackCompleted: true,
  });
  const restarted = new InMemoryViewOnceRepository();
  assert.equal((await restarted.listRail({ viewerId: "viewer-a", now: plus(11_000) })).length, 0);
});
