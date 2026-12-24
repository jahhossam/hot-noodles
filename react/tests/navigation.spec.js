import { test, expect } from '@playwright/test'
import { VIEW_ONCE_MP4 } from './viewOnceFixtures.js'

const SUPABASE = 'https://uqtrujlkxkvercdcdwml.supabase.co'
const USER_ID = 'test-user-001'
const MEMBER_ID = 'member-maya-001'

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'tester@example.com',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
}

const selfProfile = {
  id: USER_ID, username: 'tester', display_name: 'Test User',
  bio: 'A test account', avatar_url: null, created_at: '2026-01-01T00:00:00.000Z',
}

const memberProfile = {
  id: MEMBER_ID, username: 'maya', display_name: 'Maya',
  bio: 'Community member', avatar_url: null, created_at: '2026-02-01T00:00:00.000Z',
}

const post = {
  id: 'post-maya-001', owner_id: MEMBER_ID, display_name: 'Maya', username: 'maya',
  avatar_url: null, media_id: null, caption: 'A sample community moment',
  visibility: 'public', boost_total: 0, boost_threshold: 10,
  image_unlocked_at: null, published_at: '2026-12-20T10:00:00.000Z',
  created_at: '2026-12-20T10:00:00.000Z', owner_boosts_received: 0,
  like_count: 2, comment_count: 0,
}

