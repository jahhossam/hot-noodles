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
  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' }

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
      const result = id.includes(MEMBER_ID) ? memberProfile : id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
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
    if (path.endsWith('/rest/v1/likes') || path.endsWith('/rest/v1/bookmarks') || path.endsWith('/rest/v1/follows')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goBack()
  await expect(page).not.toHaveURL(/#\/profile\//)
  await page.goForward()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: "Open Test User's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${USER_ID}import { test, expect } from '@playwright/test'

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
  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' }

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
      const result = id.includes(MEMBER_ID) ? memberProfile : id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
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
    if (path.endsWith('/rest/v1/likes') || path.endsWith('/rest/v1/bookmarks') || path.endsWith('/rest/v1/follows')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.getByRole('button', { name: /Maya liked your moment/ }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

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
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  expect(pageErrors).toEqual([])
})


test('direct routes and unknown routes recover without leaving a blank page', async ({ page }) => {
  await page.goto('/#/saved')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.goto('/#/not-a-real-page')
  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.goto(`/#/profile/${MEMBER_ID}`)
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)
})

test('mobile: bottom navigation, safe swipe paging, profile return, and viewport width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Mobile-specific touch and bottom-navigation coverage.')
  await page.setViewportSize({ width: 360, height: 780 })
  await signIn(page)

  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible()
  const width = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }))
  expect(width.scroll).toBeLessThanOrEqual(width.inner)

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 1, target, clientX: 310, clientY: 350 })
    const end = new Touch({ identifier: 1, target, clientX: 170, clientY: 355 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/following$/)

  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 2, target, clientX: 170, clientY: 355 })
    const end = new Touch({ identifier: 2, target, clientX: 315, clientY: 350 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/feed$/)

  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 3, target, clientX: 180, clientY: 200 })
    const end = new Touch({ identifier: 3, target, clientX: 175, clientY: 390 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}import { test, expect } from '@playwright/test'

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
  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' }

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
      const result = id.includes(MEMBER_ID) ? memberProfile : id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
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
    if (path.endsWith('/rest/v1/likes') || path.endsWith('/rest/v1/bookmarks') || path.endsWith('/rest/v1/follows')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: "Open Test User's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${USER_ID}import { test, expect } from '@playwright/test'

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
  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' }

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
      const result = id.includes(MEMBER_ID) ? memberProfile : id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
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
    if (path.endsWith('/rest/v1/likes') || path.endsWith('/rest/v1/bookmarks') || path.endsWith('/rest/v1/follows')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.getByRole('button', { name: /Maya liked your moment/ }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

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
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  expect(pageErrors).toEqual([])
})


test('direct routes and unknown routes recover without leaving a blank page', async ({ page }) => {
  await page.goto('/#/saved')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.goto('/#/not-a-real-page')
  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()
})

test('mobile: bottom navigation, safe swipe paging, profile return, and viewport width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Mobile-specific touch and bottom-navigation coverage.')
  await page.setViewportSize({ width: 360, height: 780 })
  await signIn(page)

  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible()
  const width = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }))
  expect(width.scroll).toBeLessThanOrEqual(width.inner)

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 1, target, clientX: 310, clientY: 350 })
    const end = new Touch({ identifier: 1, target, clientX: 170, clientY: 355 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/following$/)

  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 2, target, clientX: 170, clientY: 355 })
    const end = new Touch({ identifier: 2, target, clientX: 315, clientY: 350 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/feed$/)

  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 3, target, clientX: 180, clientY: 200 })
    const end = new Touch({ identifier: 3, target, clientX: 175, clientY: 390 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: "Open Maya's profile" }).click()
))
  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 4, target, clientX: 310, clientY: 350 })
    const end = new Touch({ identifier: 4, target, clientX: 170, clientY: 355 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}import { test, expect } from '@playwright/test'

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
  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' }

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
      const result = id.includes(MEMBER_ID) ? memberProfile : id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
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
    if (path.endsWith('/rest/v1/likes') || path.endsWith('/rest/v1/bookmarks') || path.endsWith('/rest/v1/follows')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: "Open Test User's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${USER_ID}import { test, expect } from '@playwright/test'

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
  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/json' }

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
      const result = id.includes(MEMBER_ID) ? memberProfile : id.includes(USER_ID) ? selfProfile : [memberProfile]
      return route.fulfill({ status: 200, headers, body: JSON.stringify(objectResponse ? result : Array.isArray(result) ? result : [result]) })
    }

    if (path.endsWith('/rest/v1/post_feed')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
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
    if (path.endsWith('/rest/v1/likes') || path.endsWith('/rest/v1/bookmarks') || path.endsWith('/rest/v1/follows')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    if (path.endsWith('/rest/v1/posts')) {
      if (method === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-range': '0-0/1' }, body: '' })
      return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
    }
    return route.fulfill({ status: 200, headers, body: JSON.stringify([]) })
  })
}

async function signIn(page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Hot-noodles home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
})

