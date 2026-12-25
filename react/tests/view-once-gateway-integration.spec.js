import { test, expect } from '@playwright/test'

const supabaseStorageKey = 'sb-uqtrujlkxkvercdcdwml-auth-token'
const ownerToken = 'owner-local-test-token-0000000001'
const viewerToken = 'viewer-local-test-token-0000000002'
const secondViewerToken = 'viewer-two-local-test-token-0003'
const ownerId = '10000000-0000-4000-8000-000000000001'
const viewerId = '10000000-0000-4000-8000-000000000002'
const secondViewerId = '10000000-0000-4000-8000-000000000003'

async function signIn(page, token, userId) {
  await page.addInitScript(({ storageKey, accessToken, id }) => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600
    if (!localStorage.getItem(storageKey)) localStorage.setItem(storageKey, JSON.stringify({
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

test('View Once TUS client resumes from the server offset after an interrupted chunk', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Run the TUS protocol test once per browser suite.')
  await signIn(page, ownerToken, ownerId)

  let offset = 0
  let patchCount = 0
  let headCount = 0
  let createdMetadata = ''
  await page.route('https://tus.example.test/**', async route => {
    const method = route.request().method()
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, HEAD, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, tus-resumable, upload-length, upload-metadata, upload-offset, x-upsert, content-type',
      'Access-Control-Expose-Headers': 'Location, Upload-Offset, Upload-Length, Tus-Resumable',
    }
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors })
      return
    }
    if (method === 'POST') {
      createdMetadata = route.request().headers()['upload-metadata'] || ''
      await route.fulfill({
        status: 201,
        headers: {
          ...cors,
          Location: '/storage/v1/upload/resumable/test-upload-123',
          'Tus-Resumable': '1.0.0',
        },
      })
      return
    }
    if (method === 'HEAD') {
      headCount += 1
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Tus-Resumable': '1.0.0', 'Upload-Offset': String(offset), 'Upload-Length': String(7 * 1024 * 1024) },
      })
      return
    }
    if (method === 'PATCH') {
      patchCount += 1
      const chunk = route.request().postDataBuffer()
      offset += chunk.length
      if (patchCount === 1) {
        await route.abort('failed')
        return
      }
      await route.fulfill({
        status: 204,
        headers: { ...cors, 'Tus-Resumable': '1.0.0', 'Upload-Offset': String(offset) },
      })
      return
    }
    await route.fulfill({ status: 405, headers: cors })
  })

  const result = await page.evaluate(async () => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const file = new Blob([new Uint8Array(7 * 1024 * 1024)], { type: 'video/mp4' })
    const progress = []
    const upload = {
      sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tusEndpoint: 'https://tus.example.test/storage/v1/upload/resumable',
      bucketName: 'private-media',
      objectName: 'staging/view-once/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      maximumBytes: 50 * 1024 * 1024,
    }
    const completed = await api.uploadTus(upload, file, (sent, total) => progress.push([sent, total]))
    return { completed, progress, fileSize: file.size }
  })

  expect(result.completed.uploadedSize).toBe(result.fileSize)
  expect(result.progress.at(-1)).toEqual([result.fileSize, result.fileSize])
  expect(patchCount).toBeGreaterThanOrEqual(2)
  expect(headCount).toBeGreaterThanOrEqual(2)
  expect(createdMetadata).toContain('bucketName ')
  expect(createdMetadata).toContain('objectName ')
})

