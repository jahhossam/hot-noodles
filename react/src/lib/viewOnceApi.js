import { supabase } from './supabase.js'

const SUPABASE_AUTH_MODE = !import.meta.env.DEV || import.meta.env.VITE_CREATOR_LIBRARY_SUPABASE_AUTH === 'true'
const DEMO_ACTOR = import.meta.env.VITE_CREATOR_LIBRARY_DEMO_ACTOR || 'member-1'

async function getIdentityHeaders() {
  if (!SUPABASE_AUTH_MODE) return { 'X-Demo-User': DEMO_ACTOR }
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session?.access_token) {
    throw new Error('Sign in to Hot-noodles before opening View Once.')
  }
  return { Authorization: 'Bearer ' + data.session.access_token }
}

export async function viewOnceRequest(path, { method = 'GET', signal, keepalive = false, body } = {}) {
  const identityHeaders = await getIdentityHeaders()
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    keepalive,
    headers: {
      ...identityHeaders,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(payload.error || 'The View Once request could not be completed.')
    error.status = response.status
    throw error
  }
  return payload
}
