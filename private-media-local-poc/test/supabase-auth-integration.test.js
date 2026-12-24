import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'

const GATEWAY_PORT = 4191
let AUTH_BASE
const GATEWAY_BASE = `http://127.0.0.1:${GATEWAY_PORT}`
const PUBLISHABLE_KEY = 'sb_publishable_local_integration_key'
const VALID_TOKEN = 'local-integration-access-token-123456789'
let authServer
let gatewayProcess

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 75))
  }
  throw new Error('Test service did not become ready: ' + url)
}

async function api(path, { token, demoActor, method = 'GET' } = {}) {
  const response = await fetch(GATEWAY_BASE + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(demoActor ? { 'X-Demo-User': demoActor } : {}),
    },
  })
  const data = await response.json().catch(() => ({}))
  return { response, data }
}

before(async () => {
  authServer = http.createServer((request, response) => {
    if (request.url !== '/auth/v1/user' || request.method !== 'GET') {
      return sendJson(response, 404, { message: 'not found' })
    }
    if (request.headers.apikey !== PUBLISHABLE_KEY || request.headers.authorization !== 'Bearer ' + VALID_TOKEN) {
      return sendJson(response, 401, { message: 'invalid token' })
    }
    return sendJson(response, 200, {
      id: 'member-1',
      user_metadata: { role: 'owner', user_id: 'owner-1' },
      app_metadata: {},
    })
  })
  await new Promise((resolve, reject) => {
    authServer.once('error', reject)
    authServer.listen(0, '127.0.0.1', () => {
      AUTH_BASE = `http://127.0.0.1:${authServer.address().port}`
      resolve()
    })
  })
  const authProbe = await fetch(AUTH_BASE + '/auth/v1/user', {
    headers: { apikey: PUBLISHABLE_KEY, Authorization: 'Bearer ' + VALID_TOKEN },
  })
  assert.equal(authProbe.status, 200, 'Auth stub must be reachable before gateway startup')

  gatewayProcess = spawn(process.execPath, ['src/server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      PORT: String(GATEWAY_PORT),
      SUPABASE_AUTH_MODE: 'true',
      SUPABASE_AUTH_URL: AUTH_BASE,
      SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await waitFor(GATEWAY_BASE + '/health')
})

after(async () => {
  gatewayProcess?.kill('SIGTERM')
  if (authServer) await new Promise(resolve => authServer.close(resolve))
})

test('gateway derives actor from Supabase Auth and rejects client-supplied demo identity', async () => {
  const demoHeaderOnly = await api('/api/creators/owner-1/library/catalogue', { demoActor: 'member-1' })
  assert.equal(demoHeaderOnly.response.status, 401)

  const invalidToken = await api('/api/creators/owner-1/library/catalogue', { token: 'wrong-access-token-123456789' })
  assert.equal(invalidToken.response.status, 401, JSON.stringify(invalidToken.data))

  const catalogue = await api('/api/creators/owner-1/library/catalogue', { token: VALID_TOKEN })
  assert.equal(catalogue.response.status, 200, JSON.stringify(catalogue.data))
  assert.equal(catalogue.data.items[0].title, 'Private sample lesson')
})

test('verified Supabase identity can exchange for an HttpOnly playback cookie; media uses only that cookie', async () => {
  const created = await api('/api/creators/owner-1/library/library-video-a/playback-sessions', {
    token: VALID_TOKEN,
    method: 'POST',
  })
  assert.equal(created.response.status, 201)
  const setCookie = created.response.headers.get('set-cookie')
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.match(setCookie, /Path=\/media\/library\/library-video-a\/sessions\//)
  assert.equal('cookie' in created.data, false)

  const cookie = setCookie.split(';')[0]
  const media = await fetch(GATEWAY_BASE + created.data.playbackPath, {
    headers: { Cookie: cookie, Range: 'bytes=0-15' },
  })
  assert.equal(media.status, 206)
  assert.equal(media.headers.get('content-range'), 'bytes 0-15/262144')
  assert.equal((await media.arrayBuffer()).byteLength, 16)

  const noCookie = await fetch(GATEWAY_BASE + created.data.playbackPath)
  assert.equal(noCookie.status, 401)
})
