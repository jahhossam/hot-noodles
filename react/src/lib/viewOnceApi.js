import { supabase } from './supabase'

const configuredGatewayBase = String(import.meta.env.VITE_PRIVATE_MEDIA_GATEWAY_URL || '').trim()
const sameOriginGateway = configuredGatewayBase === '/same-origin'
const gatewayBase = sameOriginGateway ? '' : configuredGatewayBase.replace(/\/$/, '')

const TUS_CHUNK_BYTES = 6 * 1024 * 1024;
const TUS_RETRY_DELAYS = [0, 1000, 2500, 5000, 8000];

function encodeTusMetadata(value) {
  return btoa(String(value))
}

function sleep(milliseconds) {
  return new Promise(resolve => window.setTimeout(resolve, milliseconds))
}

async function storageRequest(url, method, file, headers = {}, signal) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  return fetch(url, {
    method,
    cache: 'no-store',
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      Authorization: 'Bearer ' + session.access_token,
      'Tus-Resumable': '1.0.0',
      ...headers,
    },
    body: file,
    signal,
  })
}

function validateTusLocation(location, endpoint) {
  const base = new URL(endpoint)
  const target = new URL(location, base)
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname + '/')) {
    throw Object.assign(new Error('Supabase returned an unsafe resumable upload location.'), { code: 'tus_location_invalid' })
  }
  return target.toString()
}

async function createTusUpload(upload, file, signal) {
  const metadata = [
    ['bucketName', upload.bucketName],
    ['objectName', upload.objectName],
    ['contentType', 'video/mp4'],
    ['cacheControl', '3600'],
  ].map(([key, value]) => key + ' ' + encodeTusMetadata(value)).join(',')
  const response = await storageRequest(upload.tusEndpoint, 'POST', undefined, {
    'Upload-Length': String(file.size),
    'Upload-Metadata': metadata,
    'x-upsert': 'false',
  }, signal)
  if (response.status !== 201) {
    throw new Error('Supabase could not start the resumable upload (' + response.status + ').')
  }
  const location = response.headers.get('Location')
  if (!location) throw new Error('Supabase did not return a resumable upload location.')
  return validateTusLocation(location, upload.tusEndpoint)
}

async function readTusOffset(uploadUrl, signal, expectedLength) {
  const response = await storageRequest(uploadUrl, 'HEAD', undefined, {}, signal)
  if (!response.ok) {
    const error = new Error('The resumable upload session is no longer available (' + response.status + ').')
    error.code = 'tus_upload_unavailable'
    error.status = response.status
    throw error
  }
  const uploadLength = Number(response.headers.get('Upload-Length'))
  if (Number.isSafeInteger(expectedLength) && Number.isSafeInteger(uploadLength) && uploadLength !== expectedLength) {
    throw Object.assign(new Error('The saved resumable upload belongs to a different file.'), { code: 'tus_upload_file_mismatch' })
  }
  const offset = Number(response.headers.get('Upload-Offset'))
  if (!Number.isSafeInteger(offset) || offset < 0) throw Object.assign(new Error('Supabase returned an invalid upload offset.'), { code: 'tus_offset_invalid' })
  return offset
}

