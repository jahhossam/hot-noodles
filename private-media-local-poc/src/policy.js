import { FIXED_NOW, identities, memberships } from "./fixtures.js";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function resolveDemoActor(request) {
  const actor = request.headers["x-demo-user"];
  if (typeof actor !== "string" || !identities.has(actor)) {
    throw new HttpError(401, "A valid demo identity is required.");
  }
  return actor;
}

export function getMembershipState(membership, now = FIXED_NOW) {
  if (!membership || membership.status === "revoked") return "revoked";
  if (membership.expiresAt && membership.expiresAt <= now) return "expired";
  if (membership.status === "suspended") return "suspended";
  return "active";
}

export function authorizeViewOnce({ actor, asset, claims }) {
  if (asset.product !== "view_once") {
    throw new HttpError(404, "Media not found.");
  }
  if (asset.removedAt || asset.publishedAt > FIXED_NOW || asset.expiresAt <= FIXED_NOW) {
    throw new HttpError(404, "Media is unavailable.");
  }
  const claim = claims.get(`${asset.id}:${actor}`);
  if (!claim || claim.state !== "claimed") {
    throw new HttpError(403, "A current clip claim is required.");
  }
  return claim;
}

export function authorizeCreatorLibrary({ actor, asset, operation, now = FIXED_NOW }) {
  if (asset.product !== "creator_library" || asset.removedAt || !asset.publishedAt) {
    throw new HttpError(404, "Media not found.");
  }
  // The creator owns the media and may preview/manage it without purchasing
  // their own membership. Download permission is still controlled separately.
  if (actor === asset.ownerId) return null;

  const membership = memberships.get(`${actor}:${asset.ownerId}`);
  if (getMembershipState(membership, now) !== "active") {
    throw new HttpError(403, "An active, unexpired membership for this creator is required.");
  }
  if (operation === "download" && !asset.downloadsEnabled) {
    throw new HttpError(403, "Downloads are disabled for this video.");
  }
  return membership;
}
