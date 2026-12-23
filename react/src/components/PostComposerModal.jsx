import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { communityKeys } from '../hooks/useCommunityData'
import { useDialogAccessibility } from '../hooks/useDialogAccessibility'

async function edge(name, body, signal) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body),
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error || 'The request could not be completed.')
  return payload
}

async function getPersonalRoom(userId) {
  const { data, error } = await supabase.from('rooms').select('id')
    .eq('owner_id', userId).maybeSingle()
  if (error) throw error
  if (data) return data.id

  const created = await supabase.from('rooms').insert({
    owner_id: userId,
    title: 'My moments',
    description: 'A personal space for my moments.',
    visibility: 'public',
  }).select('id').single()

  if (!created.error) return created.data.id
  if (created.error.code !== '23505') throw created.error

  // Another publish request may have created the account's room concurrently.
  const { data: existing, error: lookupError } = await supabase.from('rooms')
    .select('id').eq('owner_id', userId).maybeSingle()
  if (lookupError) throw lookupError
  if (!existing) throw created.error
  return existing.id
}

const TUS_CHUNK_SIZE = 6 * 1024 * 1024
const TUS_VERSION = '1.0.0'
const RESUME_PREFIX = 'hot-noodles:tus-upload:'

function uploadFileFingerprint(file) {
  return JSON.stringify([file.name, file.size, file.type, file.lastModified])
}

function uploadResumeKey(userId, file) {
  // Keep the account ID in the key so one signed-in account cannot discover another account's session.
  return RESUME_PREFIX + [userId, file.name, file.size, file.type, file.lastModified].join(':')
}

function readResume(key, userId, file) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    const expired = !Number.isFinite(value?.createdAt) || Date.now() - value.createdAt > 23 * 60 * 60 * 1000
    const wrongOwner = value?.ownerId && value.ownerId !== userId
    const wrongFile = value?.fileFingerprint && value.fileFingerprint !== uploadFileFingerprint(file)
    if (!value?.uploadUrl || !value?.prepared?.bucket || !value?.prepared?.object_key || expired || wrongOwner || wrongFile) {
      localStorage.removeItem(key)
      return null
    }
    // Older records are accepted because their storage key already includes this account and file fingerprint.
    return value
  } catch {
    return null
  }
}

function writeResume(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch {
    // Upload still works in private browsing; only cross-reload resume is unavailable.
  }
}

function clearResume(key) {
  try { localStorage.removeItem(key) } catch { /* Storage may be unavailable. */ }
}

const PUBLISH_ATTEMPT_PREFIX = 'hot-noodles:publish-attempt:'

function publishAttemptKey(userId, file) {
  return PUBLISH_ATTEMPT_PREFIX + [userId, file.name, file.size, file.type, file.lastModified].join(':')
}

function readPublishAttempt(userId, file) {
  try {
    const value = JSON.parse(localStorage.getItem(publishAttemptKey(userId, file)) || 'null')
    const expired = !Number.isFinite(value?.createdAt) || Date.now() - value.createdAt > 7 * 24 * 60 * 60 * 1000
    if (!value?.id || typeof value.caption !== 'string' || !['public', 'locked'].includes(value.visibility) ||
      !Number.isFinite(Number(value.threshold)) || expired) return null
    return value
  } catch {
    return null
  }
}

function writePublishAttempt(userId, file, value) {
  try {
    localStorage.setItem(publishAttemptKey(userId, file), JSON.stringify(value))
    return true
  } catch {
    // The current session still remains idempotent if browser storage is unavailable.
    return false
  }
}

function clearPublishAttempt(userId, file) {
  try { localStorage.removeItem(publishAttemptKey(userId, file)) } catch { /* Storage may be unavailable. */ }
}

function updatePublishAttempt(userId, file, patch) {
  const current = readPublishAttempt(userId, file)
  if (!current) return false
  return writePublishAttempt(userId, file, { ...current, ...patch })
}

function encodeTusMetadata(value) {
  return btoa(value)
}

