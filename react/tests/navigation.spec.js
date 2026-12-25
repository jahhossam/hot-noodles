import { test, expect } from '@playwright/test'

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

async function mockBackend(page) {
  let isFollowing = false
  let isSaved = false
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    const path = url.pathname
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' }
    if (path === '/api/moderation/view-once/queue' && method === 'GET') {
      return route.fulfill({
        status: 200, headers,
        body: JSON.stringify({ items: [{
          sessionId: 'moderation-session-001',
          assetId: 'moderation-asset-001',
          ownerId: MEMBER_ID,
          submittedAt: '2026-12-25T10:00:00.000Z',
          durationMs: 5000,
          processedSize: 1024 * 1024,
          posterSize: 12000,
        }] }),
      })
    }
    if (path === '/api/moderation/view-once/moderation-session-001/media' && method === 'GET') {
      return route.fulfill({ status: 200, headers: { 'content-type': 'video/mp4', 'cache-control': 'private, no-store' }, body: Buffer.from('synthetic-mp4-preview') })
    }
    if (path === '/api/moderation/view-once/moderation-session-001/decision' && method === 'POST') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({
        sessionId: 'moderation-session-001', moderationStatus: JSON.parse(route.request().postData() || '{}').decision,
        reviewedAt: '2026-12-25T10:05:00.000Z', reviewedBy: USER_ID, decisionNote: null,
      }) })
    }
    if (path === '/api/view-once/rail' && method === 'GET') {
      return route.fulfill({
        status: 200, headers,
        body: JSON.stringify({
          statuses: [{
            statusId: 'status-maya-001',
            ownerId: MEMBER_ID,
            availableClipCount: 1,
            clips: [{
              clipId: 'clip-maya-001',
              durationMs: 5000,
              publishedAt: '2026-12-24T08:00:00.000Z',
              expiresAt: '2026-12-24T20:00:00.000Z',
            }],
          }],
        }),
      })
    }
    if (path.endsWith('/claim') && method === 'POST') {
      return route.fulfill({
        status: 200, headers,
        body: JSON.stringify({ clipId: 'clip-maya-001', claimId: 'claim-maya-001', state: 'claimed' }),
      })
    }
    if (path.endsWith('/start') && method === 'POST') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ state: 'playing' }) })
    }
    if (path.endsWith('/complete') && method === 'POST') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ state: 'completed' }) })
    }
    if (path.endsWith('/replies') && method === 'POST') {
      return route.fulfill({ status: 201, headers, body: JSON.stringify({ replyId: 'reply-001', state: 'sent' }) })
    }
    if (path.endsWith('/replies') && method === 'GET') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ replies: [] }) })
    }
    if (path === '/api/uploads' && method === 'POST') {
      return route.fulfill({
        status: 201, headers,
        body: JSON.stringify({
          sessionId: 'upload-session-001',
          uploadPath: '/api/uploads/upload-session-001',
          coverPath: '/api/uploads/upload-session-001/cover',
          finalizePath: '/api/uploads/upload-session-001/finalize',
        }),
      })
    }
    if (path === '/api/uploads/upload-session-001/attest-rights' && method === 'POST') {
      return route.fulfill({
        status: 200, headers,
        body: JSON.stringify({ sessionId: 'upload-session-001', rightsAttested: true, rightsAttestedAt: '2026-12-25T10:00:00.000Z' }),
      })
    }
    if (path === '/api/uploads/upload-session-001' && method === 'PUT') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ state: 'uploaded' }) })
    }
    if (path === '/api/uploads/upload-session-001/cover' && method === 'POST') {
      return route.fulfill({ status: 201, headers, body: JSON.stringify({ coverUploaded: true }) })
    }
    if (path === '/api/uploads/upload-session-001/finalize' && method === 'POST') {
      return route.fulfill({ status: 201, headers, body: JSON.stringify({ state: 'finalized', assetId: 'asset-001' }) })
    }
    if (path === '/api/assets/asset-001/validate' && method === 'POST') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ lifecycleState: 'validation_passed' }) })
    }
    if (path === '/api/assets/asset-001/publish' && method === 'POST') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ lifecycleState: 'published' }) })
    }
    if (path.includes('/claim') && method === 'DELETE') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ state: 'released' }) })
    }
    if (method === 'DELETE') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ state: 'removed' }) })
    }
    return route.fulfill({ status: 404, headers, body: JSON.stringify({ error: 'Not found' }) })
  })
  await page.route('**/media/view-once/**', route =>
    route.fulfill({ status: 404, headers: { 'cache-control': 'no-store' }, body: '' }),
  )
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