test('View Once TUS client replaces an expired saved upload URL with a fresh session', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Run the TUS expiry test once per browser suite.')
  await signIn(page, ownerToken, ownerId)

  const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const resumeKey = 'hn:view-once:tus:' + ownerId + ':' + sessionId
  const oldUrl = 'https://tus.example.test/storage/v1/upload/resumable/expired-upload'
  const newUrl = 'https://tus.example.test/storage/v1/upload/resumable/fresh-upload'
  let oldHeadCount = 0
  let createCount = 0
  await page.evaluate(({ key, url }) => sessionStorage.setItem(key, url), { key: resumeKey, url: oldUrl })

  await page.route('https://tus.example.test/**', async route => {
    const method = route.request().method()
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, HEAD, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, tus-resumable, upload-length, upload-metadata, upload-offset, x-upsert, content-type',
      'Access-Control-Expose-Headers': 'Location, Upload-Offset, Upload-Length, Tus-Resumable',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (method === 'HEAD' && route.request().url() === oldUrl) {
      oldHeadCount += 1
      return route.fulfill({ status: 404, headers: cors })
    }
    if (method === 'POST') {
      createCount += 1
      return route.fulfill({ status: 201, headers: { ...cors, Location: newUrl, 'Tus-Resumable': '1.0.0' } })
    }
    if (method === 'HEAD' && route.request().url() === newUrl) {
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'Tus-Resumable': '1.0.0', 'Upload-Offset': '0', 'Upload-Length': '1024' },
      })
    }
    if (method === 'PATCH') {
      return route.fulfill({ status: 204, headers: { ...cors, 'Tus-Resumable': '1.0.0', 'Upload-Offset': '1024' } })
    }
    return route.fulfill({ status: 405, headers: cors })
  })

  const result = await page.evaluate(async ({ sessionId }) => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const file = new Blob([new Uint8Array(1024)], { type: 'video/mp4' })
    const upload = {
      sessionId,
      tusEndpoint: 'https://tus.example.test/storage/v1/upload/resumable',
      bucketName: 'private-media',
      objectName: 'staging/view-once/' + sessionId,
      maximumBytes: 50 * 1024 * 1024,
    }
    const completed = await api.uploadTus(upload, file)
    const key = 'hn:view-once:tus:' + ownerId + ':' + sessionId
    return { uploadedSize: completed.uploadedSize, savedUrl: sessionStorage.getItem(key) }
  }, { sessionId })

  expect(oldHeadCount).toBe(1)
  expect(createCount).toBe(1)
  expect(result.uploadedSize).toBe(1024)
  expect(result.savedUrl).toBe(newUrl)
})

test('View Once TUS client preserves a saved URL when its HEAD check fails transiently', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Run the TUS retry test once per browser suite.')
  await signIn(page, ownerToken, ownerId)

  const sessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const resumeKey = 'hn:view-once:tus:' + ownerId + ':' + sessionId
  const savedUrl = 'https://tus.example.test/storage/v1/upload/resumable/temporarily-unavailable'
  let createCount = 0
  await page.evaluate(({ key, url }) => sessionStorage.setItem(key, url), { key: resumeKey, url: savedUrl })

  await page.route('https://tus.example.test/**', async route => {
    const method = route.request().method()
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, HEAD, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, tus-resumable, upload-length, upload-metadata, upload-offset, x-upsert, content-type',
      'Access-Control-Expose-Headers': 'Location, Upload-Offset, Upload-Length, Tus-Resumable',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (method === 'HEAD') return route.fulfill({ status: 503, headers: cors })
    if (method === 'POST') {
      createCount += 1
      return route.fulfill({ status: 201, headers: { ...cors, Location: savedUrl, 'Tus-Resumable': '1.0.0' } })
    }
    return route.fulfill({ status: 405, headers: cors })
  })

  const result = await page.evaluate(async ({ sessionId }) => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const file = new Blob([new Uint8Array(1024)], { type: 'video/mp4' })
    const upload = {
      sessionId,
      tusEndpoint: 'https://tus.example.test/storage/v1/upload/resumable',
      bucketName: 'private-media',
      objectName: 'staging/view-once/' + sessionId,
      maximumBytes: 50 * 1024 * 1024,
    }
    let error = ''
    try { await api.uploadTus(upload, file) } catch (caught) { error = caught.message }
    const key = 'hn:view-once:tus:' + ownerId + ':' + sessionId
    return { error, savedUrl: sessionStorage.getItem(key) }
  }, { sessionId })

  expect(result.error).toContain('503')
  expect(result.savedUrl).toBe(savedUrl)
  expect(createCount).toBe(0)
})

