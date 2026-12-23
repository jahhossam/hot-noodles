import { test, expect } from '@playwright/test'

const PUBLISHABLE_KEY = 'sb_publishable_local_integration_key'
const AUTH_URL = 'http://127.0.0.1:4190'
const now = Math.floor(Date.now() / 1000)

function makeTestJwt(subject) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  return [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: subject, aud: 'authenticated', role: 'authenticated', exp: now + 3600 }),
    'local-test-signature',
  ].join('.')
}

const validToken = makeTestJwt('member-1')
const expiredMembershipToken = makeTestJwt('expired-member-1')

test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ token, expiry }) => {
    if (location.origin === 'null') return
    const user = {
      id: 'member-1',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'member-1@example.test',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      created_at: '2026-01-01T00:00:00.000Z',
    }
    localStorage.setItem('sb-localauth123456789012-auth-token', JSON.stringify({
      access_token: token,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiry,
      refresh_token: 'local-test-refresh-token',
      user,
    }))
  }, { token: validToken, expiry: now + 3600 })
})

test('Supabase Auth verified identity exchanges for a path-scoped HttpOnly cookie', async ({ page, context }) => {
  page.on('console', message => console.log('BROWSER', message.type(), message.text()))
  page.on('response', response => {
    if (response.url().includes('/library/catalogue')) {
      void response.text().then(body => console.log('CATALOGUE', response.status(), body))
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/__local/creator-library/owner-1')
  console.log('LOCAL_AUTH_STORAGE', JSON.stringify(await page.evaluate(() => ({
    keys: Object.keys(localStorage),
    hasSession: Boolean(localStorage.getItem('sb-localauth123456789012-auth-token')),
  }))))

  await expect(page.getByRole('heading', { name: 'Creator Library' })).toBeVisible()
  await expect(page.getByText('Private sample lesson')).toBeVisible()
  await expect(page.getByText(/Supabase Auth token verification/)).toBeVisible()

  const apiRequest = page.waitForRequest(request =>
    request.url().includes('/playback-sessions') && request.method() === 'POST')
  const mediaRequest = page.waitForRequest(request =>
    request.url().includes('/media/library/library-video-a/sessions/') && request.method() === 'GET')
  const mediaResponse = page.waitForResponse(response =>
    response.url().includes('/media/library/library-video-a/sessions/') && response.request().method() === 'GET')

  await page.getByRole('button', { name: 'Watch' }).click()
  const [sessionRequest, mediaRequestSeen, mediaResponseSeen] = await Promise.all([apiRequest, mediaRequest, mediaResponse])
  expect([200, 206]).toContain(mediaResponseSeen.status())

  expect(sessionRequest.headers().authorization).toBe('Bearer ' + validToken)
  expect(sessionRequest.headers()['x-demo-user']).toBeUndefined()
  expect(mediaRequestSeen.headers().authorization).toBeUndefined()
  expect(mediaRequestSeen.headers()['x-demo-user']).toBeUndefined()

  await expect.poll(async () => {
    const cookies = await context.cookies()
    return cookies.some(cookie =>
      cookie.name === 'hn_playback' &&
      cookie.httpOnly &&
      cookie.sameSite === 'Lax' &&
      cookie.path.startsWith('/media/library/library-video-a/sessions/'))
  }).toBe(true)

  const cookies = await context.cookies()
  const playbackCookie = cookies.find(cookie => cookie.name === 'hn_playback')
  expect(playbackCookie).toBeTruthy()
  expect(await page.evaluate(() => document.cookie)).not.toContain('hn_playback')

  const protectedHead = await page.evaluate(async () => {
    const video = document.querySelector('video')
    const response = await fetch(video.src, { method: 'HEAD', credentials: 'same-origin' })
    return { status: response.status, type: response.headers.get('content-type'), cache: response.headers.get('cache-control') }
  })
  expect(protectedHead.status).toBe(200)
  expect(protectedHead.type).toContain('video/mp4')
  expect(protectedHead.cache).toContain('private')
  expect(protectedHead.cache).toContain('no-store')

  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth)).toBe(1280)
  const mediaMetadata = await page.locator('video').evaluate(video => ({
    width: video.videoWidth,
    height: video.videoHeight,
    duration: video.duration,
    ready: video.readyState,
  }))
  expect(mediaMetadata.width).toBe(1280)
  expect(mediaMetadata.height).toBe(720)
  expect(mediaMetadata.duration).toBeGreaterThan(19)
  expect(mediaMetadata.ready).toBeGreaterThanOrEqual(1)

  const rangeResult = await page.locator('video').evaluate(async video => {
    const response = await fetch(video.src, {
      headers: { Range: 'bytes=4096-8191' },
      credentials: 'same-origin',
    })
    const bytes = await response.arrayBuffer()
    return {
      status: response.status,
      contentRange: response.headers.get('content-range'),
      byteLength: bytes.byteLength,
    }
  })
  expect(rangeResult.status).toBe(206)
  expect(rangeResult.contentRange).toContain('bytes 4096-8191/')
  expect(rangeResult.byteLength).toBe(4096)

  await page.locator('video').evaluate(async video => {
    video.muted = true
    await video.play()
  })
  await expect.poll(() => page.locator('video').evaluate(video => video.currentTime)).toBeGreaterThan(0.5)
  await page.locator('video').evaluate(video => video.pause())

  const denied = await page.evaluate(async token => {
    const response = await fetch('/api/creators/owner-1/library/catalogue', {
      headers: { Authorization: 'Bearer ' + token },
    })
    return response.status
  }, expiredMembershipToken)
  expect(denied).toBe(403)
})

test('Supabase-authenticated Creator Library fits a mobile viewport without horizontal overflow', async ({ page }) => {
  await page.goto('/#/__local/creator-library/owner-1')
  await expect(page.getByRole('heading', { name: 'Creator Library' })).toBeVisible()
  await expect(page.getByText('Private sample lesson')).toBeVisible()
  const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }))
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width)
})
