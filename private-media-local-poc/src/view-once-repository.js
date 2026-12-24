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

  async listPrivateReplies({ actorId, clipId }) {
    const clip = this.#clips.get(clipId);
    if (!clip || (actorId !== clip.ownerId &&
        ![...this.#replies.values()].some(r => r.clipId === clipId && r.senderId === actorId))) return [];
    return [...this.#replies.values()]
      .filter(r => r.clipId === clipId && (r.ownerId === actorId || r.senderId === actorId))
      .map(clone);
  }
}