test('View Once TUS client refuses upload locations outside the configured Storage origin', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Run the TUS security test once per browser suite.')
  await signIn(page, ownerToken, ownerId)
  let attackerRequests = 0
  await page.route('https://tus.example.test/**', async route => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'authorization, apikey, tus-resumable, upload-length, upload-metadata, x-upsert',
        },
      })
      return
    }
    await route.fulfill({
      status: 201,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Location',
        Location: 'https://attacker.example/collect-token',
      },
    })
  })
  await page.route('https://attacker.example/**', async route => {
    attackerRequests += 1
    await route.fulfill({ status: 200 })
  })
  const message = await page.evaluate(async () => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    try {
      await api.uploadTus({
        sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        tusEndpoint: 'https://tus.example.test/storage/v1/upload/resumable',
        bucketName: 'private-media',
        objectName: 'staging/view-once/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        maximumBytes: 1024,
      }, new Blob([new Uint8Array([1])], { type: 'video/mp4' }))
      return 'unexpected success'
    } catch (error) {
      return error.message
    }
  })
  expect(message).toMatch(/unsafe resumable upload location/)
  expect(attackerRequests).toBe(0)
})

test('React View Once API uses bearer auth through same-origin proxy and enforces viewer leases', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'The shared local gateway has one synthetic clip; run this integration test once per CI job.')
  const ownerContext = await browser.newContext()
  const ownerPage = await ownerContext.newPage()
  await signIn(ownerPage, ownerToken, ownerId)
  expect(await importApi(ownerPage)).toBe(true)
  if (process.env.DATABASE_URL) {
    const healthResponse = await fetch('http://127.0.0.1:4179/health')
    const health = await healthResponse.json()
    expect(health.accessRepository).toBe('postgresql-local-poc')
  }
  const ownerRail = await ownerPage.evaluate(async () => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.rail()).statuses)
  expect(ownerRail.some(status => status.ownerId === ownerId)).toBe(true)
  const uploadGate = await ownerPage.evaluate(async () => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const bytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const expectedSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const session = await api.createUpload({
      product: 'view_once',
      expectedSize: bytes.length,
      expectedSha256,
      durationMs: 5000,
      contentType: 'video/mp4',
    })
    await api.uploadBytes(session.uploadPath, new Blob([bytes], { type: 'video/mp4' }), 'video/mp4')
    const finalized = await api.finalize(session.sessionId)
    let validationError = ''
    let publishError = ''
    try { await api.validate(finalized.assetId) } catch (error) { validationError = error.message }
    try { await api.publish(finalized.assetId) } catch (error) { publishError = error.message }
    const afterRail = await api.rail()
    const appearsInRail = afterRail.statuses.some(status => (status.clips || []).some(clip => clip.clipId === finalized.assetId))
    return { assetId: finalized.assetId, lifecycleState: finalized.lifecycleState, validationError, publishError, appearsInRail }
  })
  expect(uploadGate.lifecycleState).toBe('awaiting_validation')
  expect(uploadGate.validationError).toMatch(/worker processing and a separate approval gate/)
  expect(uploadGate.publishError).toMatch(/must pass validation/)
  expect(uploadGate.appearsInRail).toBe(false)

  const seededClip = ownerRail.flatMap(status => status.clips || []).find(clip => clip.clipId)
  expect(seededClip).toBeTruthy()
  const viewerContext = await browser.newContext()
  const viewerPage = await viewerContext.newPage()
  await signIn(viewerPage, viewerToken, viewerId)
  const viewerRail = await viewerPage.evaluate(async () => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.rail()).statuses)
  const clip = viewerRail.flatMap(status => status.clips || []).find(item => item.clipId === seededClip.clipId)
  expect(clip).toBeTruthy()
  const clipId = clip.clipId

  const claim = await viewerPage.evaluate(async clipId => {
    const result = await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.claim(clipId)
    return { state: result.state, claimId: result.claimId }
  }, clipId)
  expect(claim.state).toBe('reserved')
  expect(claim.claimId).toBeTruthy()
  const mediaStatus = await viewerPage.evaluate(async clipId => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const response = await fetch(api.mediaUrl(clipId), { headers: { Range: 'bytes=0-15' }, credentials: 'include' })
    return { status: response.status, contentRange: response.headers.get('content-range') }
  }, clipId)
  expect(mediaStatus.status).toBe(206)
  expect(mediaStatus.contentRange).toMatch(/^bytes 0-15\//)

  const replyCheck = await viewerPage.evaluate(async clipId => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const sent = await api.sendReply(clipId, 'Private integration reply')
    const ownReplies = await api.replies(clipId)
    return { sentText: sent.reply.text, texts: ownReplies.replies.map(reply => reply.text) }
  }, clipId)
  expect(replyCheck.sentText).toBe('Private integration reply')
  expect(replyCheck.texts).toContain('Private integration reply')
  const ownerReplies = await ownerPage.evaluate(async clipId => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    return (await api.replies(clipId)).replies.map(reply => reply.text)
  }, clipId)
  expect(ownerReplies).toContain('Private integration reply')

  let claimToRelease = claim.claimId
  if (process.env.DATABASE_URL) {
    const expiredResponse = await fetch('http://127.0.0.1:4179/__test/expire-view-once-claim', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + viewerToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ clipId, leaseId: claim.claimId }),
    })
    expect(expiredResponse.status).toBe(200)
    const recoveredClaim = await viewerPage.evaluate(async clipId => {
      const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
      const result = await api.claim(clipId)
      return { state: result.state, claimId: result.claimId }
    }, clipId)
    expect(recoveredClaim.state).toBe('reserved')
    expect(recoveredClaim.claimId).not.toBe(claim.claimId)
    const repliesAfterRecovery = await viewerPage.evaluate(async clipId => {
      const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
      return (await api.replies(clipId)).replies.map(reply => reply.text)
    }, clipId)
    expect(repliesAfterRecovery).toContain('Private integration reply')
    claimToRelease = recoveredClaim.claimId
  }
  await viewerPage.evaluate(async ({ clipId, claimId }) => {
    await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.release(clipId, claimId)
  }, { clipId, claimId: claimToRelease })

  await viewerPage.evaluate(async ({ storageKey, accessToken, id }) => {
    const { supabase } = await import('/src/lib/supabase.js')
    await supabase.auth.signOut({ scope: 'local' })
    const expiresAt = Math.floor(Date.now() / 1000) + 3600
    localStorage.setItem(storageKey, JSON.stringify({
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiresAt,
      refresh_token: 'local-test-refresh-token-not-used',
      user: { id, aud: 'authenticated', role: 'authenticated', email: id + '@local.test' },
    }))
  }, { storageKey: supabaseStorageKey, accessToken: secondViewerToken, id: secondViewerId })
  await viewerPage.reload()
  const switchedRail = await viewerPage.evaluate(async () => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.rail()).statuses)
  expect(switchedRail.some(status => status.ownerId === ownerId)).toBe(true)
  const privateReplyDenied = await viewerPage.evaluate(async clipId => {
    try {
      await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.replies(clipId)
      return 'allowed'
    } catch (error) { return error.message }
  }, clipId)
  expect(privateReplyDenied).toMatch(/Only the clip owner and its viewer/)
  const secondViewerClaim = await viewerPage.evaluate(async clipId => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.claim(clipId)).state, clipId)
  expect(secondViewerClaim).toBe('reserved')
  const secondViewerMediaStatus = await viewerPage.evaluate(async clipId => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const response = await fetch(api.mediaUrl(clipId), { headers: { Range: 'bytes=0-15' }, credentials: 'include' })
    return response.status
  }, clipId)
  expect(secondViewerMediaStatus).toBe(206)
  const secondViewerReplies = await viewerPage.evaluate(async clipId => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    return (await api.replies(clipId)).replies.length
  }, clipId)
  expect(secondViewerReplies).toBe(0)

  const removal = await ownerPage.evaluate(async clipId => (await (await import('/src/lib/viewOnceApi.js')).viewOnceApi.remove(clipId)).lifecycleState, clipId)
  expect(removal).toBe('removed')
  const mediaAfterRemoval = await viewerPage.evaluate(async clipId => {
    const api = (await import('/src/lib/viewOnceApi.js')).viewOnceApi
    const response = await fetch(api.mediaUrl(clipId), { credentials: 'include' })
    return response.status
  }, clipId)
  expect([401, 403, 404, 409, 410]).toContain(mediaAfterRemoval)

  await viewerContext.close()
  await ownerContext.close()
})
