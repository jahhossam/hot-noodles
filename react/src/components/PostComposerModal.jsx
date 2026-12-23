import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { communityKeys } from '../hooks/useCommunityData'
import { useDialogAccessibility } from '../hooks/useDialogAccessibility'

async function edge(name, body) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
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

async function uploadFileWithProgress(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', url)
    request.setRequestHeader('Content-Type', file.type)
    request.upload.addEventListener('progress', event => {
      if (event.lengthComputable) onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)))
    })
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) resolve()
      else reject(new Error(request.responseText || ('Photo upload failed (HTTP ' + request.status + ').')))
    })
    request.addEventListener('error', () => reject(new Error('Network error while uploading the photo. Check your connection and try again.')))
    request.addEventListener('abort', () => reject(new Error('Photo upload was interrupted.')))
    request.send(file)
  })
}
async function publishMoment({ userId, file, caption, visibility, threshold, onProgress, onStage }) {
  let prepared = null
  let finalized = null

  try {
    onStage('Preparing secure upload…')
    prepared = await edge('media-upload-url', { mime_type: file.type, size_bytes: file.size })
    onStage('Uploading photo…')
    await uploadFileWithProgress(prepared.signed_url, file, onProgress)
    onProgress(100)

    onStage('Finalizing photo…')
    finalized = await edge('media-finalize', { object_key: prepared.object_key, mime_type: file.type })
    onStage('Publishing your moment…')
    const roomId = await getPersonalRoom(userId)
    const { error } = await supabase.from('posts').insert({
      room_id: roomId,
      owner_id: userId,
      media_id: finalized.media.id,
      caption: caption.trim(),
      visibility,
      boost_threshold: visibility === 'locked' ? Math.max(1, Number(threshold) || 10) : 0,
      status: 'published',
      published_at: new Date().toISOString(),
    })
    if (error) throw error
  } catch (publishError) {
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
        if (!storageError && finalized?.media?.id) {
          const { error: recordError } = await supabase.from('media_objects').delete()
            .eq('id', finalized.media.id).eq('owner_id', userId)
          if (recordError) {
            throw new Error(`${publishError.message || 'Could not publish this moment.'} The unused media file was removed, but its database record still needs cleanup.`)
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
  const dialogRef = useRef(null)

  useEffect(() => {
    if (!file) { setPreviewUrl(''); return undefined }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const mutation = useMutation({
    mutationFn: () => publishMoment({
      userId, file, caption, visibility, threshold,
      onProgress: setUploadProgress,
      onStage: setUploadStage,
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: communityKeys.all(userId) })
      onClose()
    },
  })

  useDialogAccessibility({ dialogRef, onClose, busy: mutation.isPending })

  function selectFile(event) {
    const selected = event.target.files?.[0] || null
    setFileError('')
    setUploadProgress(0)
    setUploadStage('')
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
        {file && previewUrl && <div className="composer-media-preview"><img src={previewUrl} alt="Selected moment preview" /><div><strong>Ready to publish</strong><span>{file.name}</span></div><button type="button" onClick={() => setFile(null)} disabled={mutation.isPending}>Remove</button></div>}
        {fileError && <p className="composer-error">{fileError}</p>}
        {mutation.isPending && <div className="composer-upload-status" aria-live="polite">
          <div className="composer-upload-status-top"><strong>{uploadStage || "Preparing upload…"}</strong><span>{uploadStage === "Uploading photo…" ? uploadProgress + "%" : "Please wait"}</span></div>
          <div className="composer-upload-track" role="progressbar" aria-label="Photo upload progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={uploadStage === "Uploading photo…" ? uploadProgress : 0}><span style={{ width: uploadStage === "Uploading photo…" ? uploadProgress + "%" : "100%" }} className={uploadStage === "Uploading photo…" ? "" : "is-indeterminate"} /></div>
          <small>Your original photo is uploaded without quality reduction. Keep this screen open.</small>
        </div>}
        <label className="composer-label">CAPTION
          <textarea value={caption} onChange={event => setCaption(event.target.value)} maxLength={1200} rows={4} placeholder="What is happening in this moment?" />
        </label>
        <label className="composer-label">IMAGE ACCESS
          <select value={visibility} onChange={event => setVisibility(event.target.value)}>
            <option value="public">Unlock immediately — visible to everyone</option>
            <option value="locked">Collective boosts — unlock together</option>
          </select>
        </label>
        {visibility === 'locked' && <label className="composer-label">BOOSTS NEEDED TO UNLOCK
          <input type="number" min="1" max="1000000" value={threshold} onChange={event => setThreshold(event.target.value)} required />
        </label>}
        {mutation.isError && <p className="composer-error">{mutation.error.message || 'Could not publish this moment.'}</p>}
        <button className="button button-primary composer-submit" type="submit" disabled={!file || mutation.isPending}>
          {mutation.isPending ? 'Uploading and publishing…' : 'Publish moment'}
        </button>
      </form>
    </section>
  </div>
}
