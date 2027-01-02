const DEFAULT_TIMEOUT_MS = 5000;

export function readSupabaseBearerToken(request) {
  const value = request?.headers?.get?.("authorization");
  if (typeof value !== "string") return null;
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(value.trim());
  return match?.[1] || null;
}

export function createSupabaseAuthVerifier({
  supabaseUrl,
  publishableKey,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (typeof supabaseUrl !== "string" || !supabaseUrl.trim()) {
    throw new Error("SUPABASE_URL is required.");
  }
  if (typeof publishableKey !== "string" || !publishableKey.trim()) {
    throw new Error("SUPABASE_PUBLISHABLE_KEY is required.");
  }
  const base = new URL(supabaseUrl);
  if (base.protocol !== "https:") {
    throw new Error("Remote Supabase Auth URL must use HTTPS.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    throw new Error("Auth timeout must be between 100 and 30000 ms.");
  }
  const endpoint = new URL("/auth/v1/user", base).toString();

  return async function verifyAccessToken(token) {
    if (typeof token !== "string" || token.length < 16 || token.length > 8192) {
      const error = new Error("A valid Supabase access token is required.");
      error.status = 401;
      throw error;
    }
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "GET",
        headers: {
          apikey: publishableKey,
          Authorization: "Bearer " + token,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch {
      const error = new Error("Supabase Auth could not be reached.");
      error.status = 503;
      throw error;
    }
    if (response.status === 401 || response.status === 403) {
      const error = new Error("Supabase access token is invalid or expired.");
      error.status = 401;
      throw error;
    }
    if (!response.ok) {
      const error = new Error("Supabase Auth verification is temporarily unavailable.");
      error.status = 503;
      throw error;
    }
    let user;
    try { user = await response.json(); }
    catch {
      const error = new Error("Supabase Auth returned an invalid identity response.");
      error.status = 503;
      throw error;
    }
    if (!user || typeof user.id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)) {
      const error = new Error("Supabase Auth did not return a valid user identity.");
      error.status = 401;
      throw error;
    }
    return user.id;
  };
}