test('View Once rail opens the owner manager and an immersive viewer', async ({ page }) => {
  await signIn(page)
  const rail = page.getByRole('complementary', { name: 'View Once statuses' })
  await expect(rail).toBeVisible()
  await page.getByRole('button', { name: 'Your status. Add or manage clips.' }).click()
  await expect(page.getByRole('dialog', { name: 'Your View Once' })).toBeVisible()
  await page.getByRole('button', { name: 'Close status manager' }).click()
  await page.getByRole('button', { name: 'Maya, 1 unseen clips' }).click()
  await expect(page.getByRole('dialog', { name: 'View Once viewer' })).toBeVisible()
  await expect(page.getByText('Maya', { exact: true }).last()).toBeVisible()
  await expect(page.getByLabel('Private reply')).toBeVisible()
  await page.getByRole('button', { name: 'Close View Once' }).click()
  await expect(page.getByRole('dialog', { name: 'View Once viewer' })).toHaveCount(0)
})

test('mobile View Once rail is a fixed, independently scrollable touch region', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Mobile-only rail touch behavior.')
  await signIn(page)
  const rail = page.locator('.hn-view-once-rail')
  await expect(rail).toBeVisible()
  const metrics = await rail.evaluate(element => {
    const style = getComputedStyle(element.querySelector('.hn-view-once-rail-list'))
    return {
      position: getComputedStyle(element).position,
      overflowY: style.overflowY,
      overscrollBehavior: style.overscrollBehavior,
      touchAction: style.touchAction,
      pageSwipeGuard: element.hasAttribute('data-no-page-swipe'),
    }
  })
  expect(metrics).toEqual({
    position: 'fixed',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    touchAction: 'pan-y',
    pageSwipeGuard: true,
  })
  await expectNoHorizontalOverflow(page)
})


test('owner can upload a short MP4 View Once clip into the private processing queue', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
      configurable: true,
      get() { return 5 },
    })
  })
  await signIn(page)
  await page.getByRole('button', { name: 'Your status. Add or manage clips.' }).click()
  await expect(page.getByRole('dialog', { name: 'Your View Once' })).toBeVisible()
  await page.locator('input[type="file"]').setInputFiles({
    name: 'test-clip.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0]),
  })
  const preview = page.locator('.hn-view-once-preview-wrap video')
  await expect(preview).toBeVisible()
  await preview.evaluate(video => video.dispatchEvent(new Event('loadedmetadata')))
  const publish = page.getByRole('button', { name: 'Publish clip' })
  const rightsCheckbox = page.getByRole('checkbox', {
    name: /I own this video or have permission to share it/,
  })
  await expect(publish).toBeDisabled()
  await rightsCheckbox.check()
  await expect(publish).toBeEnabled()
  await publish.click()
  const manager = page.getByRole('dialog', { name: 'Your View Once' })
  await expect(manager).toContainText(/Your clip is safely uploaded/, { timeout: 45000 })
  await expect(page.locator('.hn-view-once-manager-error')).toHaveCount(0)
  await expect(manager).toContainText('processing and approval are complete')
})


test('moderator can review a queued private video and record a decision', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/moderation')
  await expect(page.getByRole('heading', { name: 'Video review' })).toBeVisible()
  await expect(page.getByText('1 submission waiting')).toBeVisible()
  await page.getByRole('button', { name: 'Review video' }).click()
  await expect(page.getByRole('dialog', { name: 'Review video' })).toBeVisible()
  await expect(page.locator('.hn-moderation-dialog video')).toBeVisible()
  await page.getByLabel(/Review note/).fill('Reviewed against the community rules.')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Approve for validation' }).click()
  await expect(page.getByText(/Approved\. The clip remains unpublished/)).toBeVisible()
  await expect(page.getByText('All clear')).toBeVisible()
})
