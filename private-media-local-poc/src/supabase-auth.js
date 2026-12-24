const DEFAULT_TIMEOUT_MS = 5000

function parseBearerToken(request) {
  const value = request?.headers?.authorization
  if (typeof value !== 'string') return null
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(value.trim())
  return match?.[1] || null
}

export function createSupabaseAuthVerifier({
  supabaseUrl,
  publishableKey,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (typeof supabaseUrl !== 'string' || !supabaseUrl.trim()) {
    throw new Error('SUPABASE_AUTH_URL is required when Supabase Auth mode is enabled.')
  }
  if (typeof publishableKey !== 'string' || !publishableKey.trim()) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY is required when Supabase Auth mode is enabled.')
  }

  const base = new URL(supabaseUrl)
  const localHttp = base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)
  if (base.protocol !== 'https:' && !localHttp) {
    throw new Error('Supabase Auth URL must use HTTPS (HTTP is allowed only for loopback tests).')
  }

  const endpoint = new URL('/auth/v1/user', base).toString()

  return async function verifySupabaseAccessToken(token) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 8192) {
      const error = new Error('A valid Supabase access token is required.')
      error.status = 401
      throw error
    }

    let response
    try {
      response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          apikey: publishableKey,
          Authorization: 'Bearer ' + token,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      })
    } catch {
      const error = new Error('Supabase Auth could not be reached.')
      error.status = 503
      throw error
    }

    if (response.status === 401 || response.status === 403) {
      const error = new Error('Supabase access token is invalid or expired.')
      error.status = 401
      throw error
    }
    if (!response.ok) {
      const error = new Error('Supabase Auth verification is temporarily unavailable.')
      error.status = 503
      throw error
    }

    let user
    try {
      user = await response.json()
    } catch {
      const error = new Error('Supabase Auth returned an invalid identity response.')
      error.status = 503
      throw error
    }

    // Only the Auth-verified user ID is used as identity. User-editable metadata
    // and client-supplied actor IDs are never authorization inputs.
    if (!user || typeof user.id !== 'string' || !user.id.trim()) {
      const error = new Error('Supabase Auth did not return a valid user identity.')
      error.status = 401
      throw error
    }
    return user.id
  }
}

export function readSupabaseBearerToken(request) {
  return parseBearerToken(request)
}