async function mockBackend(page, viewOnceState = {}) {
  let isFollowing = false
  let isSaved = false
  viewOnceState.statuses ||= []
  viewOnceState.claims ||= []
  viewOnceState.started ||= []
  viewOnceState.completed ||= []
  viewOnceState.released ||= []
  viewOnceState.removed ||= []
  viewOnceState.replies ||= {}
  viewOnceState.mediaCookies ||= []
  page.__viewOnceState = viewOnceState

  await page.route('**/api/view-once/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const parts = url.pathname.split('/').filter(Boolean)
    const clipId = decodeURIComponent(parts[2] || '')
    const action = parts[3] || ''
    const method = request.method()
    const json = (status, payload, extraHeaders = {}) => route.fulfill({
      status,
      contentType: 'application/json',
      headers: extraHeaders,
      body: JSON.stringify(payload),
    })
    if (url.pathname === '/api/view-once/rail' && method === 'GET') {
      return json(200, { statuses: viewOnceState.statuses })
    }
    if (action === 'claim' && method === 'POST') {
      const claimId = 'lease-' + clipId
      viewOnceState.claims.push(clipId)
      return json(201, {
        claimId, state: 'reserved',
        leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      }, { 'Set-Cookie': 'hn_view_once_mock=mock-token-' + clipId + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=30' })
    }
    if (action === 'start' && method === 'POST') {
      viewOnceState.started.push(clipId)
      return json(200, { state: 'playing', playbackStartedAt: new Date().toISOString() })
    }
    if (action === 'replies' && method === 'POST') {
      const body = request.postDataJSON()
      const reply = {
        replyId: 'reply-' + clipId + '-' + (viewOnceState.replies[clipId] || []).length,
        senderId: USER_ID,
        ownerId: MEMBER_ID,
        text: body.text,
        createdAt: new Date().toISOString(),
      }
      viewOnceState.replies[clipId] = [...(viewOnceState.replies[clipId] || []), reply]
      return json(201, { reply })
    }
    if (action === 'replies' && method === 'GET') {
      return json(200, { replies: viewOnceState.replies[clipId] || [] })
    }
    if (action === 'complete' && method === 'POST') {
      viewOnceState.completed.push(clipId)
      viewOnceState.statuses = viewOnceState.statuses.map(status => ({
        ...status,
        clips: (status.clips || []).filter(clip => clip.clipId !== clipId),
        clipIds: (status.clipIds || []).filter(id => id !== clipId),
      })).filter(status => (status.clips || []).length)
      return json(200, { state: 'completed', completedAt: new Date().toISOString() }, {
        'Set-Cookie': 'hn_view_once_mock=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      })
    }
    if (action === 'claim' && method === 'DELETE') {
      viewOnceState.released.push(clipId)
      return json(200, { released: true }, {
        'Set-Cookie': 'hn_view_once=; Path=/media/view-once/' + clipId + '; HttpOnly; SameSite=Lax; Max-Age=0',
      })
    }
    if (!action && method === 'DELETE') {
      viewOnceState.removed.push(clipId)
      viewOnceState.statuses = viewOnceState.statuses.map(status => ({
        ...status,
        clips: (status.clips || []).filter(clip => clip.clipId !== clipId),
        clipIds: (status.clipIds || []).filter(id => id !== clipId),
      })).filter(status => (status.clips || []).length)
      return json(200, { clipId, lifecycleState: 'removed' })
    }
    return json(404, { error: 'not found' })
  })

  await page.route('**/media/view-once/**', async route => {
    const request = route.request()
    viewOnceState.mediaCookies.push(request.headers().cookie || '')
    const bytes = VIEW_ONCE_MP4
    const range = request.headers().range
    const headers = {
      'content-type': 'video/mp4',
      'cache-control': 'private, no-store',
      'accept-ranges': 'bytes',
    }
    if (request.method() === 'HEAD') return route.fulfill({ status: 200, headers, body: '' })
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range)
      if (match) {
        const start = Number(match[1])
        const end = Math.min(match[2] ? Number(match[2]) : bytes.length - 1, bytes.length - 1)
        const body = bytes.subarray(start, end + 1)
        return route.fulfill({
          status: 206,
          headers: { ...headers, 'content-range': 'bytes ' + start + '-' + end + '/' + bytes.length, 'content-length': String(body.length) },
          body,
        })
      }
    }
    return route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(bytes.length) }, body: bytes })
  })
  await page.route(SUPABASE + '/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS,HEAD',
      'access-control-allow-headers': 'apikey,authorization,content-type,x-client-info,prefer,range,accept,accept-profile,content-profile',
      'access-control-max-age': '86400',
      'content-type': 'application/json',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers, body: '' })

    if (path.endsWith('/auth/v1/token') && method === 'POST') {
      return route.fulfill({
        status: 200, headers,
        body: JSON.stringify({
          access_token: 'e2e-access-token',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: 'e2e-refresh-token',
          user,
        }),
      })
    }
    if (path.endsWith('/auth/v1/logout')) return route.fulfill({ status: 204, headers, body: '' })

    if (path.endsWith('/rest/v1/profiles')) {
      if (method === 'PATCH') return route.fulfill({ status: 204, headers, body: '' })
      const id = url.searchParams.get('id') || ''
      const objectResponse = (request.headers()['accept'] || '').includes('vnd.pgrst.object')
      if (id.startsWith('eq.') && !id.includes(MEMBER_ID) && !id.includes(USER_ID)) {
        return route.fulfill({ status: 406, headers, body: JSON.stringify({ code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' }) })
      }
      const result = id.startsWith('eq.') && id.includes(MEMBER_ID) ? memberProfile : id.startsWith('eq.') && id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      const ownerFilter = url.searchParams.get('owner_id') || ''
      const idFilter = url.searchParams.get('id') || ''
      if (ownerFilter.startsWith('in.') && !isFollowing) return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
      if (idFilter.startsWith('in.') && !isSaved) return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([post]) })
    }
    if (path.endsWith('/rest/v1/profile_boost_totals')) {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ total_boosts: 0 }) })
    }
    if (path.endsWith('/rest/v1/notifications')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      if (method === 'PATCH') return route.fulfill({ status: 204, headers, body: '' })
      return route.fulfill({
        status: 200, headers,
        body: JSON.stringify([{
          id: 'notification-001', type: 'like', post_id: post.id,
          created_at: '2026-12-21T10:00:00.000Z', read_at: null,
          actor: { id: MEMBER_ID, username: 'maya', display_name: 'Maya', avatar_url: null },
          post: { id: post.id, caption: post.caption },
        }]),
      })
    }
    if (path.endsWith('/rest/v1/bookmarks')) {
      if (method === 'POST') { isSaved = true; return route.fulfill({ status: 201, headers, body: '[]' }) }
      if (method === 'DELETE') { isSaved = false; return route.fulfill({ status: 204, headers, body: '' }) }
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': isSaved ? '0-0/1' : '*/0' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify(isSaved ? [{ post_id: post.id, created_at: '2026-12-21T10:00:00.000Z' }] : []) })
    }
    if (path.endsWith('/rest/v1/follows')) {
      if (method === 'POST') { isFollowing = true; return route.fulfill({ status: 201, headers, body: '[]' }) }
      if (method === 'DELETE') { isFollowing = false; return route.fulfill({ status: 204, headers, body: '' }) }
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': isFollowing ? '0-0/1' : '*/0' }, body: '' })
      const isProfileFollowLookup = url.searchParams.has('followed_id')
      if (isProfileFollowLookup) {
        return route.fulfill({ status: 200, headers, body: JSON.stringify(isFollowing ? { follower_id: USER_ID, followed_id: MEMBER_ID } : []) })
      }
      return route.fulfill({ status: 200, headers, body: JSON.stringify(isFollowing ? [{ followed_id: MEMBER_ID }] : []) })
    }
    if (path.endsWith('/rest/v1/likes')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '*/0' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}