function requestTusOffset(uploadUrl, signal) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('HEAD', uploadUrl)
    request.setRequestHeader('Tus-Resumable', TUS_VERSION)
    const abort = () => request.abort()
    signal?.addEventListener('abort', abort, { once: true })
    request.addEventListener('loadend', () => signal?.removeEventListener('abort', abort), { once: true })
    if (signal?.aborted) { request.abort(); reject(new DOMException('Upload cancelled.', 'AbortError')); return }
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        const offset = Number(request.getResponseHeader('Upload-Offset'))
        if (Number.isSafeInteger(offset) && offset >= 0) resolve(offset)
        else reject(new Error('The upload server returned an invalid resume position.'))
      } else if (request.status === 404 || request.status === 410) {
        resolve(null)
      } else {
        reject(new Error('Could not reconnect to the previous upload (HTTP ' + request.status + ').'))
      }
    })
    request.addEventListener('error', () => reject(new Error('Network connection interrupted while checking upload progress.')))
    request.addEventListener('abort', () => reject(new DOMException('Upload cancelled.', 'AbortError')))
    request.send()
  })
}

function createTusUploadUrl(prepared, file, session, signal) {
  const projectUrl = new URL(import.meta.env.VITE_SUPABASE_URL)
  const projectRef = projectUrl.hostname.split('.')[0]
  const endpoint = 'https://' + projectRef + '.storage.supabase.co/storage/v1/upload/resumable'
  const metadata = [
    ['bucketName', prepared.bucket],
    ['objectName', prepared.object_key],
    ['contentType', file.type],
    ['cacheControl', '3600'],
  ].map(([key, value]) => key + ' ' + encodeTusMetadata(value)).join(',')

  return fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      Authorization: 'Bearer ' + session.access_token,
      'x-signature': prepared.token,
      'Tus-Resumable': TUS_VERSION,
      'Upload-Length': String(file.size),
      'Upload-Metadata': metadata,
    },
    signal,
  }).then(response => {
    if (response.status !== 201) {
      throw new Error('Could not start resumable upload (HTTP ' + response.status + ').')
    }
    const location = response.headers.get('Location')
    if (!location) throw new Error('The upload server did not return a resumable upload URL.')
    return new URL(location, endpoint).toString()
  })
}

function sendTusChunk(uploadUrl, file, offset, onProgress, signal) {
  const end = Math.min(offset + TUS_CHUNK_SIZE, file.size)
  const chunk = file.slice(offset, end)
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PATCH', uploadUrl)
    const abort = () => request.abort()
    signal?.addEventListener('abort', abort, { once: true })
    request.addEventListener('loadend', () => signal?.removeEventListener('abort', abort), { once: true })
    if (signal?.aborted) { request.abort(); reject(new DOMException('Upload cancelled.', 'AbortError')); return }
    request.setRequestHeader('Tus-Resumable', TUS_VERSION)
    request.setRequestHeader('Upload-Offset', String(offset))
    request.setRequestHeader('Content-Type', 'application/offset+octet-stream')
    request.upload.addEventListener('progress', event => {
      if (event.lengthComputable) onProgress(Math.min(file.size, offset + event.loaded), file.size)
    })
    request.addEventListener('load', () => {
      if (request.status === 204) {
        const nextOffset = Number(request.getResponseHeader('Upload-Offset'))
        if (Number.isSafeInteger(nextOffset) && nextOffset > offset) resolve(nextOffset)
        else reject(new Error('The upload server did not confirm the latest chunk.'))
      } else if (request.status === 409 || request.status === 404 || request.status === 410) {
        // Re-check the server offset; a missing/expired session is restarted by the caller.
        resolve(null)
      } else {
        reject(new Error('Photo upload failed (HTTP ' + request.status + ').'))
      }
    })
    request.addEventListener('error', () => reject(new Error('Network connection interrupted during photo upload.')))
    request.addEventListener('abort', () => reject(new Error('Photo upload was interrupted.')))
    request.send(chunk)
  })
}

async function deleteTusUpload(uploadUrl) {
  if (!uploadUrl) return false
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return false
    const response = await fetch(uploadUrl, {
      method: 'DELETE',
      headers: {
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization: 'Bearer ' + session.access_token,
        'Tus-Resumable': TUS_VERSION,
      },
    })
    return response.ok || response.status === 404 || response.status === 410
  } catch {
    return false
  }
}

function waitForRetry(delay, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, delay)
    const abort = () => { clearTimeout(timer); reject(new DOMException('Upload cancelled.', 'AbortError')) }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