async function uploadTus(upload, file, onProgress, signal) {
  if (!upload?.tusEndpoint || !upload?.bucketName || !upload?.objectName || !upload?.sessionId) {
    throw new Error('The server did not provide a complete secure upload configuration.')
  }
  if (!Number.isSafeInteger(file?.size) || file.size < 1 || file.size > upload.maximumBytes) {
    throw new Error('The selected video exceeds the current upload safety ceiling.')
  }

  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.user?.id || !session?.access_token) throw new Error('Your session has expired. Sign in again.')
  // TUS Location is a bearer capability. Keep it tab-scoped and owner-scoped,
  // never in origin-wide localStorage shared across signed-in accounts.
  const resumeKey = 'hn:view-once:tus:' + session.user.id + ':' + upload.sessionId
  let uploadUrl = null
  try { uploadUrl = window.sessionStorage.getItem(resumeKey) } catch {}
  if (uploadUrl) {
    try {
      uploadUrl = validateTusLocation(uploadUrl, upload.tusEndpoint)
      const offset = await readTusOffset(uploadUrl, signal, file.size)
      if (offset > file.size) throw Object.assign(new Error('The saved upload belongs to a different file.'), { code: 'tus_offset_out_of_range' })
      onProgress?.(offset, file.size)
    } catch (error) {
      const discardSavedUpload = error?.status === 404 || error?.status === 410 || [
        'tus_location_invalid',
        'tus_upload_file_mismatch',
        'tus_offset_invalid',
        'tus_offset_out_of_range',
      ].includes(error?.code)
      if (!discardSavedUpload) throw error
      uploadUrl = null
      try { window.sessionStorage.removeItem(resumeKey) } catch {}
    }
  }
  if (!uploadUrl) {
    uploadUrl = await createTusUpload(upload, file, signal)
    try { window.sessionStorage.setItem(resumeKey, uploadUrl) } catch {}
  }

  let offset = await readTusOffset(uploadUrl, signal, file.size)
  let retries = 0
  while (offset < file.size) {
    const end = Math.min(offset + TUS_CHUNK_BYTES, file.size)
    try {
      const response = await storageRequest(
        uploadUrl,
        'PATCH',
        file.slice(offset, end),
        {
          'Upload-Offset': String(offset),
          'Content-Type': 'application/offset+octet-stream',
        },
        signal,
      )
      if (response.status === 409) {
        const nextOffset = await readTusOffset(uploadUrl, signal, file.size)
        if (nextOffset === offset) throw new Error('Another device is using this resumable upload.')
        offset = nextOffset
        retries = 0
        continue
      }
      if (response.status !== 204) {
        throw new Error('A resumable upload chunk failed (' + response.status + ').')
      }
      const nextOffset = Number(response.headers.get('Upload-Offset'))
      if (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset > file.size) {
        throw new Error('Supabase returned an invalid chunk offset.')
      }
      offset = nextOffset
      retries = 0
      onProgress?.(offset, file.size)
    } catch (error) {
      if (signal?.aborted) throw error
      if (retries >= TUS_RETRY_DELAYS.length - 1) throw error
      await sleep(TUS_RETRY_DELAYS[++retries])
      offset = await readTusOffset(uploadUrl, signal, file.size)
      onProgress?.(offset, file.size)
    }
  }

  onProgress?.(file.size, file.size)
  return { uploadedSize: file.size }
}


export const isViewOnceEnabled = sameOriginGateway || Boolean(gatewayBase)

async function request(path, { method = 'GET', body, signal } = {}) {
  if (!gatewayBase && !sameOriginGateway) throw new Error('View Once is not connected on this deployment.')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')

  const response = await fetch(gatewayBase + path, {
    method,
    credentials: 'include',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: 'Bearer ' + session.access_token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  let payload = null
  try { payload = await response.json() } catch {}
  if (!response.ok) {
    throw new Error(payload?.error || payload?.message || 'The View Once request could not be completed.')
  }
  return payload
}

async function uploadBytes(path, file, contentType, signal) {
  if (!gatewayBase && !sameOriginGateway) throw new Error('View Once is not connected on this deployment.')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const response = await fetch(gatewayBase + path, {
    method: 'PUT',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + session.access_token,
      'Content-Type': contentType,
    },
    body: file,
    signal,
  })
  let payload = null
  try { payload = await response.json() } catch {}
  if (!response.ok) throw new Error(payload?.error || 'The media upload failed.')
  return payload
}

async function uploadCover(path, blob) {
  if (!gatewayBase && !sameOriginGateway) throw new Error('View Once is not connected on this deployment.')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const response = await fetch(gatewayBase + path, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + session.access_token,
      'Content-Type': 'image/jpeg',
    },
    body: blob,
  })
  let payload = null
  try { payload = await response.json() } catch {}
  if (!response.ok) throw new Error(payload?.error || 'The cover frame upload failed.')
  return payload
}


