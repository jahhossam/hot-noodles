import { supabase } from './supabase'

const configuredGatewayBase = String(
  import.meta.env.VITE_CREATOR_LIBRARY_GATEWAY_URL ||
  import.meta.env.VITE_PRIVATE_MEDIA_GATEWAY_URL ||
  '',
).trim()
const sameOriginGateway = configuredGatewayBase === '/same-origin'
const gatewayBase = sameOriginGateway ? '' : configuredGatewayBase.replace(/\/$/, '')

function requireGateway() {
  if (!gatewayBase && !sameOriginGateway) {
    throw new Error('Creator Library is not connected on this deployment.')
  }
}

async function authenticatedFetch(path, options = {}) {
  requireGateway()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')

  const response = await fetch(gatewayBase + path, {
    method: options.method || 'GET',
    credentials: 'omit',
    cache: 'no-store',
    signal: options.signal,
    headers: {
      Authorization: 'Bearer ' + session.access_token,
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  return response
}

async function request(path, options) {
  const response = await authenticatedFetch(path, options)
  let payload = null
  try { payload = await response.json() } catch {}
  if (!response.ok) {
    throw new Error(payload?.error || payload?.message || 'The Creator Library request could not be completed.')
  }
  return payload
}

function creatorPath(creatorId) {
  if (typeof creatorId !== 'string' || !/^[0-9a-f-]{36}$/i.test(creatorId)) {
    throw new Error('Creator ID is invalid.')
  }
  return '/api/creators/' + encodeURIComponent(creatorId)
}

export const isCreatorLibraryEnabled = sameOriginGateway || Boolean(gatewayBase)

export const creatorLibraryApi = {
  createUpload: (creatorId, metadata, options = {}) => request(
    creatorPath(creatorId) + '/library/uploads',
    { method: 'POST', body: metadata, signal: options.signal },
  ),
  uploadStatus: (uploadId, options = {}) => request(
    '/api/creator-library/uploads/' + encodeURIComponent(uploadId),
    { signal: options.signal },
  ),
  completeUpload: (uploadId, options = {}) => request(
    '/api/creator-library/uploads/' + encodeURIComponent(uploadId) + '/complete',
    { method: 'POST', body: {}, signal: options.signal },
  ),
  cancelUpload: (uploadId, options = {}) => request(
    '/api/creator-library/uploads/' + encodeURIComponent(uploadId),
    { method: 'DELETE', signal: options.signal },
  ),
  catalogue: (creatorId, { limit = 25, cursor, signal } = {}) => {
    const query = new URLSearchParams({ limit: String(limit) })
    if (cursor) query.set('cursor', cursor)
    return request(creatorPath(creatorId) + '/library/catalogue?' + query.toString(), { signal })
  },
  membership: (creatorId, options = {}) => request(
    creatorPath(creatorId) + '/membership',
    { signal: options.signal },
  ),
  setMembership: (creatorId, memberId, action, reason, options = {}) => request(
    creatorPath(creatorId) + '/members/' + encodeURIComponent(memberId) + '/membership',
    {
      method: 'PATCH',
      body: { action, ...(reason ? { reason } : {}) },
      signal: options.signal,
    },
  ),
  accessAudit: (creatorId, { limit = 50, before, signal } = {}) => {
    const query = new URLSearchParams({ limit: String(limit) })
    if (before) query.set('before', String(before))
    return request(creatorPath(creatorId) + '/access-audit?' + query.toString(), { signal })
  },
  // The gateway streams protected video bytes and supports HTTP Range.
  // Return the authenticated Response so the player can consume the stream
  // without exposing Storage credentials or signed object URLs to the browser.
  playbackResponse: async (creatorId, assetId, { range, signal } = {}) => {
    const response = await authenticatedFetch(
      creatorPath(creatorId) + '/library/assets/' + encodeURIComponent(assetId) + '/playback',
      { signal, headers: range ? { Range: range } : {} },
    )
    if (!response.ok) {
      let payload = null
      try { payload = await response.json() } catch {}
      throw new Error(payload?.error || 'The private video could not be loaded.')
    }
    return response
  },
}
