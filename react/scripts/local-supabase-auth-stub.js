import http from 'node:http'

const PORT = Number(process.env.PORT || 4190)
const PUBLISHABLE_KEY = 'sb_publishable_local_integration_key'

function send(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

// Deliberately non-cryptographic test fixture. Production requests go to the
// actual Supabase Auth /user endpoint, never to this local test-only server.
http.createServer((request, response) => {
  if (request.url === '/health') return send(response, 200, { status: 'local-auth-stub' })
  if (request.method !== 'GET' || request.url !== '/auth/v1/user') return send(response, 404, { message: 'not found' })
  if (request.headers.apikey !== PUBLISHABLE_KEY) return send(response, 401, { message: 'invalid API key' })

  const token = request.headers.authorization?.replace(/^Bearer /, '')
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3 || parts[2] !== 'local-test-signature') {
    return send(response, 401, { message: 'invalid token' })
  }

  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (typeof claims.sub !== 'string' || claims.exp <= Math.floor(Date.now() / 1000)) {
      return send(response, 401, { message: 'expired token' })
    }
    if (!['member-1', 'expired-member-1'].includes(claims.sub)) {
      return send(response, 401, { message: 'unknown local test user' })
    }
    return send(response, 200, {
      id: claims.sub,
      user_metadata: { role: 'owner', local_test_only: true },
    })
  } catch {
    return send(response, 401, { message: 'invalid token claims' })
  }
}).listen(PORT, '127.0.0.1')