async function uploadFileResumable({ userId, file, onProgress, onStage, signal }) {
  const key = uploadResumeKey(userId, file)
  let saved = null
  let prepared = null
  let uploadUrl = null

  try {
    // A persisted upload can only be resumed after the same account has signed back in.
    const { data: { session }, error: sessionError } = await supabase.auth.getSession()
    if (sessionError) throw sessionError
    if (!session?.user?.id || session.user.id !== userId) {
      throw new Error('This unfinished upload belongs to a different account. Sign in to the original account to resume it.')
    }

    saved = readResume(key, userId, file)
    prepared = saved?.prepared || null
    uploadUrl = saved?.uploadUrl || null
    if (uploadUrl) {
      onStage('Reconnecting to previous upload…')
      const previousOffset = await requestTusOffset(uploadUrl, signal)
      if (previousOffset === null) {
        clearResume(key)
        saved = null
        prepared = null
        uploadUrl = null
      }
    }

    async function startFreshUpload(stage = 'Preparing secure upload…') {
      clearResume(key)
      onStage(stage)
      if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError')
      prepared = await edge('media-upload-url', { mime_type: file.type, size_bytes: file.size }, signal)
      if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError')
      if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
      onStage('Starting a fresh upload…')
      uploadUrl = await createTusUploadUrl(prepared, file, session, signal)
      saved = {
        uploadUrl,
        ownerId: userId,
        fileFingerprint: uploadFileFingerprint(file),
        prepared: { bucket: prepared.bucket, object_key: prepared.object_key },
        createdAt: Date.now(),
      }
      writeResume(key, saved)
      const freshOffset = await requestTusOffset(uploadUrl, signal)
      if (freshOffset === null) {
        clearResume(key)
        throw new Error('A fresh upload session could not be established. Please try again.')
      }
      return freshOffset
    }

    let offset
    if (!uploadUrl) {
      offset = await startFreshUpload()
    } else {
      offset = await requestTusOffset(uploadUrl, signal)
      if (offset === null) {
        onStage('Previous upload expired — starting again…')
        offset = await startFreshUpload('Preparing a fresh upload…')
      }
    }

    let retryCount = 0
    while (offset < file.size) {
      onStage('Uploading photo…')
      onProgress(Math.min(100, Math.round((offset / file.size) * 100)))
      try {
        const nextOffset = await sendTusChunk(uploadUrl, file, offset, (uploaded, total) => {
          onProgress(Math.min(100, Math.round((uploaded / total) * 100)))
        }, signal)
        if (nextOffset === null) {
          const serverOffset = await requestTusOffset(uploadUrl, signal)
          offset = serverOffset === null
            ? await startFreshUpload('Previous upload expired — preparing a fresh upload…')
            : serverOffset
        } else {
          offset = nextOffset
        }
        retryCount = 0
      } catch (error) {
        if (signal?.aborted || error.name === 'AbortError') throw new DOMException('Upload cancelled.', 'AbortError')
        retryCount += 1
        if (retryCount > 4) throw error
        onStage('Connection interrupted — reconnecting…')
        await waitForRetry([0, 3000, 5000, 10000, 20000][retryCount], signal)
        const serverOffset = await requestTusOffset(uploadUrl, signal)
        offset = serverOffset === null
          ? await startFreshUpload('Upload session expired — preparing a fresh upload…')
          : serverOffset
      }
    }

    // Persist the completed object reference before deleting the TUS recovery record.
    // If browser storage is temporarily unavailable, retain the TUS record so a reload
    // can still recover the completed upload and retry this persistence step.
    const attemptSaved = updatePublishAttempt(userId, file, {
      prepared: { bucket: prepared.bucket, object_key: prepared.object_key },
    })
    if (attemptSaved) clearResume(key)
    onProgress(100)
    return prepared
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') {
      onStage('Cancelling upload…')
      const sessionRemoved = await deleteTusUpload(uploadUrl)
      clearResume(key)
      if (!sessionRemoved && uploadUrl) onStage('Upload cancelled. Temporary upload data will expire automatically.')
      throw new DOMException('Upload cancelled.', 'AbortError')
    }
    throw error
  }
}
function matchesPublishAttempt(post, expected) {
  const expectedThreshold = expected.visibility === 'locked' ? Math.max(1, Number(expected.threshold) || 10) : 0
  return Boolean(post && post.owner_id === expected.userId && post.status === 'published' &&
    post.caption === expected.caption.trim() && post.visibility === expected.visibility &&
    Number(post.boost_threshold) === expectedThreshold && typeof post.media_id === 'string' &&
    (!expected.mediaId || post.media_id === expected.mediaId) &&
    (!expected.roomId || post.room_id === expected.roomId))
}

