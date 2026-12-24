// Explicitly opt-in, local-only bearer-token adapter for React/gateway integration tests.
// It never accepts client-selected user IDs and is disabled in production.
export function createLocalAuthTestVerifier({
  ownerToken, ownerId, viewerToken, viewerId,
  secondViewerToken, secondViewerId, nodeEnv,
}) {
  if (nodeEnv !== "test") throw new Error("The local Auth test adapter is only allowed when NODE_ENV=test.");
  const entries = [
    [ownerToken, ownerId],
    [viewerToken, viewerId],
    [secondViewerToken, secondViewerId],
  ];
  const tokens = new Map();
  const identities = new Set();
  for (const [token, id] of entries) {
    if (token == null && id == null) continue;
    if (typeof token !== "string" || token.length < 24 || typeof id !== "string" || !id.trim()) {
      throw new Error("Each configured local test identity requires a 24-character token and non-empty user ID.");
    }
    if (tokens.has(token) || identities.has(id)) throw new Error("Local test tokens and user IDs must be unique.");
    tokens.set(token, id);
    identities.add(id);
  }
  if (tokens.size < 2) throw new Error("At least owner and viewer local test identities are required.");
  return async function verifyLocalTestToken(token) {
    const id = tokens.get(token);
    if (!id) {
      const error = new Error("Local test access token is invalid or expired.");
      error.status = 401;
      throw error;
    }
    return id;
  };
}
