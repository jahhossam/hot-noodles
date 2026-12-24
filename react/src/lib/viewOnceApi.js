import { supabase } from './supabase'

const configuredGatewayBase = String(import.meta.env.VITE_PRIVATE_MEDIA_GATEWAY_URL || '').trim()
const sameOriginGateway = configuredGatewayBase === '/same-origin'
const gatewayBase = sameOriginGateway ? '' : configuredGatewayBase.replace(/\/$/, '')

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

async function uploadBytes(path, file, contentType) {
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

export const viewOnceApi = {
  rail: ({ signal } = {}) => request('/api/view-once/rail', { signal }),
  createUpload: body => request('/api/uploads', { method: 'POST', body }),
  uploadBytes,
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
