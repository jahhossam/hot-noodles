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
    credentials: options.credentials || 'omit',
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

const TUS_CHUNK_BYTES = 6 * 1024 * 1024

function encodeTusMetadata(value) {
  return btoa(String(value))
}

function validateTusLocation(location, endpoint) {
  const base = new URL(endpoint)
  const target = new URL(location, base)
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname + '/')) {
    throw new Error('The resumable upload returned an unsafe upload location.')
  }
  return target.toString()
}

async function uploadTus(upload, tus, file, onProgress, signal) {
  if (!tus || tus.authMode !== 'supabase-user' || !tus.endpoint || !tus.metadata?.bucketName || !tus.metadata?.objectName) {
    throw new Error('The server did not provide a complete secure upload configuration.')
  }
  if (!(file instanceof File) || file.size < 1 || file.size > tus.maxUploadBytes) {
    throw new Error('The selected video exceeds the allowed upload size.')
  }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.user?.id || !session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const endpoint = new URL(tus.endpoint)
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(endpoint.hostname)) {
    throw new Error('The resumable upload endpoint must use HTTPS.')
  }
  const resumeKey = 'hn:creator-library:tus:' + session.user.id + ':' + upload.uploadId
  const headers = {
    apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    Authorization: 'Bearer ' + session.access_token,
    'Tus-Resumable': '1.0.0',
  }
  const storageFetch = (url, method, body, extraHeaders = {}) => fetch(url, {
    method, cache: 'no-store', signal,
    headers: { ...headers, ...extraHeaders }, body,
  })
  const readOffset = async url => {
    const response = await storageFetch(url, 'HEAD')
    if (!response.ok) throw new Error('The resumable upload session is unavailable (' + response.status + ').')
    const length = Number(response.headers.get('Upload-Length'))
    const offset = Number(response.headers.get('Upload-Offset'))
    if (length !== file.size || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size) {
      throw new Error('The saved upload session does not match this video.')
    }
    return offset
  }
  let uploadUrl = null
  try { uploadUrl = window.sessionStorage.getItem(resumeKey) } catch {}
  if (uploadUrl) {
    try {
      uploadUrl = validateTusLocation(uploadUrl, tus.endpoint)
      await readOffset(uploadUrl)
    } catch {
      uploadUrl = null
      try { window.sessionStorage.removeItem(resumeKey) } catch {}
    }
  }
  if (!uploadUrl) {
    const metadata = Object.entries(tus.metadata).map(([key, value]) => key + ' ' + encodeTusMetadata(value)).join(',')
    const response = await storageFetch(tus.endpoint, 'POST', undefined, {
      'Upload-Length': String(file.size), 'Upload-Metadata': metadata, 'x-upsert': 'false',
    })
    if (response.status !== 201) throw new Error('Could not start the resumable upload (' + response.status + ').')
    const location = response.headers.get('Location')
    if (!location) throw new Error('The resumable upload did not return a session location.')
    uploadUrl = validateTusLocation(location, tus.endpoint)
    try { window.sessionStorage.setItem(resumeKey, uploadUrl) } catch {}
  }
  let offset = await readOffset(uploadUrl)
  let retries = 0
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError')
    const end = Math.min(offset + TUS_CHUNK_BYTES, file.size)
    let response
    try {
      response = await storageFetch(uploadUrl, 'PATCH', file.slice(offset, end), {
        'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream',
      })
    } catch (error) {
      if (signal?.aborted) throw error
      if (retries >= 4) throw error
      await new Promise(resolve => window.setTimeout(resolve, [1000, 2500, 5000, 8000][retries++]))
      offset = await readOffset(uploadUrl)
      onProgress?.(offset, file.size)
      continue
    }
    if (response.status === 409) {
      const nextOffset = await readOffset(uploadUrl)
      if (nextOffset === offset) throw new Error('Another upload process is using this session.')
      offset = nextOffset
      onProgress?.(offset, file.size)
      continue
    }
    if (response.status !== 204) throw new Error('A resumable upload chunk failed (' + response.status + ').')
    const nextOffset = Number(response.headers.get('Upload-Offset'))
    if (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset > file.size) {
      throw new Error('The upload service returned an invalid chunk offset.')
    }
    offset = nextOffset
    retries = 0
    onProgress?.(offset, file.size)
  }
  onProgress?.(file.size, file.size)
  return { uploadedSize: file.size }
}

function creatorPath(creatorId) {
  if (typeof creatorId !== 'string' || !/^[0-9a-f-]{36}$/i.test(creatorId)) {
    throw new Error('Creator ID is invalid.')
  }
  return '/api/creators/' + encodeURIComponent(creatorId)
}

export const isCreatorLibraryEnabled = sameOriginGateway || Boolean(gatewayBase)

export const creatorLibraryApi = {
  uploadVideo: async (creatorId, file, onProgress, options = {}) => {
    const created = await creatorLibraryApi.createUpload(creatorId, {
      contentType: file.type,
      sizeBytes: file.size,
      ...(options.sha256 ? { sha256: options.sha256 } : {}),
    }, options)
    await uploadTus(created.upload, created.tus, file, onProgress, options.signal)
    const completed = await creatorLibraryApi.completeUpload(created.upload.uploadId, options)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      window.sessionStorage.removeItem('hn:creator-library:tus:' + user?.id + ':' + created.upload.uploadId)
    } catch {}
    return { ...completed, uploadId: created.upload.uploadId }
  },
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
  // Mint a short-lived HttpOnly cookie; native <video> requests then use
  // the same-origin playback URL directly and can issue their own Range requests.
  createPlaybackSession: async (creatorId, assetId, options = {}) => {
    if (!sameOriginGateway) {
      throw new Error('Progressive playback requires the same-origin Creator Library gateway.')
    }
    return request(
      creatorPath(creatorId) + '/library/assets/' + encodeURIComponent(assetId) + '/playback-session',
      { method: 'POST', credentials: 'include', signal: options.signal },
    )
  },
  revokePlaybackSession: async (creatorId, assetId, options = {}) => {
    if (!sameOriginGateway) return
    const response = await authenticatedFetch(
      creatorPath(creatorId) + '/library/assets/' + encodeURIComponent(assetId) + '/playback-session',
      { method: 'DELETE', credentials: 'include', signal: options.signal },
    )
    if (!response.ok) throw new Error('The playback session could not be closed.')
  },
}
