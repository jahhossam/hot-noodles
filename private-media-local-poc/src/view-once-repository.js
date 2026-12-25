import { randomUUID } from "node:crypto";

const clone = value => value == null ? value : structuredClone(value);
const clipClaimKey = (viewerId, clipId) => JSON.stringify([viewerId, clipId]);
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const MAX_CLIPS_PER_STATUS = 6;
const MAX_CLIP_DURATION_MS = 10_000;

/**
 * Disposable, process-local View Once state machine.
 * This is a reference adapter for deterministic tests only. Production must
 * implement each state transition transactionally in the private gateway.
 */
export class InMemoryViewOnceRepository {
  #statuses = new Map();
  #clips = new Map();
  #claims = new Map();
  #replies = new Map();
  #uploadSessions = new Map();
  #processingJobs = new Map();
  #tail = Promise.resolve();

  #exclusive(operation) {
    const result = this.#tail.then(operation);
    this.#tail = result.catch(() => {});
    return result;
  }

  async createStatus({ statusId, ownerId, now }) {
    return this.#exclusive(() => {
      if (!statusId || !ownerId || this.#statuses.has(statusId)) {
        throw new Error("Status ID and owner are required and status IDs must be unique.");
      }
      const createdAt = new Date(now).getTime();
      if (!Number.isFinite(createdAt)) throw new Error("A valid publication timestamp is required.");
      const status = { id: statusId, ownerId, createdAt: new Date(createdAt).toISOString(), state: "active" };
      this.#statuses.set(statusId, status);
      return clone(status);
    });
  }

  async reclaimStaleFinalizingUploadSession({ sessionId, ownerId, now, staleAfterMs = 120_000 }) {
    return this.#exclusive(() => {
      const session = this.#uploadSessions.get(sessionId);
      const instant = new Date(now).getTime();
      if (!session || session.ownerId !== ownerId || session.state !== "finalizing" ||
          !Number.isFinite(instant) || !Number.isInteger(staleAfterMs) || staleAfterMs < 30_000 ||
          Date.parse(session.updatedAt) > instant - staleAfterMs) return null;
      session.updatedAt = new Date(instant).toISOString();
      return clone(session);
    });
  }

  async publishUploadSession({ sessionId, ownerId, now }) {
    return this.#exclusive(() => {
      const session = this.#uploadSessions.get(sessionId);
      if (!session || session.ownerId !== ownerId || session.state !== "validated") return null;
      const status = this.#statuses.get(session.statusId);
      if (!status || status.ownerId !== ownerId || status.state !== "active") return null;
      const published = new Date(now).getTime();
      if (!Number.isFinite(published) || published < Date.parse(status.createdAt)) {
        throw new Error("A valid View Once publication timestamp is required.");
      }
      const active = [...this.#clips.values()].filter(clip =>
        clip.statusId === session.statusId && clip.state === "published" && Date.parse(clip.expiresAt) > published);
      if (active.length >= MAX_CLIPS_PER_STATUS) throw new Error("A status can contain at most six unexpired clips.");
      if (this.#clips.has(session.assetId)) return null;
      const clip = {
        id: session.assetId, statusId: session.statusId, ownerId,
        objectKey: session.processedObjectKey, coverObjectKey: session.posterObjectKey,
        durationMs: session.processedDurationMs, byteSize: session.processedSize,
        sha256: session.processedSha256, contentType: "video/mp4",
        publishedAt: new Date(published).toISOString(),
        expiresAt: new Date(published + TWELVE_HOURS_MS).toISOString(),
        state: "published",
      };
      this.#clips.set(clip.id, clip);
      session.state = "published";
      session.publishedClipId = clip.id;
      session.publishedAt = clip.publishedAt;
      session.updatedAt = clip.publishedAt;
      return clone(clip);
    });
  }

  async publishClip({ statusId, ownerId, clipId, objectKey, coverObjectKey = null, durationMs, byteSize = 1, sha256 = null, contentType = "application/octet-stream", publishedAt }) {
    return this.#exclusive(() => {
      const status = this.#statuses.get(statusId);
      if (!status || status.ownerId !== ownerId || status.state !== "active") return null;
      if (!clipId || this.#clips.has(clipId) || typeof objectKey !== "string" ||
          !objectKey || objectKey.startsWith("/") || objectKey.split("/").some(p => !p || p === "." || p === "..")) {
        throw new Error("Clip ID and a normalized private object key are required.");
      }
      if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > MAX_CLIP_DURATION_MS) {
        throw new Error("View Once clips must be between 1 ms and 10 seconds.");
      }
      const activeClips = [...this.#clips.values()].filter(c =>
        c.statusId === statusId && c.state === "published" && Date.parse(c.expiresAt) > Date.parse(publishedAt));
      if (activeClips.length >= MAX_CLIPS_PER_STATUS) throw new Error("A status can contain at most six unexpired clips.");
      const published = new Date(publishedAt).getTime();
      if (!Number.isFinite(published) || published < Date.parse(status.createdAt)) {
        throw new Error("Clip publication time must be valid and cannot precede its status.");
      }
      const clip = {
        id: clipId, statusId, ownerId, objectKey, coverObjectKey,
        durationMs, byteSize, sha256, contentType,
        publishedAt: new Date(published).toISOString(),
        expiresAt: new Date(published + TWELVE_HOURS_MS).toISOString(),
        state: "published",
      };
      this.#clips.set(clipId, clip);
      return clone(clip);
    });
  }

  async removeClip({ ownerId, clipId, now }) {
    return this.#exclusive(() => {
      const clip = this.#clips.get(clipId);
      if (!clip || clip.ownerId !== ownerId) return null;
      clip.state = "removed";
      clip.removedAt = new Date(now).toISOString();
      return clone(clip);
    });
  }

  async listRail({ viewerId, now }) {
    const instant = new Date(now).getTime();
    if (!Number.isFinite(instant)) throw new Error("A valid current timestamp is required.");
    const result = [];
    for (const status of this.#statuses.values()) {
      const clips = [...this.#clips.values()].filter(c =>
        c.statusId === status.id && c.state === "published" && Date.parse(c.expiresAt) > instant);
      const unseen = status.ownerId === viewerId ? clips : clips.filter(c =>
        this.#claims.get(clipClaimKey(viewerId, c.id))?.state !== "completed");
      if (unseen.length) result.push({
        statusId: status.id, ownerId: status.ownerId,
        availableClipCount: unseen.length,
        clipIds: unseen.map(c => c.id),
        clips: unseen.map(c => ({
          clipId: c.id,
          durationMs: c.durationMs,
          publishedAt: c.publishedAt,
          expiresAt: c.expiresAt,
        })),
      });
    }
    return result;
  }

  async claimClip({ viewerId, clipId, leaseId, cookieTokenHash = null, now, leaseMs = 30_000 }) {
    return this.#exclusive(() => {
      const clip = this.#clips.get(clipId);
      const instant = new Date(now).getTime();
      if (!viewerId || !leaseId || !Number.isFinite(instant) ||
          !Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 120_000) {
        throw new Error("A viewer, lease ID, valid time and bounded lease duration are required.");
      }
      if (!clip || clip.state !== "published" || Date.parse(clip.expiresAt) <= instant || clip.ownerId === viewerId) return null;
      const key = clipClaimKey(viewerId, clipId);
      const previous = this.#claims.get(key);
      if (previous?.state === "completed") return null;
      if (previous?.state === "reserved" && Date.parse(previous.leaseExpiresAt) > instant) return null;
      const claim = {
        viewerId, ownerId: clip.ownerId, clipId, state: "reserved", leaseId, cookieTokenHash,
        claimedAt: new Date(instant).toISOString(),
        playbackStartedAt: null,
        leaseExpiresAt: new Date(instant + leaseMs).toISOString(),
      };
      this.#claims.set(key, claim);
      return clone(claim);
    });
  }

  async getClip(clipId) {
    const clip = this.#clips.get(clipId);
    if (!clip) return null;
    return {
      ...clone(clip),
      id: clip.id,
      durationSeconds: clip.durationMs / 1000,
      lifecycleState: clip.state,
      product: "view_once",
    };
  }

  async getActiveClaim({ viewerId, clipId, now }) {
    const claim = this.#claims.get(clipClaimKey(viewerId, clipId));
    const instant = new Date(now).getTime();
    const clip = this.#clips.get(clipId);
    if (!Number.isFinite(instant) || !clip || clip.state !== "published" ||
        Date.parse(clip.expiresAt) <= instant || claim?.state !== "reserved" ||
        Date.parse(claim.leaseExpiresAt) <= instant) return null;
    return clone(claim);
  }

  async getActiveClaimByCookie({ clipId, cookieTokenHash, now }) {
    const instant = new Date(now).getTime();
    if (!Number.isFinite(instant) || !cookieTokenHash) return null;
    const clip = this.#clips.get(clipId);
    if (!clip || clip.state !== "published" || Date.parse(clip.expiresAt) <= instant) return null;
    for (const claim of this.#claims.values()) {
      if (claim.clipId === clipId && claim.cookieTokenHash === cookieTokenHash &&
          claim.state === "reserved" && Date.parse(claim.leaseExpiresAt) > instant) {
        return clone(claim);
      }
    }
    return null;
  }

  async startPlaybackByCookie({ clipId, cookieTokenHash, now }) {
    const instant = new Date(now).getTime();
    if (!Number.isFinite(instant) || !cookieTokenHash) return null;
    const clip = this.#clips.get(clipId);
    if (!clip || clip.state !== "published" || Date.parse(clip.expiresAt) <= instant) return null;
    for (const claim of this.#claims.values()) {
      if (claim.clipId === clipId && claim.cookieTokenHash === cookieTokenHash &&
          claim.state === "reserved" && Date.parse(claim.leaseExpiresAt) > instant) {
        if (!claim.playbackStartedAt) claim.playbackStartedAt = new Date(instant).toISOString();
        return clone(claim);
      }
    }
    return null;
  }

  async getClaim({ viewerId, clipId }) {
    return clone(this.#claims.get(clipClaimKey(viewerId, clipId)) || null);
  }

  /** Called only by the trusted playback service after natural playback completion. */
  async completeClipView({ viewerId, clipId, leaseId, now, playbackCompleted }) {
    return this.#exclusive(() => {
      const instant = new Date(now).getTime();
      const claim = this.#claims.get(clipClaimKey(viewerId, clipId));
      const clip = this.#clips.get(clipId);
      if (!claim || claim.state !== "reserved" || claim.leaseId !== leaseId ||
          !Number.isFinite(instant) || Date.parse(claim.leaseExpiresAt) <= instant ||
          !clip || clip.state !== "published" || Date.parse(clip.expiresAt) <= instant ||
          !claim.playbackStartedAt || instant - Date.parse(claim.playbackStartedAt) < clip.durationMs * 0.9 ||
          playbackCompleted !== true) return null;
      claim.state = "completed";
      claim.completedAt = new Date(instant).toISOString();
      delete claim.leaseId;
      delete claim.leaseExpiresAt;
      delete claim.cookieTokenHash;
      return clone(claim);
    });
  }

  async completeClipViewByCookie({ clipId, cookieTokenHash, now }) {
    const instant = new Date(now).getTime();
    if (!Number.isFinite(instant) || !cookieTokenHash) return null;
    const clip = this.#clips.get(clipId);
    if (!clip || clip.state !== "published" || Date.parse(clip.expiresAt) <= instant) return null;
    for (const claim of this.#claims.values()) {
      if (claim.clipId === clipId && claim.cookieTokenHash === cookieTokenHash &&
          claim.state === "reserved" && claim.playbackStartedAt &&
          instant - Date.parse(claim.playbackStartedAt) >= clip.durationMs * 0.9 &&
          Date.parse(claim.leaseExpiresAt) > instant) {
        claim.state = "completed";
        claim.completedAt = new Date(instant).toISOString();
        delete claim.leaseId;
        delete claim.leaseExpiresAt;
        delete claim.cookieTokenHash;
        return clone(claim);
      }
    }
    return null;
  }

  async releaseInterruptedClaim({ viewerId, clipId, leaseId, now }) {
    return this.#exclusive(() => {
      const claim = this.#claims.get(clipClaimKey(viewerId, clipId));
      if (!claim || claim.state !== "reserved" || claim.leaseId !== leaseId) return false;
      claim.state = "available";
      claim.releasedAt = new Date(now).toISOString();
      delete claim.leaseId;
      delete claim.leaseExpiresAt;
      delete claim.cookieTokenHash;
      claim.playbackStartedAt = null;
      return true;
    });
  }

  async sendPrivateReply({ clipId, senderId, replyId, text, now }) {
    return this.#exclusive(() => {
      const clip = this.#clips.get(clipId);
      if (!clip || clip.state !== "published" || Date.parse(clip.expiresAt) <= Date.parse(now)) return null;
      if (!senderId || senderId === clip.ownerId || !replyId || this.#replies.has(replyId) ||
          typeof text !== "string" || !text.trim() || text.trim().length > 1000) {
        throw new Error("A unique reply ID and non-empty reply of at most 1000 characters are required.");
      }
      const claim = this.#claims.get(clipClaimKey(senderId, clipId));
      const instant = Date.parse(now);
      if (!claim || !["reserved", "completed"].includes(claim.state) ||
          (claim.state === "reserved" && Date.parse(claim.leaseExpiresAt) <= instant)) return null;
      const reply = {
        id: replyId, clipId, statusId: clip.statusId, ownerId: clip.ownerId,
        senderId, text: text.trim(), createdAt: new Date(now).toISOString(),
      };
      this.#replies.set(replyId, reply);
      return clone(reply);
    });
  }

  async createUploadSession({
    sessionId, assetId, ownerId, statusId, expectedSize, expectedSha256,
    durationMs, contentType = "video/mp4", stagingObjectKey, now, expiresAt,
  }) {
    return this.#exclusive(() => {
      const status = this.#statuses.get(statusId);
      const created = new Date(now).getTime();
      const expires = new Date(expiresAt).getTime();
      if (!status || status.ownerId !== ownerId || status.state !== "active" ||
          !sessionId || this.#uploadSessions.has(sessionId) || !assetId ||
          !Number.isSafeInteger(expectedSize) || expectedSize < 1 || expectedSize > 50 * 1024 * 1024 ||
          !/^[a-f0-9]{64}$/.test(expectedSha256 || "") ||
          !Number.isInteger(durationMs) || durationMs < 1 || durationMs > MAX_CLIP_DURATION_MS ||
          contentType !== "video/mp4" || !stagingObjectKey || !stagingObjectKey.startsWith("staging/view-once/") || stagingObjectKey.startsWith("/") ||
          stagingObjectKey.split("/").some(part => !part || part === "." || part === "..") ||
          !Number.isFinite(created) || !Number.isFinite(expires) || expires <= created) {
        throw new Error("View Once upload session metadata is invalid.");
      }
      const session = {
        id: sessionId, assetId, product: "view_once", ownerId, statusId, expectedSize,
        expectedSha256: expectedSha256.toLowerCase(), durationMs, durationSeconds: durationMs / 1000, contentType,
        stagingObjectKey, stagingKey: stagingObjectKey, coverStagingObjectKey: null, coverStagingKey: null, finalObjectKey: null,
        coverObjectKey: null, uploadedSize: null, actualSha256: null,
        state: "created", publishedClipId: null,
        rightsAttestedAt: null, rightsAttestedBy: null, moderationStatus: "pending_review",
        createdAt: new Date(created).toISOString(), expiresAt: new Date(expires).toISOString(),
        finalizedAt: null, publishedAt: null, updatedAt: new Date(created).toISOString(),
      };
      this.#uploadSessions.set(sessionId, session);
      return clone(session);
    });
  }

  async attestUploadRights({ sessionId, ownerId, now }) {
    return this.#exclusive(() => {
      const session = this.#uploadSessions.get(sessionId);
      const instant = new Date(now);
      if (!session || session.ownerId !== ownerId || session.state !== "created" ||
          !Number.isFinite(instant.getTime())) return null;
      if (session.rightsAttestedBy === ownerId) return clone(session);
      if (session.rightsAttestedBy || session.rightsAttestedAt) return null;
      session.rightsAttestedBy = ownerId;
      session.rightsAttestedAt = instant.toISOString();
      session.updatedAt = instant.toISOString();
      return clone(session);
    });
  }

  async getUploadSession({ sessionId, ownerId }) {
    const session = this.#uploadSessions.get(sessionId);
    return session && (!ownerId || session.ownerId === ownerId) ? clone(session) : null;
  }

  async getUploadSessionByAssetId({ assetId, ownerId }) {
    const session = [...this.#uploadSessions.values()].find(item =>
      item.assetId === assetId && (!ownerId || item.ownerId === ownerId));
    return clone(session || null);
  }

  // In-memory parity for the disposable HTTP mock. Production uses the
  // PostgreSQL implementation so session finalization and enqueue share one DB transaction.
  async finalizeUploadSessionAndEnqueueJob({ sessionId, ownerId, patch = {}, now }) {
    return this.#exclusive(() => {
      const session = this.#uploadSessions.get(sessionId);
      const instant = new Date(now);
      const required = ["finalObjectKey", "coverObjectKey", "finalizedAt"];
      if (!session || session.ownerId !== ownerId || session.state !== "finalizing") return null;
      if (!Number.isFinite(instant.getTime()) || Object.keys(patch).length !== required.length ||
          required.some(key => !Object.hasOwn(patch, key))) {
        throw new Error("Finalization requires video key, cover key and a valid timestamp.");
      }
      for (const [key, value] of Object.entries(patch)) {
        if (key.endsWith("ObjectKey") && value !== null) {
          if (typeof value !== "string" || !value || value.startsWith("/") ||
              value.split("/").some(part => !part || part === "." || part === "..")) {
            throw new Error("Finalized object keys must be normalized relative paths.");
          }
          const prefix = key === "finalObjectKey" ? "private/view-once/" : "private/view-once-covers/";
          if (!value.startsWith(prefix)) throw new Error("Finalized object key uses an invalid private prefix.");
        }
      }
      if (!patch.finalObjectKey || !patch.finalizedAt ||
          new Date(patch.finalizedAt).getTime() !== instant.getTime()) {
        throw new Error("Finalized video key and matching timestamp are required.");
      }
      const next = { ...session, ...patch, state: "finalized", updatedAt: instant.toISOString() };
      const existingJob = this.#processingJobs.get(sessionId);
      if (!existingJob) {
        this.#processingJobs.set(sessionId, {
          id: randomUUID(), uploadSessionId: sessionId, state: "queued", attempts: 0,
          createdAt: instant.toISOString(),
        });
      }
      this.#uploadSessions.set(sessionId, next);
      return clone(next);
    });
  }

  async getProcessingJobForUploadSession(sessionId) {
    return clone(this.#processingJobs.get(sessionId) || null);
  }

  async transitionUploadSession({ sessionId, ownerId, fromState, toState, patch = {}, now }) {
    return this.#exclusive(() => {
      const session = this.#uploadSessions.get(sessionId);
      const transitions = {
        created: ["receiving", "cancelled", "expired", "rejected"],
        receiving: ["created", "uploaded", "cancelled", "rejected"],
        uploaded: ["uploaded", "finalizing", "expired", "cancelled", "rejected"],
        finalizing: ["uploaded", "finalized", "rejected"],
        finalized: ["rejected"],
        processed: ["rejected"],
        validated: ["published", "rejected"],
      };
      if (!session || session.ownerId !== ownerId || session.state !== fromState ||
          !transitions[fromState]?.includes(toState)) return null;
      const allowedPatch = new Set([
        "uploadedSize", "actualSha256", "coverStagingObjectKey", "finalObjectKey",
        "coverObjectKey", "finalizedAt", "publishedClipId", "publishedAt",
        "processedObjectKey", "posterObjectKey", "processedSize", "processedSha256",
        "posterSize", "posterSha256", "processedDurationMs",
      ]);
      for (const [key, value] of Object.entries(patch)) {
        if (!allowedPatch.has(key)) throw new Error("Upload session patch contains an unsupported field.");
        if (key.endsWith("ObjectKey") && value !== null) {
          if (typeof value !== "string" || !value || value.startsWith("/") ||
              value.split("/").some(part => !part || part === "." || part === "..")) {
            throw new Error("Upload session object keys must be normalized relative paths.");
          }
          const prefix = key === "coverStagingObjectKey" ? "staging/view-once-covers/"
            : key === "finalObjectKey" ? "private/view-once/"
            : key === "coverObjectKey" ? "private/view-once-covers/"
            : key === "processedObjectKey" ? "private/view-once-processed/"
            : key === "posterObjectKey" ? "private/view-once-posters/" : null;
          if (prefix && !value.startsWith(prefix)) {
            throw new Error("Upload session object key does not use its dedicated private prefix.");
          }
        }
      }
      const normalizedPatch = { ...patch };
      if (Object.hasOwn(normalizedPatch, "coverStagingObjectKey")) normalizedPatch.coverStagingKey = normalizedPatch.coverStagingObjectKey;
      const next = { ...session, ...normalizedPatch, state: toState, updatedAt: new Date(now).toISOString() };
      if (toState === "uploaded" &&
          (next.uploadedSize !== session.expectedSize || next.actualSha256 !== session.expectedSha256)) {
        throw new Error("Uploaded View Once bytes must match the expected size and checksum.");
      }
      if (toState === "finalized" && (!next.finalObjectKey || !next.finalizedAt)) {
        throw new Error("Finalized upload sessions require a final object key and timestamp.");
      }
      if (toState === "processed" && (!next.processedObjectKey || !next.posterObjectKey ||
          !next.processedSize || !next.processedSha256 || !next.posterSize || !next.posterSha256 || !next.processedDurationMs)) {
        throw new Error("Processed upload sessions require verified rendition and poster metadata.");
      }
      if (toState === "published" &&
          (next.publishedClipId !== session.assetId || !next.publishedAt)) {
        throw new Error("Published upload sessions must point to their durable clip.");
      }
      this.#uploadSessions.set(sessionId, next);
      return clone(next);
    });
  }

  async listPrivateReplies({ actorId, clipId }) {
    const clip = this.#clips.get(clipId);
    if (!clip || (actorId !== clip.ownerId &&
        ![...this.#replies.values()].some(r => r.clipId === clipId && r.senderId === actorId))) return [];
    return [...this.#replies.values()]
      .filter(r => r.clipId === clipId && (r.ownerId === actorId || r.senderId === actorId))
      .map(clone);
  }
}