async function expectMemberProfileVisible(page, expectedName = 'Maya', requireFollowButton = true) {
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push('pageerror: ' + error.message))
  page.on('console', message => {
    if (message.type() === 'error') diagnostics.push('console: ' + message.text())
  })
  page.on('requestfailed', request => diagnostics.push('requestfailed: ' + request.method() + ' ' + request.url() + ' — ' + (request.failure()?.errorText || 'unknown')))
  page.on('response', response => {
    if (response.url().includes('/rest/v1/') && response.status() >= 400) diagnostics.push('API ' + response.status() + ': ' + response.url())
  })
  try {
    await expect(page.locator('.member-profile-page')).toBeVisible()
    await expect(page.locator('.member-profile-identity')).toContainText(expectedName)
    if (requireFollowButton) await expect(page.locator('.member-follow-button')).toBeVisible()
  } catch (error) {
    const body = await page.locator('body').innerText().catch(() => '[body unavailable]')
    throw new Error(['Member profile did not render.', 'URL: ' + page.url(), 'Diagnostics: ' + (diagnostics.join(' | ') || 'none captured'), 'Body: ' + body.slice(0, 2500), 'Original: ' + error.message].join('\\n'))
  }
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

async function dispatchSwipe(page, selector, direction = 'left', axis = 'horizontal') {
  const box = await page.locator(selector).boundingBox()
  if (!box) throw new Error('Swipe test target is not visible: ' + selector)
  const startX = box.x + box.width * 0.8
  const endX = box.x + box.width * 0.2
  const centerY = box.y + box.height * 0.5
  const startY = box.y + box.height * 0.2
  const endY = box.y + box.height * 0.8
  const centerX = box.x + box.width * 0.5
  const fromX = axis === 'vertical' ? centerX : direction === 'left' ? startX : endX
  const toX = axis === 'vertical' ? centerX + 4 : direction === 'left' ? endX : startX
  const fromY = axis === 'vertical' ? startY : centerY
  const toY = axis === 'vertical' ? endY : centerY + 4
  const client = await page.context().newCDPSession(page)
  const touch = (x, y) => ({ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 })
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch(fromX, fromY)] })
  await page.waitForTimeout(35)
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [touch(toX, toY)] })
  await page.waitForTimeout(35)
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await client.detach()
}

