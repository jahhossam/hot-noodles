import http from 'node:http'

const PORT = Number(process.env.PORT || 4190)
const PUBLISHABLE_KEY = 'sb_publishable_local_integration_key'
const VALID_TOKEN = process.env.LOCAL_AUTH_VALID_TOKEN
const EXPIRED_TOKEN = process.env.LOCAL_AUTH_EXPIRED_TOKEN

function send(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

http.createServer((request, response) => {
  if (request.url === '/health') return send(response, 200, { status: 'local-auth-stub' })
  if (request.method !== 'GET' || request.url !== '/auth/v1/user') return send(response, 404, { message: 'not found' })
  if (request.headers.apikey !== PUBLISHABLE_KEY) return send(response, 401, { message: 'invalid API key' })

  const token = request.headers.authorization?.replace(/^Bearer /, '')
  if (token === VALID_TOKEN) return send(response, 200, { id: 'member-1', user_metadata: { role: 'owner' } })
  if (token === EXPIRED_TOKEN) return send(response, 200, { id: 'expired-member-1', user_metadata: { role: 'owner' } })
  return send(response, 401, { message: 'invalid token' })
}).listen(PORT, '127.0.0.1')
