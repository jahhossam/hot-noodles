import { test, expect } from '@playwright/test'

const supabaseStorageKey = 'sb-uqtrujlkxkvercdcdwml-auth-token'
const ownerToken = 'owner-local-test-token-0000000001'
const viewerToken = 'viewer-local-test-token-0000000002'
const secondViewerToken = 'viewer-two-local-test-token-0003'

async function signIn(page, token, userId) {
  await page.addInitScript(({ storageKey, accessToken, id }) => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600
    localStorage.setItem(storageKey, JSON.stringify({
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiresAt,
      refresh_token: 'local-test-refresh-token-not-used',
      user: { id, aud: 'authenticated', role: 'authenticated', email: id + '@local.test' },
    }))
  }, { storageKey: supabaseStorageKey, accessToken: token, id: userId })
  await page.goto('/')
}

async function importApi(page) {
  return page.evaluate(async () => {
    const module = await import('/src/lib/viewOnceApi.js')
    return module.isViewOnceEnabled
  })
}

test('React View Once API uses bearer auth through same-origin proxy and enforces viewer leases', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'The shared local gateway has one synthetic clip; run this integration test once per CI job.')
  const ownerContext = await browser.newContext()
  const ownerPage = await ownerContext.newPage()
  await signIn(ownerPage, ownerToken, 'owner-1')
  expect(await importApi(ownerPage)).toBe(true)
  const ownerRail = await ownerPage.evaluate(async () => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.rail()).statuses)
  expect(ownerRail.some(status => status.ownerId === 'owner-1')).toBe(true)

  const viewerContext = await browser.newContext()
  const viewerPage = await viewerContext.newPage()
  await signIn(viewerPage, viewerToken, 'member-1')
  const viewerRail = await viewerPage.evaluate(async () => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.rail()).statuses)
  const clip = viewerRail.flatMap(status => status.clips || []).find(item => item.clipId === 'clip-a')
  expect(clip).toBeTruthy()

  const claim = await viewerPage.evaluate(async () => {
    const result = await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.claim('clip-a')
    return { state: result.state, claimId: result.claimId }
  })
  expect(claim.state).toBe('reserved')
  expect(claim.claimId).toBeTruthy()
  const mediaStatus = await viewerPage.evaluate(async () => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const response = await fetch(api.mediaUrl('clip-a'), { headers: { Range: 'bytes=0-15' }, credentials: 'include' })
    return { status: response.status, contentRange: response.headers.get('content-range') }
  })
  expect(mediaStatus.status).toBe(206)
  expect(mediaStatus.contentRange).toMatch(/^bytes 0-15\//)
  await viewerPage.evaluate(async claimId => {
    await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.release('clip-a', claimId)
  }, claim.claimId)

  const secondContext = await browser.newContext()
  const secondPage = await secondContext.newPage()
  await signIn(secondPage, secondViewerToken, 'member-2')
  const secondViewerClaim = await secondPage.evaluate(async () => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.claim('clip-a')).state)
  expect(secondViewerClaim).toBe('reserved')
  const secondViewerMediaStatus = await secondPage.evaluate(async () => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const response = await fetch(api.mediaUrl('clip-a'), { headers: { Range: 'bytes=0-15' }, credentials: 'include' })
    return response.status
  })
  expect(secondViewerMediaStatus).toBe(206)

  await secondContext.close()
  await viewerContext.close()
  await ownerContext.close()
})