async function publishMoment({ userId, file, caption, visibility, threshold, publishAttemptId, onProgress, onStage, signal }) {
  let prepared = null
  let finalized = null
  let preservePreparedForRecovery = false
  let roomId = null
  const expectedPost = { userId, caption, visibility, threshold }

  try {
    const savedAttempt = readPublishAttempt(userId, file)

    // A matching UUID and text settings are not enough: also confirm the exact
    // finalized media object before accepting an earlier publication as success.
    const { data: alreadyPublished, error: existingError } = await supabase.from('posts')
      .select('id, owner_id, room_id, media_id, caption, visibility, boost_threshold, status')
      .eq('id', publishAttemptId).maybeSingle()
    if (existingError) throw existingError
    if (alreadyPublished) {
      roomId = await getPersonalRoom(userId)
      if (!matchesPublishAttempt(alreadyPublished, { ...expectedPost, roomId })) {
        throw new Error('This publishing attempt ID is already attached to a different post. The existing post was left unchanged; start a new attempt for this photo.')
      }
      if (savedAttempt?.prepared?.bucket && savedAttempt?.prepared?.object_key) {
        const { data: savedMedia, error: savedMediaError } = await supabase.from('media_objects')
          .select('id, owner_id, bucket_name, object_key, mime_type, size_bytes, status')
          .eq('owner_id', userId).eq('bucket_name', savedAttempt.prepared.bucket)
          .eq('object_key', savedAttempt.prepared.object_key).eq('status', 'ready').maybeSingle()
        if (savedMediaError) throw savedMediaError
        const validSavedMedia = savedMedia &&
          savedMedia.owner_id === userId &&
          savedMedia.bucket_name === savedAttempt.prepared.bucket &&
          savedMedia.object_key === savedAttempt.prepared.object_key &&
          savedMedia.status === 'ready' &&
          savedMedia.mime_type === file.type &&
          Number(savedMedia.size_bytes) === file.size
        if (!validSavedMedia || alreadyPublished.media_id !== savedMedia.id) {
          throw new Error('A post exists for this attempt, but its media does not match the saved upload. The existing post was left unchanged; this attempt was not marked successful.')
        }
        return { postId: alreadyPublished.id }
      }
      // Without a persisted prepared-object reference, continue through upload and
      // finalization so the later lookup can compare the exact media ID.
    }

    if (savedAttempt?.prepared?.bucket && savedAttempt?.prepared?.object_key) {
      prepared = savedAttempt.prepared
      onStage('Recovering uploaded photo…')
    } else {
      prepared = await uploadFileResumable({ userId, file, onProgress, onStage, signal })
    }
    if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError')

    // A finalize response can be lost after its database insert. Reuse the media row for this exact object.
    const findReadyMedia = () => supabase.from('media_objects')
      .select('id, owner_id, bucket_name, object_key, mime_type, size_bytes, status, created_at')
      .eq('owner_id', userId).eq('bucket_name', prepared.bucket)
      .eq('object_key', prepared.object_key).eq('status', 'ready').maybeSingle()

    onStage('Checking photo registration…')
    const firstLookup = await findReadyMedia()
    if (firstLookup.error) {
      preservePreparedForRecovery = true
      throw new Error('Could not confirm photo registration. Your uploaded photo is preserved; retry this same publishing attempt.')
    }
    if (firstLookup.data) {
      finalized = { media: firstLookup.data }
    } else {
      onStage('Finalizing photo…')
      try {
        finalized = await edge('media-finalize', { object_key: prepared.object_key, mime_type: file.type }, signal)
      } catch (finalizeError) {
        // The function may have committed before the connection failed.
        preservePreparedForRecovery = true
        const recovery = await findReadyMedia()
        if (recovery.error) throw new Error('Photo finalization could not be confirmed. Your uploaded photo is preserved; retry this same publishing attempt.')
        if (!recovery.data) throw new Error((finalizeError.message || 'Could not finalize photo.') + ' The uploaded photo is preserved so this same attempt can be retried safely.')
        finalized = { media: recovery.data }
        preservePreparedForRecovery = false
      }
    }
    // Treat the finalization response as untrusted until it matches the exact
    // uploaded object and current user's expected file metadata.
    const finalizedMedia = finalized?.media
    const validFinalizedMedia = finalizedMedia &&
      typeof finalizedMedia.id === 'string' &&
      finalizedMedia.owner_id === userId &&
      finalizedMedia.bucket_name === prepared.bucket &&
      finalizedMedia.object_key === prepared.object_key &&
      finalizedMedia.status === 'ready' &&
      finalizedMedia.mime_type === file.type &&
      Number(finalizedMedia.size_bytes) === file.size
    if (!validFinalizedMedia) {
      preservePreparedForRecovery = true
      throw new Error('Photo registration returned details that do not match this upload. Your uploaded photo is preserved; retry this same publishing attempt.')
    }

    if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError')
    onStage('Publishing your moment…')
    roomId = roomId || await getPersonalRoom(userId)

    // The client-generated UUID is the post's primary key. Reusing it makes retries
    // idempotent even when the previous insert succeeded but its response was lost.
    const { data: existingPost, error: lookupError } = await supabase.from('posts')
      .select('id, owner_id, room_id, media_id, caption, visibility, boost_threshold, status')
      .eq('id', publishAttemptId).maybeSingle()
    if (lookupError) throw lookupError
    if (existingPost) {
      if (!matchesPublishAttempt(existingPost, { ...expectedPost, mediaId: finalized.media.id, roomId })) {
        preservePreparedForRecovery = true
        throw new Error('A post with this publishing attempt ID exists, but its saved details do not match this photo. Your uploaded media was preserved for recovery.')
      }
      return { postId: existingPost.id }
    }

    const { error: insertError } = await supabase.from('posts').insert({
      id: publishAttemptId,
      room_id: roomId,
      owner_id: userId,
      media_id: finalized.media.id,
      caption: caption.trim(),
      visibility,
      boost_threshold: visibility === 'locked' ? Math.max(1, Number(threshold) || 10) : 0,
      status: 'published',
      published_at: new Date().toISOString(),
    })
    if (insertError) {
      // A network error can hide a successful commit. Confirm by the same primary key
      // before reporting failure or allowing the user to retry.
      // The insert outcome is now ambiguous. Never clean up the media unless a
      // subsequent read definitively proves that this attempt did not reference it.
      preservePreparedForRecovery = true
      const { data: confirmedPost, error: confirmError } = await supabase.from('posts')
        .select('id, owner_id, room_id, media_id, caption, visibility, boost_threshold, status')
        .eq('id', publishAttemptId).maybeSingle()
      if (confirmError) {
        throw new Error('The post insert may have completed, but its result could not be checked. Your uploaded photo was preserved; retry this same publishing attempt to recover safely.')
      }
      if (!matchesPublishAttempt(confirmedPost, { ...expectedPost, mediaId: finalized.media.id, roomId })) {
        preservePreparedForRecovery = true
        throw new Error('The publishing result could not be confirmed as the exact post created by this attempt. Your uploaded media was preserved; retry the same attempt to recover safely.')
      }
    }
    return { postId: publishAttemptId }
  } catch (publishError) {
    if (preservePreparedForRecovery) throw publishError
    if (prepared?.bucket && prepared?.object_key) {
      let canCleanUp = true
      if (finalized?.media?.id) {
        const { count, error: referenceError } = await supabase.from('posts')
          .select('id', { count: 'exact', head: true })
          .eq('media_id', finalized.media.id)
        canCleanUp = !referenceError && count === 0
      }

      if (canCleanUp) {
        const { error: storageError } = await supabase.storage.from(prepared.bucket).remove([prepared.object_key])
        if (!storageError) {
          updatePublishAttempt(userId, file, { prepared: null })
          if (finalized?.media?.id) {
          const { error: recordError } = await supabase.from('media_objects').delete()
            .eq('id', finalized.media.id).eq('owner_id', userId)
          if (recordError) {
            throw new Error(`${publishError.message || 'Could not publish this moment.'} The unused media file was removed, but its database record still needs cleanup.`)
          }
          }
        } else if (storageError) {
          throw new Error(`${publishError.message || 'Could not publish this moment.'} The uploaded media could not be cleaned up and may need manual review.`)
        }
      } else if (finalized?.media?.id) {
        throw new Error(`${publishError.message || 'Could not publish this moment.'} Publication may have completed, so the media was preserved for safety. Refresh your feed before retrying.`)
      }
    }
    throw publishError
  }
}

