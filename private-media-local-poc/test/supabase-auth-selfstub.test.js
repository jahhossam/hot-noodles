import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

const PORT = 4192
const BASE = `http://127.0.0.1:${PORT}`
const PUBLISHABLE_KEY = 'sb_publishable_local_same_process_test_key'
let server

function jwt(subject) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  return [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: subject, aud: 'authenticated', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }),
    'local-test-signature',
  ].join('.')
}

const memberToken = jwt('member-1')

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(BASE + '/health')
      if (response.ok) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 75))
  }
  throw new Error('Local same-process Auth gateway did not become ready.')
}

before(async () => {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(PORT),
      SUPABASE_AUTH_MODE: 'true',
      SUPABASE_AUTH_TEST_STUB: 'true',
      SUPABASE_AUTH_URL: BASE,
      SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
      SUPABASE_AUTH_TEST_OWNER_TOKEN: 'owner-selfstub-test-token-00000001',
      SUPABASE_AUTH_TEST_OWNER_ID: 'owner-1',
      SUPABASE_AUTH_TEST_VIEWER_TOKEN: memberToken,
      SUPABASE_AUTH_TEST_VIEWER_ID: 'member-1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await waitForServer()
})

after(async () => {
  server?.kill('SIGTERM')
})

test('same-process Auth test stub exchanges synthetic bearer identity for cookie-only media access', async () => {
  const headers = { Authorization: 'Bearer ' + memberToken }
  const catalogue = await fetch(BASE + '/api/creators/owner-1/library/catalogue', { headers })
  assert.equal(catalogue.status, 200)

  const spoofed = await fetch(BASE + '/api/creators/owner-1/library/catalogue', {
    headers: { 'X-Demo-User': 'member-1' },
  })
  assert.equal(spoofed.status, 401)

  const created = await fetch(BASE + '/api/creators/owner-1/library/library-video-a/playback-sessions', {
    method: 'POST',
    headers,
  })
  assert.equal(created.status, 201)
  const payload = await created.json()
  const setCookie = created.headers.get('set-cookie')
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.match(setCookie, /Path=\/media\/library\/library-video-a\/sessions\//)

  const media = await fetch(BASE + payload.playbackPath, {
    headers: { Cookie: setCookie.split(';')[0], Range: 'bytes=0-7' },
  })
  assert.equal(media.status, 206)
  assert.equal(media.headers.get('content-range'), 'bytes 0-7/262144')
  assert.equal((await media.arrayBuffer()).byteLength, 8)
})
