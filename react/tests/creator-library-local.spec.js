import { test, expect } from '@playwright/test'

test('local Creator Library uses a path-scoped HttpOnly cookie for native media requests', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/__local/creator-library/owner-1')

  await expect(page.getByRole('heading', { name: 'Creator Library' })).toBeVisible()
  await expect(page.getByText('Private sample lesson')).toBeVisible()

  const apiRequest = page.waitForRequest(request =>
    request.url().includes('/playback-sessions') && request.method() === 'POST')
  const mediaRequest = page.waitForRequest(request =>
    request.url().includes('/media/library/library-video-a/sessions/') && request.method() === 'GET')
  const mediaResponse = page.waitForResponse(response =>
    response.url().includes('/media/library/library-video-a/sessions/') && response.request().method() === 'GET')

  await page.getByRole('button', { name: 'Watch' }).click()
  const [sessionRequest, mediaRequestSeen, mediaResponseSeen] = await Promise.all([apiRequest, mediaRequest, mediaResponse])
  expect([200, 206]).toContain(mediaResponseSeen.status())

  expect(sessionRequest.headers()['x-demo-user']).toBe('member-1')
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

  const denied = await page.evaluate(async () => {
    const response = await fetch('/api/creators/owner-1/library/catalogue', {
      headers: { 'X-Demo-User': 'expired-member-1' },
    })
    return response.status
  })
  expect(denied).toBe(403)
})

test('local Creator Library remains usable at a mobile viewport without horizontal overflow', async ({ page }) => {
  await page.goto('/#/__local/creator-library/owner-1')
  await expect(page.getByRole('heading', { name: 'Creator Library' })).toBeVisible()
  await expect(page.getByText('Private sample lesson')).toBeVisible()
  const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }))
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width)
})
