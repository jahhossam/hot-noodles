const clone = (value) => value == null ? value : structuredClone(value);
const membershipKey = (memberId, creatorId) => JSON.stringify([memberId, creatorId]);

/**
 * Local reference implementation of the access-repository contract.
 *
 * This adapter is intentionally process-local and non-durable. Production
 * adapters must implement the same atomic operations in a transactional store.
 */
export class InMemoryAccessRepository {
  #memberships = new Map();
  #sessions = new Map();
  #tail = Promise.resolve();

  constructor({ memberships = [], playbackSessions = [] } = {}) {
    for (const membership of memberships) {
      this.#memberships.set(membershipKey(membership.memberId, membership.creatorId), clone(membership));
    }
    for (const session of playbackSessions) {
      this.#sessions.set(session.id, clone(session));
    }
  }

  #exclusive(operation) {
    const result = this.#tail.then(operation);
    this.#tail = result.catch(() => {});
    return result;
  }

  async getMembership(memberId, creatorId) {
    return clone(this.#memberships.get(membershipKey(memberId, creatorId)) ?? null);
  }

  async getPlaybackSession(sessionId) {
    return clone(this.#sessions.get(sessionId) ?? null);
  }

  async createPlaybackSession(session) {
    return this.#exclusive(() => {
      if (!session?.id || this.#sessions.has(session.id)) {
        throw new Error("Playback session ID must be present and unique.");
      }
      if (!session.actorId || !session.creatorId || !session.assetId ||
          !session.absoluteExpiresAt || !session.expiresAt) {
        throw new Error("Playback session is missing required binding or expiry fields.");
      }
      this.#sessions.set(session.id, clone(session));
      return clone(session);
    });
  }

  /**
   * Atomically validates and advances idle expiry. A production implementation
   * must perform this as one transaction/conditional UPDATE, not read then write.
   */
  async touchPlaybackSession({ sessionId, actorId, now, idleTtlMs }) {
    return this.#exclusive(() => {
      const session = this.#sessions.get(sessionId);
      if (!session || session.actorId !== actorId) return null;
      if (session.state !== "active") return null;

      const instant = new Date(now).getTime();
      const idleExpiry = new Date(session.expiresAt).getTime();
      const absoluteExpiry = new Date(session.absoluteExpiresAt).getTime();
      if (!Number.isFinite(instant) || !Number.isFinite(idleExpiry) ||
          !Number.isFinite(absoluteExpiry) || idleExpiry <= instant || absoluteExpiry <= instant) {
        session.state = "expired";
        session.expiredAt = new Date(instant).toISOString();
        return null;
      }

      const nextExpiry = Math.min(instant + idleTtlMs, absoluteExpiry);
      session.lastActivityAt = new Date(instant).toISOString();
      session.expiresAt = new Date(nextExpiry).toISOString();
      return clone(session);
    });
  }

  /**
   * Atomically checks the creator-scoped entitlement and inserts a new session.
   * This prevents a session being created after a concurrent membership revoke.
   */
  async createAuthorizedPlaybackSession(session, now = new Date().toISOString()) {
    return this.#exclusive(() => {
      const instant = new Date(now).getTime();
      if (!session?.actorId || !session.creatorId || !session.assetId ||
          !session.id || this.#sessions.has(session.id)) {
        throw new Error("Playback session identity must be complete and unique.");
      }
      if (session.actorId !== session.creatorId) {
        const membership = this.#memberships.get(membershipKey(session.actorId, session.creatorId));
        const membershipStart = membership?.startedAt ? new Date(membership.startedAt).getTime() : -Infinity;
        const membershipExpiry = membership?.expiresAt ? new Date(membership.expiresAt).getTime() : Infinity;
        if (!membership || membership.status !== "active" || membershipStart > instant || membershipExpiry <= instant) return null;
      }
      this.#sessions.set(session.id, clone(session));
      return clone(session);
    });
  }

  /**
   * One serialized authorization decision for every native media GET, HEAD or
   * Range request. Membership revocation and this operation share the same
   * critical section in the local adapter; production must use one DB transaction.
   */
  async authorizePlaybackRequest({ sessionId, actorId, assetId, now, idleTtlMs }) {
    return this.#exclusive(() => {
      const session = this.#sessions.get(sessionId);
      if (!session || session.actorId !== actorId || session.assetId !== assetId ||
          session.state !== "active") return null;

      const instant = new Date(now).getTime();
      const idleExpiry = new Date(session.expiresAt).getTime();
      const absoluteExpiry = new Date(session.absoluteExpiresAt).getTime();
      if (!Number.isFinite(instant) || idleExpiry <= instant || absoluteExpiry <= instant) {
        session.state = "expired";
        session.expiredAt = new Date(instant).toISOString();
        return null;
      }

      if (actorId !== session.creatorId) {
        const membership = this.#memberships.get(membershipKey(actorId, session.creatorId));
        const membershipStart = membership?.startedAt ? new Date(membership.startedAt).getTime() : -Infinity;
        const membershipExpiry = membership?.expiresAt ? new Date(membership.expiresAt).getTime() : Infinity;
        if (!membership || membership.status !== "active" || membershipStart > instant || membershipExpiry <= instant) return null;
      }

      session.lastActivityAt = new Date(instant).toISOString();
      session.expiresAt = new Date(Math.min(instant + idleTtlMs, absoluteExpiry)).toISOString();
      return clone(session);
    });
  }

  /**
   * Atomically revokes the previous session and inserts its replacement.
   * Concurrent renewals cannot both succeed.
   */
  async rotatePlaybackSession({ previousSessionId, actorId, replacement, now }) {
    return this.#exclusive(() => {
      const previous = this.#sessions.get(previousSessionId);
      const instant = new Date(now).getTime();
      if (!previous || previous.actorId !== actorId || previous.state !== "active") return null;
      if (new Date(previous.expiresAt).getTime() <= instant ||
          new Date(previous.absoluteExpiresAt).getTime() <= instant) {
        previous.state = "expired";
        previous.expiredAt = new Date(instant).toISOString();
        return null;
      }
      if (!replacement?.id || this.#sessions.has(replacement.id) ||
          replacement.actorId !== previous.actorId ||
          replacement.creatorId !== previous.creatorId ||
          replacement.assetId !== previous.assetId ||
          replacement.absoluteExpiresAt !== previous.absoluteExpiresAt) {
        throw new Error("Replacement session must preserve identity, creator, asset and absolute expiry.");
      }

      previous.state = "revoked";
      previous.revokedAt = new Date(instant).toISOString();
      this.#sessions.set(replacement.id, clone(replacement));
      return { previous: clone(previous), replacement: clone(replacement) };
    });
  }

  async revokePlaybackSession({ sessionId, actorId, now }) {
    return this.#exclusive(() => {
      const session = this.#sessions.get(sessionId);
      if (!session || session.actorId !== actorId) return null;
      if (session.state !== "active") return clone(session);
      session.state = "revoked";
      session.revokedAt = new Date(now).toISOString();
      return clone(session);
    });
  }

  async revokePlaybackSessions({ actorId = null, creatorId = null, assetId = null, now }) {
    return this.#exclusive(() => {
      let revoked = 0;
      for (const session of this.#sessions.values()) {
        if (session.state !== "active") continue;
        if (actorId !== null && session.actorId !== actorId) continue;
        if (creatorId !== null && session.creatorId !== creatorId) continue;
        if (assetId !== null && session.assetId !== assetId) continue;
        session.state = "revoked";
        session.revokedAt = new Date(now).toISOString();
        revoked += 1;
      }
      return revoked;
    });
  }

  /**
   * Membership state change and session revocation share one serialized unit.
   * Revocation is terminal; reinstatement is only valid from suspended.
   */
  async transitionMembership({ memberId, creatorId, status, now }) {
    return this.#exclusive(() => {
      if (!["active", "suspended", "revoked"].includes(status)) {
        throw new Error("Unsupported membership status.");
      }
      const key = membershipKey(memberId, creatorId);
      const membership = this.#memberships.get(key);
      if (!membership) return null;
      if (membership.status === "revoked" && status !== "revoked") {
        throw new Error("Revoked membership is terminal.");
      }
      if (status === "active" && membership.startedAt &&
          new Date(membership.startedAt).getTime() > new Date(now).getTime()) {
        throw new Error("Membership has not started.");
      }
      if (membership.expiresAt && new Date(membership.expiresAt).getTime() <= new Date(now).getTime() &&
          status === "active") {
        throw new Error("Expired membership cannot be reinstated.");
      }

      membership.status = status;
      if (status === "suspended") membership.suspendedAt = new Date(now).toISOString();
      if (status === "active") membership.suspendedAt = null;
      if (status === "revoked") membership.revokedAt = new Date(now).toISOString();

      if (status === "suspended" || status === "revoked") {
        for (const session of this.#sessions.values()) {
          if (session.actorId === memberId && session.creatorId === creatorId && session.state === "active") {
            session.state = "revoked";
            session.revokedAt = new Date(now).toISOString();
          }
        }
      }
      return clone(membership);
    });
  }
}

export function createInMemoryAccessRepository(seed) {
  return new InMemoryAccessRepository(seed);
}