async function expectNoHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    inner: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }))
  expect(Math.max(metrics.document, metrics.body)).toBeLessThanOrEqual(metrics.inner)
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await expect(page.getByRole('heading', { name: 'Following', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Discover' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')

  // Re-selecting the active section must not create a duplicate history entry.
  await page.goBack()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await page.goBack()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await page.goBack()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await page.goForward()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await page.goForward()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await page.goForward()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Moments', exact: true })).toBeVisible()
  await expect(page.getByText('A sample community moment')).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(page.getByRole('heading', { name: 'Moments', exact: true })).toHaveCount(0)
  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByText('A sample community moment')).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await expectMemberProfileVisible(page)
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')

  // Follow in Discover, consume the result in Following, then unfollow from the member profile.
  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Following', exact: true }).last()).toHaveText('Following')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Following', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await expect(page.getByRole('button', { name: "Open Maya's profile" })).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await expect(page.locator('.member-follow-button')).toHaveText('Following · Unfollow')
  await page.locator('.member-follow-button').click()
  await expect(page.locator('.member-follow-button')).toHaveText('Follow')
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await expect(page.getByText('Your network starts here.')).toBeVisible()

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Discover', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  // A save made on Home must appear on Saved and disappear after removal.
  await page.getByRole('button', { name: 'Save moment' }).click()
  await expect(page.getByRole('button', { name: 'Remove saved moment' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Saved', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await expect(page.getByRole('button', { name: "Open Maya's profile" })).toBeVisible()
  await page.getByRole('button', { name: 'Remove saved moment' }).click()
  await expect(page.getByText('Nothing saved yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await page.goBack()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await page.goForward()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await page.goBack()
  await expect.poll(() => page.evaluate(() => window.location.hash)).not.toContain('/profile/')
  await page.goForward()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.getByRole('button', { name: "Open Test User's profile" }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + USER_ID)
  await expectMemberProfileVisible(page, 'Test User', false)
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.getByRole('heading', { name: 'Your feed' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.getByRole('button', { name: /Maya liked your moment/ }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.getByRole('button', { name: 'Create moment' }).click()
  await expect(page.getByRole('dialog', { name: 'Create a post' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Create a post' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Edit profile' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Close' }).last().click()
  await expect(page.getByRole('dialog', { name: 'Edit profile' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Discover' }).click()
  await page.getByRole('button', { name: 'Hot-noodles home' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  expect(pageErrors).toEqual([])
})

test('direct routes and unknown routes recover without leaving a blank page', async ({ page }) => {
  await page.goto('/#/saved')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.goto('/#/not-a-real-page')
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.goto('/#/profile/' + MEMBER_ID)
  await expectMemberProfileVisible(page)
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.goto('/#/profile/missing-member')
  await expect(page.locator('.member-profile-message.error-text')).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
})

test('mobile: bottom navigation, safe swipe paging, profile return, and viewport width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Mobile-specific touch and bottom-navigation coverage.')
  await page.setViewportSize({ width: 360, height: 780 })
  await signIn(page)

  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible()
  const width = await page.evaluate(() => window.innerWidth)
  expect(width).toBeLessThan(701)
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: 'Following' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Saved' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Discover' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/discover')
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Saved' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/saved')
  await page.getByRole('button', { name: 'Following' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  // Deliberately swipe as soon as the URL changes to catch stale route closures.
  await dispatchSwipe(page, '.hn-page-heading-copy', 'left')
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/following')
  await expect(page.getByRole('heading', { name: 'Following', exact: true })).toBeVisible()
  await dispatchSwipe(page, '.hn-page-heading-copy', 'right')
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()
  await dispatchSwipe(page, '.hn-page-heading-copy', 'left', 'vertical')
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await expectMemberProfileVisible(page)
  await expectNoHorizontalOverflow(page)
  await dispatchSwipe(page, '.member-profile-page', 'left')
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/profile/' + MEMBER_ID)
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/feed')

  await page.getByRole('button', { name: 'Create a moment' }).click()
  await expect(page.getByRole('dialog', { name: 'Create a post' })).toBeVisible()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog', { name: 'Create a post' })).toHaveCount(0)

  // Sweep the supported responsive widths and every primary section for horizontal overflow.
  for (const width of [320, 360, 390, 430, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [label, route] of [['Home', '#/feed'], ['Following', '#/following'], ['Saved', '#/saved'], ['Discover', '#/discover']]) {
      await page.getByRole('button', { name: label, exact: true }).click()
      await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(route)
      await expectNoHorizontalOverflow(page)
    }
  }
})


test('View Once rail opens an immersive viewer and consumes a clip only after playback ends', async ({ page }) => {
  const state = page.__viewOnceState
  state.statuses = [{
    statusId: 'status-maya',
    ownerId: MEMBER_ID,
    availableClipCount: 1,
    clipIds: ['clip-maya-1'],
    clips: [{
      clipId: 'clip-maya-1',
      durationMs: 1_000,
      publishedAt: '2026-12-24T10:00:00.000Z',
      expiresAt: '2026-12-24T22:00:00.000Z',
    }],
  }]
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = function () {
      const media = this
      Object.defineProperty(media, 'duration', { configurable: true, value: 1 })
      media.dispatchEvent(new Event('play'))
      window.setTimeout(() => {
        Object.defineProperty(media, 'currentTime', { configurable: true, value: 1 })
        media.dispatchEvent(new Event('timeupdate'))
        media.dispatchEvent(new Event('ended'))
      }, 180)
      return Promise.resolve()
    }
    HTMLMediaElement.prototype.pause = function () {
      this.dispatchEvent(new Event('pause'))
    }
  })
  await signIn(page)

  const rail = page.locator('.hn-view-once-rail')
  await expect(rail).toBeVisible()
  const cube = page.getByRole('button', { name: 'Open Maya status' })
  await expect(cube).toBeVisible()
  await cube.click()

  const viewer = page.getByRole('dialog', { name: 'Maya View Once status' })
  await expect(viewer).toBeVisible()
  await expect(viewer.getByText('1 of 1 · View Once')).toBeVisible()
  await expect(viewer.locator('video')).toHaveAttribute('preload', 'none')
  await viewer.getByRole('button', { name: 'Play clip' }).click()

  await expect.poll(() => state.started.length).toBe(1)
  await expect.poll(() => state.completed.length).toBe(1)
  await expect(viewer.getByText('Clip viewed')).toBeVisible()
  await viewer.getByLabel('Private reply').fill('That was a great moment.')
  await viewer.getByRole('button', { name: 'Send privately' }).click()
  await expect(viewer.getByText('Reply sent privately.')).toBeVisible()
  await expect.poll(() => state.replies['clip-maya-1']?.length || 0).toBe(1)
  await viewer.getByRole('button', { name: 'Done' }).click()
  await expect(viewer).toHaveCount(0)
  await expect(cube).toHaveCount(0)
  expect(state.claims).toEqual(['clip-maya-1'])
  expect(state.started).toEqual(['clip-maya-1'])
  expect(state.completed).toEqual(['clip-maya-1'])
  expect(state.replies['clip-maya-1'][0].text).toBe('That was a great moment.')
})

test('owner can inspect their active clips and remove them individually', async ({ page }) => {
  const state = page.__viewOnceState
  state.statuses = [{
    statusId: 'status-self',
    ownerId: USER_ID,
    availableClipCount: 2,
    clipIds: ['own-clip-1', 'own-clip-2'],
    clips: [
      { clipId: 'own-clip-1', durationMs: 4_000, publishedAt: '2026-12-24T10:00:00.000Z', expiresAt: '2026-12-24T22:00:00.000Z' },
      { clipId: 'own-clip-2', durationMs: 7_000, publishedAt: '2026-12-24T11:00:00.000Z', expiresAt: '2026-12-24T23:00:00.000Z' },
    ],
  }]
  await signIn(page)

  await page.getByRole('button', { name: 'Open your View Once status' }).click()
  const manager = page.getByRole('dialog', { name: 'Your View Once status' })
  await expect(manager).toBeVisible()
  await expect(manager.getByText('2 active clips')).toBeVisible()
  await manager.getByRole('button', { name: 'Remove' }).first().click()
  await expect.poll(() => state.removed.length).toBe(1)
  await expect(manager.getByText(/7 sec · Expires/)).toBeVisible()
  await expect(manager.getByText(/4 sec · Expires/)).toHaveCount(0)
  state.replies['own-clip-2'] = [{
    replyId: 'owner-reply-1', senderId: MEMBER_ID, ownerId: USER_ID,
    text: 'Thanks for sharing this.', createdAt: '2026-12-24T11:05:00.000Z',
  }]
  await manager.getByRole('button', { name: 'View replies' }).click()
  await expect(manager.getByText('Thanks for sharing this.')).toBeVisible()
  await manager.getByRole('button', { name: 'Remove' }).click()

  await expect(manager).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open your View Once status' })).toHaveCount(0)
  expect(state.removed).toEqual(['own-clip-1', 'own-clip-2'])
})

test('mobile View Once rail scrolls independently without adding page width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Mobile-only independent rail scrolling.')
  const state = page.__viewOnceState
  state.statuses = Array.from({ length: 12 }, (_, index) => ({
    statusId: 'status-' + index,
    ownerId: 'owner-' + index,
    availableClipCount: 1,
    clipIds: ['clip-' + index],
    clips: [{
      clipId: 'clip-' + index,
      durationMs: 3_000,
      publishedAt: '2026-12-24T10:00:00.000Z',
      expiresAt: '2026-12-24T22:00:00.000Z',
    }],
  }))
  await page.setViewportSize({ width: 360, height: 780 })
  await signIn(page)

  const rail = page.locator('.hn-view-once-rail')
  await expect(rail).toBeVisible()
  const before = await page.evaluate(() => window.scrollY)
  await rail.evaluate(element => { element.scrollTop = element.scrollHeight })
  const after = await rail.evaluate(element => ({ top: element.scrollTop, max: element.scrollHeight - element.clientHeight }))
  expect(after.max).toBeGreaterThan(0)
  expect(after.top).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
  await expectNoHorizontalOverflow(page)
})