export default function PostComposerModal({ userId, onClose }) {
  const queryClient = useQueryClient()
  const [file, setFile] = useState(null)
  const [caption, setCaption] = useState('')
  const [visibility, setVisibility] = useState('public')
  const [threshold, setThreshold] = useState(10)
  const [fileError, setFileError] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStage, setUploadStage] = useState('')
  const [uploadCancelled, setUploadCancelled] = useState(false)
  const [hasResumableUpload, setHasResumableUpload] = useState(false)
  const [publishAttemptStarted, setPublishAttemptStarted] = useState(false)
  const uploadAbortRef = useRef(null)
  const publishAttemptIdRef = useRef(null)
  const dialogRef = useRef(null)

  useEffect(() => {
    if (!file) { setPreviewUrl(''); return undefined }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const mutation = useMutation({
    mutationFn: async () => {
      const controller = new AbortController()
      setUploadCancelled(false)
      uploadAbortRef.current = controller
      try {
        if (!publishAttemptIdRef.current) {
          publishAttemptIdRef.current = crypto.randomUUID()
          writePublishAttempt(userId, file, {
            id: publishAttemptIdRef.current,
            caption,
            visibility,
            threshold: Number(threshold) || 10,
            createdAt: Date.now(),
          })
          setPublishAttemptStarted(true)
        }
        return await publishMoment({
          userId, file, caption, visibility, threshold,
          publishAttemptId: publishAttemptIdRef.current,
          onProgress: setUploadProgress,
          onStage: stage => {
            setUploadStage(stage)
            if (['Reconnecting to previous upload…', 'Uploading photo…', 'Connection interrupted — reconnecting…'].includes(stage)) setHasResumableUpload(true)
          },
          signal: controller.signal,
        })
      } finally {
        if (uploadAbortRef.current === controller) uploadAbortRef.current = null
      }
    },
    onSuccess: async () => {
      if (file) clearPublishAttempt(userId, file)
      publishAttemptIdRef.current = null
      setPublishAttemptStarted(false)
      await queryClient.invalidateQueries({ queryKey: communityKeys.all(userId) })
      onClose()
    },
  })

  useDialogAccessibility({ dialogRef, onClose, busy: mutation.isPending })

  function cancelUpload() {
    if (!mutation.isPending || uploadStage === 'Publishing your moment…') return
    setUploadCancelled(true)
    setHasResumableUpload(false)
    setUploadStage('Cancelling upload…')
    uploadAbortRef.current?.abort()
  }

  function selectFile(event) {
    const selected = event.target.files?.[0] || null
    setFileError('')
    setUploadProgress(0)
    setUploadStage('')
    setUploadCancelled(false)
    setHasResumableUpload(false)
    if (selected && !['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'].includes(selected.type)) {
      setFile(null)
      setFileError('Choose a JPEG, PNG, WebP, AVIF, or GIF image.')
      return
    }
    if (selected && selected.size > 50 * 1024 * 1024) {
      setFile(null)
      setFileError('The image must be 50 MB or smaller.')
      return
    }
    setFile(selected)
    publishAttemptIdRef.current = null
    setPublishAttemptStarted(false)
    if (selected) {
      const savedAttempt = readPublishAttempt(userId, selected)
      if (savedAttempt) {
        publishAttemptIdRef.current = savedAttempt.id
        setCaption(savedAttempt.caption)
        setVisibility(savedAttempt.visibility)
        setThreshold(savedAttempt.threshold)
        setPublishAttemptStarted(true)
      } else {
        setCaption('')
        setVisibility('public')
        setThreshold(10)
      }
      setHasResumableUpload(Boolean(readResume(uploadResumeKey(userId, selected), userId, selected)))
    }
  }

  return <div className="composer-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !mutation.isPending) onClose() }}>
    <section ref={dialogRef} tabIndex={-1} className="composer-dialog" role="dialog" aria-modal="true" aria-labelledby="composer-title">
      <header className="composer-header">
        <div><span className="eyebrow">SHARE A MOMENT</span><h2 id="composer-title">Create a post</h2></div>
        <button className="button button-light" type="button" onClick={onClose} disabled={mutation.isPending}>Close</button>
      </header>
      <form className="composer-form" onSubmit={event => { event.preventDefault(); mutation.mutate() }}>
        <label className="upload-field">
          <span>{file ? file.name : 'Choose a photo'}</span>
          <small>JPEG, PNG, WebP, AVIF or GIF · up to 50 MB</small>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/gif" onChange={selectFile} disabled={mutation.isPending} />
        </label>
        {file && previewUrl && <div className="composer-media-preview"><img src={previewUrl} alt="Selected moment preview" /><div><strong>Ready to publish</strong><span>{file.name}</span></div><button type="button" onClick={() => { setFile(null); publishAttemptIdRef.current = null; setPublishAttemptStarted(false) }} disabled={mutation.isPending}>Remove</button></div>}
        {fileError && <p className="composer-error">{fileError}</p>}
        {file && hasResumableUpload && !mutation.isPending && <p className="composer-upload-resume" role="status"><strong>Unfinished upload found.</strong> Sign in to the same account that started it, then publish this same photo to resume from the last confirmed upload position. If you switch accounts, this upload stays hidden until you return to its original account. If you leave the app or lose connection, reopen the composer and select this same photo again.</p>}
        {file && publishAttemptStarted && !mutation.isPending && <p className="composer-upload-resume" role="status"><strong>Saved publishing attempt restored.</strong> Your original caption and access settings are preserved. The app will check whether this post already published before retrying, so you can safely continue with this same photo.</p>}
        {mutation.isPending && <div className="composer-upload-status" aria-live="polite">
          <div className="composer-upload-status-top"><strong>{uploadStage || "Preparing upload…"}</strong><span>{uploadStage === "Uploading photo…" ? uploadProgress + "%" : "Please wait"}</span></div>
          <div className="composer-upload-track" role="progressbar" aria-label="Photo upload progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={uploadStage === "Uploading photo…" ? uploadProgress : 0}><span style={{ width: uploadStage === "Uploading photo…" ? uploadProgress + "%" : "100%" }} className={uploadStage === "Uploading photo…" ? "" : "is-indeterminate"} /></div>
          <small>Your original photo is uploaded without quality reduction. If the connection drops, retry with the same photo to resume.</small>
          {uploadStage !== 'Publishing your moment…' && <button className="button button-light" type="button" onClick={cancelUpload} disabled={uploadCancelled}>Cancel upload</button>}
        </div>}
        {uploadCancelled && <p className="composer-error" role="status">Upload cancelled. You can publish this photo again whenever you are ready.</p>}
        <label className="composer-label">CAPTION
          <textarea value={caption} onChange={event => setCaption(event.target.value)} maxLength={1200} rows={4} placeholder="What is happening in this moment?" disabled={publishAttemptStarted} />
        </label>
        <label className="composer-label">IMAGE ACCESS
          <select value={visibility} onChange={event => setVisibility(event.target.value)} disabled={publishAttemptStarted}>
            <option value="public">Unlock immediately — visible to everyone</option>
            <option value="locked">Collective boosts — unlock together</option>
          </select>
        </label>
        {visibility === 'locked' && <label className="composer-label">BOOSTS NEEDED TO UNLOCK
          <input type="number" min="1" max="1000000" value={threshold} onChange={event => setThreshold(event.target.value)} required disabled={publishAttemptStarted} />
        </label>}
        {mutation.isError && mutation.error?.name !== 'AbortError' && <p className="composer-error">{mutation.error.message || 'Could not publish this moment.'} Your post details are held unchanged so you can safely retry this same publishing attempt.</p>}
        <button className="button button-primary composer-submit" type="submit" disabled={!file || mutation.isPending}>
          {mutation.isPending ? 'Uploading and publishing…' : mutation.isError ? 'Retry publishing' : 'Publish moment'}
        </button>
      </form>
    </section>
  </div>
}