import test from 'node:test'
import assert from 'node:assert/strict'
import { createSupabaseAuthVerifier, readSupabaseBearerToken } from '../src/supabase-auth.js'

const URL = 'https://example.supabase.co'
const KEY = 'sb_publishable_test_key'
const TOKEN = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJtZW1iZXItMSJ9.signature'

test('Supabase Auth verifier calls the Auth user endpoint with publishable key and bearer token', async () => {
  let captured
  const verify = createSupabaseAuthVerifier({
    supabaseUrl: URL,
    publishableKey: KEY,
    fetchImpl: async (url, options) => {
      captured = { url, options }
      return new Response(JSON.stringify({ id: 'auth-user-123', user_metadata: { role: 'admin' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    },
  })

  assert.equal(await verify(TOKEN), 'auth-user-123')
  assert.equal(captured.url, URL + '/auth/v1/user')
  assert.equal(captured.options.headers.apikey, KEY)
  assert.equal(captured.options.headers.Authorization, 'Bearer ' + TOKEN)
  assert.equal(captured.options.cache, 'no-store')
})

test('Supabase user metadata is not returned as an authorization identity', async () => {
  const verify = createSupabaseAuthVerifier({
    supabaseUrl: URL,
    publishableKey: KEY,
    fetchImpl: async () => new Response(JSON.stringify({
      id: 'auth-user-123',
      user_metadata: { id: 'attacker-selected-id', role: 'owner' },
    }), { status: 200 }),
  })
  assert.equal(await verify(TOKEN), 'auth-user-123')
})

test('invalid tokens are rejected and Auth service failures fail closed', async () => {
  const invalid = createSupabaseAuthVerifier({
    supabaseUrl: URL, publishableKey: KEY,
    fetchImpl: async () => new Response('{}', { status: 401 }),
  })
  await assert.rejects(invalid(TOKEN), error => error.status === 401)

  const unavailable = createSupabaseAuthVerifier({
    supabaseUrl: URL, publishableKey: KEY,
    fetchImpl: async () => new Response('{}', { status: 503 }),
  })
  await assert.rejects(unavailable(TOKEN), error => error.status === 503)

  const networkFailure = createSupabaseAuthVerifier({
    supabaseUrl: URL, publishableKey: KEY,
    fetchImpl: async () => { throw new Error('network down') },
  })
  await assert.rejects(networkFailure(TOKEN), error => error.status === 503)
})

test('configuration rejects non-HTTPS remote Auth endpoints', () => {
  assert.throws(() => createSupabaseAuthVerifier({
    supabaseUrl: 'http://auth.example.com',
    publishableKey: KEY,
  }), /HTTPS/)
})

test('bearer parser accepts only a single well-formed Authorization bearer token', () => {
  assert.equal(readSupabaseBearerToken({ headers: { authorization: 'Bearer abcdefghijklmnop' } }), 'abcdefghijklmnop')
  assert.equal(readSupabaseBearerToken({ headers: { authorization: 'Basic abcdefghijklmnop' } }), null)
  assert.equal(readSupabaseBearerToken({ headers: { authorization: 'Bearer short' } }), 'short')
  assert.equal(readSupabaseBearerToken({ headers: {} }), null)
})