test('desktop: all primary routes, profile origins, notifications, overlays, and browser history stay coherent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop-specific navigation and header controls.')
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await signIn(page)

  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await expect(page.getByRole('heading', { name: 'Following' })).toBeVisible()

  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()

  await page.getByLabel('Search members or moments').fill('maya')
  await expect(page.getByRole('button', { name: "Open Maya's profile" }).first()).toBeVisible()
  await page.getByRole('button', { name: "Open Maya's profile" }).first().click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.getByRole('button', { name: "Open Maya's profile" }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
))
  await expect(page.getByRole('heading', { name: 'Member profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible()
  await page.getByRole('button', { name: /Maya liked your moment/ }).click()
  await expect(page).toHaveURL(new RegExp(`#/profile/${MEMBER_ID}$`))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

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
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  expect(pageErrors).toEqual([])
})


test('direct routes and unknown routes recover without leaving a blank page', async ({ page }) => {
  await page.goto('/#/saved')
  await expect(page.getByRole('heading', { name: 'Your moments, your people.' })).toBeVisible()
  await page.getByLabel('EMAIL').fill('tester@example.com')
  await page.getByLabel('PASSWORD').fill('not-a-real-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await expect(page.getByRole('heading', { name: 'Saved moments' })).toBeVisible()

  await page.goto('/#/not-a-real-page')
  await expect(page).toHaveURL(/#\/feed$/)
  await expect(page.getByRole('heading', { name: 'Your feed' })).toBeVisible()
})

test('mobile: bottom navigation, safe swipe paging, profile return, and viewport width', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Mobile-specific touch and bottom-navigation coverage.')
  await page.setViewportSize({ width: 360, height: 780 })
  await signIn(page)

  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible()
  const width = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }))
  expect(width.scroll).toBeLessThanOrEqual(width.inner)

  await page.getByRole('button', { name: 'Following' }).click()
  await expect(page).toHaveURL(/#\/following$/)
  await page.getByRole('button', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/#\/saved$/)
  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page).toHaveURL(/#\/discover$/)

  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/#\/feed$/)
  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 1, target, clientX: 310, clientY: 350 })
    const end = new Touch({ identifier: 1, target, clientX: 170, clientY: 355 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/following$/)

  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 2, target, clientX: 170, clientY: 355 })
    const end = new Touch({ identifier: 2, target, clientX: 315, clientY: 350 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/feed$/)

  await page.evaluate(() => {
    const target = document.querySelector('.hn-main-content')
    const start = new Touch({ identifier: 3, target, clientX: 180, clientY: 200 })
    const end = new Touch({ identifier: 3, target, clientX: 175, clientY: 390 })
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }))
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }))
  })
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: "Open Maya's profile" }).click()
))
  await page.getByRole('button', { name: 'Back to community' }).click()
  await expect(page).toHaveURL(/#\/feed$/)

  await page.getByRole('button', { name: 'Create a moment' }).click()
  await expect(page.getByRole('dialog', { name: 'Create a post' })).toBeVisible()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog', { name: 'Create a post' })).toHaveCount(0)
})