async function moderationPreview(sessionId) {
  if (!gatewayBase && !sameOriginGateway) throw new Error('View Once is not connected on this deployment.')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const response = await fetch(gatewayBase + '/api/moderation/view-once/' + encodeURIComponent(sessionId) + '/media', {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + session.access_token },
  })
  if (!response.ok) {
    let payload = null
    try { payload = await response.json() } catch {}
    throw new Error(payload?.error || 'The private moderator preview could not be loaded.')
  }
  const blob = await response.blob()
  if (!blob.size || blob.type !== 'video/mp4') throw new Error('The preview returned an invalid video.')
  return URL.createObjectURL(blob)
}

export const viewOnceApi = {
  rail: ({ signal } = {}) => request('/api/view-once/rail', { signal }),
  moderationQueue: () => request('/api/moderation/view-once/queue'),
  moderationPreview,
  moderationDecision: (sessionId, decision, note) => request('/api/moderation/view-once/' + encodeURIComponent(sessionId) + '/decision', { method: 'POST', body: { decision, note } }),
  createUpload: body => request('/api/uploads', { method: 'POST', body }),
  uploadTus,
  uploadBytes,
  completeUpload: sessionId => request('/api/uploads/' + encodeURIComponent(sessionId) + '/complete', { method: 'POST' }),
  attestRights: sessionId => request('/api/uploads/' + encodeURIComponent(sessionId) + '/attest-rights', { method: 'POST' }),
  clearTusResume: sessionId => {
    try {
      for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
        const key = window.sessionStorage.key(index)
        if (key?.startsWith('hn:view-once:tus:') && key.endsWith(':' + sessionId)) window.sessionStorage.removeItem(key)
      }
    } catch {}
  },
  cancelUpload: async sessionId => {
    const result = await request('/api/uploads/' + encodeURIComponent(sessionId), { method: 'DELETE' })
    viewOnceApi.clearTusResume(sessionId)
    return result
  },
  uploadCover,
  finalize: sessionId => request('/api/uploads/' + encodeURIComponent(sessionId) + '/finalize', { method: 'POST' }),
  validate: assetId => request('/api/assets/' + encodeURIComponent(assetId) + '/validate', { method: 'POST' }),
  publish: assetId => request('/api/assets/' + encodeURIComponent(assetId) + '/publish', { method: 'POST' }),
  claim: (clipId, options = {}) => request('/api/view-once/' + encodeURIComponent(clipId) + '/claim', { method: 'POST', ...options }),
  start: (clipId, options = {}) => request('/api/view-once/' + encodeURIComponent(clipId) + '/start', { method: 'POST', ...options }),
  complete: (clipId, options = {}) => request('/api/view-once/' + encodeURIComponent(clipId) + '/complete', { method: 'POST', ...options }),
  release: (clipId, leaseId, options = {}) => request(
    '/api/view-once/' + encodeURIComponent(clipId) + '/claim?leaseId=' + encodeURIComponent(leaseId),
    { method: 'DELETE', ...options },
  ),
  remove: (clipId, options = {}) => request('/api/view-once/' + encodeURIComponent(clipId), { method: 'DELETE', ...options }),
  sendReply: (clipId, text, options = {}) => request(
    '/api/view-once/' + encodeURIComponent(clipId) + '/replies',
    { method: 'POST', body: { text }, ...options },
  ),
  replies: (clipId, options = {}) => request(
    '/api/view-once/' + encodeURIComponent(clipId) + '/replies', options,
  ),
  mediaUrl: clipId => gatewayBase + '/media/view-once/' + encodeURIComponent(clipId),
}
