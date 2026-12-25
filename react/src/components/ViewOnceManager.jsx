import { useEffect, useRef, useState } from 'react'
import { viewOnceApi } from '../lib/viewOnceApi'

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const MAX_CLIP_DURATION_MS = 10_000

function digestHex(bytes) {
  return crypto.subtle.digest('SHA-256', bytes).then(digest =>
    Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''),
  )
}

function formatDuration(milliseconds) {
  return (milliseconds / 1000).toFixed(1) + 's'
}

export default function ViewOnceManager({ status, onClose, onRefresh }) {
  const [file, setFile] = useState(null)
  const [videoUrl, setVideoUrl] = useState('')
  const [durationMs, setDurationMs] = useState(0)
  const [coverTime, setCoverTime] = useState(0)
  const [coverBlob, setCoverBlob] = useState(null)
  const [busy, setBusy] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [pendingUpload, setPendingUpload] = useState(null)
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [rightsConfirmed, setRightsConfirmed] = useState(false)
  const [rightsAttested, setRightsAttested] = useState(false)
  const [reviewStatus, setReviewStatus] = useState(null)
  const videoRef = useRef(null)
  const fileInputRef = useRef(null)
  const uploadAbortRef = useRef(null)
  const activeUploadSessionRef = useRef(null)
  const clips = status?.clips || []

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onClose?.();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, busy]);

  useEffect(() => {
    if (!videoUrl) return undefined
    return () => URL.revokeObjectURL(videoUrl)
  }, [videoUrl])

  function selectFile(event) {
    if (pendingUpload?.sessionId) void viewOnceApi.cancelUpload(pendingUpload.sessionId).catch(() => {})
    setPendingUpload(null)
    const next = event.target.files?.[0] || null
    event.target.value = ''
    setError('')
    setSuccess('')
    setRightsConfirmed(false)
    setRightsAttested(false)
    setReviewStatus(null)
    setFile(null)
    setVideoUrl('')
    setCoverBlob(null)
    setDurationMs(0)
    setUploadProgress(0)
    if (!next) return
    if (next.type !== 'video/mp4' && !next.name.toLowerCase().endsWith('.mp4')) {
      setError('Choose an MP4 video file.')
      return
    }
    if (next.size < 1 || next.size > MAX_UPLOAD_BYTES) {
      setError('This build currently accepts files up to 50 MiB.')
      return
    }
    setFile(next)
    setVideoUrl(URL.createObjectURL(next))
  }

  function handleLoadedMetadata(event) {
    const duration = event.currentTarget.duration
    if (!Number.isFinite(duration) || duration <= 0) {
      setError('The video duration could not be read.')
      return
    }
    const milliseconds = Math.round(duration * 1000)
    if (milliseconds > MAX_CLIP_DURATION_MS) {
      setError('View Once clips must be 10 seconds or shorter.')
      setDurationMs(milliseconds)
      return
    }
    setDurationMs(milliseconds)
    setCoverTime(0)
  }

  function seekCoverFrame(value) {
    const time = Number(value)
    setCoverTime(time)
    if (videoRef.current && Number.isFinite(time)) videoRef.current.currentTime = time
  }

  async function captureCoverFrame() {
    const video = videoRef.current
    if (!video || !video.videoWidth || !video.videoHeight) {
      setError('Wait for the video preview to load before choosing a cover frame.')
      return
    }
    setError('')
    try {
      if (Math.abs(video.currentTime - coverTime) > 0.05) {
        await new Promise(resolve => {
          video.addEventListener('seeked', resolve, { once: true })
          video.currentTime = coverTime
        })
      }
      const scale = Math.min(1, 640 / video.videoWidth)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Cover frame capture is unavailable in this browser.')
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88))
      if (!blob) throw new Error('The cover frame could not be encoded.')
      if (blob.size > 512 * 1024) throw new Error('The selected cover frame is too large. Choose another frame.')
      setCoverBlob(blob)
      setSuccess('Cover frame selected.')
    } catch (captureError) {
      setError(captureError.message || 'Could not capture the selected frame.')
    }
  }

  async function publishClip() {
    if (!file || !durationMs || durationMs > MAX_CLIP_DURATION_MS || busy) return
    if (!rightsConfirmed && !rightsAttested) {
      setError('Confirm that you have the rights and required permissions to share this video before uploading.')
      return
    }
    setBusy(true)
    setError('')
    setSuccess('')
    const controller = new AbortController()
    uploadAbortRef.current = controller
    try {
      setStep('Preparing secure upload')
      const bytes = await file.arrayBuffer()
      const expectedSha256 = await digestHex(bytes)
      let session = pendingUpload
      if (!session) {
        session = await viewOnceApi.createUpload({
          product: 'view_once',
          expectedSize: file.size,
          expectedSha256,
          durationMs,
          contentType: 'video/mp4',
        })
        setPendingUpload(session)
      }
      activeUploadSessionRef.current = session.sessionId
      if (!rightsAttested) {
        setStep('Recording rights attestation')
        const attestation = await viewOnceApi.attestRights(session.sessionId)
        if (!attestation?.rightsAttested) throw new Error('The rights attestation could not be recorded.')
        setRightsAttested(true)
      }

      if (!session.uploaded) {
        setStep('Uploading private video')
        if (session.uploadMethod === 'TUS') {
          await viewOnceApi.uploadTus(session, file, uploaded => {
            setUploadProgress(Math.min(100, Math.round((uploaded / file.size) * 100)))
          }, controller.signal)
        } else {
          await viewOnceApi.uploadBytes(session.uploadPath, file, 'video/mp4', controller.signal)
          setUploadProgress(100)
        }
        setStep('Verifying upload and checksum')
        await viewOnceApi.completeUpload(session.sessionId)
        viewOnceApi.clearTusResume(session.sessionId)
        session = { ...session, uploaded: true }
        setPendingUpload(session)
      }
      if (coverBlob && session.coverPath && !session.coverUploaded) {
        setStep('Uploading selected cover frame')
        await viewOnceApi.uploadCover(session.coverPath, coverBlob)
        session = { ...session, coverUploaded: true }
        setPendingUpload(session)
      }

      setStep('Finalizing private media')
      const finalized = await viewOnceApi.finalize(session.sessionId)
      if (!finalized?.assetId) throw new Error('The upload was finalized without an asset ID.')

      if (finalized.state !== 'finalized') {
        throw new Error('The upload did not reach the finalized processing state (state: ' + (finalized.state || 'unknown') + ').')
      }
      setPendingUpload(null)
      setReviewStatus({ assetId: finalized.assetId, lifecycleState: 'finalized', moderationStatus: 'pending_review' })
      setSuccess(finalized.processingQueued
        ? 'Your clip is safely uploaded and queued for processing. It will appear only after processing and approval are complete.'
        : 'Your clip is safely uploaded. It will appear only after processing and approval are complete.')
      // Keep the manager open so the queued-for-processing confirmation remains
      // visible until the owner closes it. Auto-closing hid the success state
      // from slower mobile/network uploads and made the result easy to miss.
      void onRefresh?.()
    } catch (uploadError) {
      if (controller.signal.aborted) {
        setError('')
        setSuccess('Upload cancelled. No clip was published.')
      } else {
        setError(uploadError.message || 'The clip could not be published.')
      }
    } finally {
      uploadAbortRef.current = null
      activeUploadSessionRef.current = null
      setBusy(false)
      setStep('')
    }
  }

  async function cancelCurrentUpload() {
    const sessionId = activeUploadSessionRef.current
    if (!sessionId) return
    uploadAbortRef.current?.abort()
    try {
      await viewOnceApi.cancelUpload(sessionId)
      setPendingUpload(null)
      setUploadProgress(0)
      setError('')
      setSuccess('Upload cancelled. No clip was published.')
    } catch (cancelError) {
      setError(cancelError.message || 'The upload could not be cancelled.')
    }
  }

  async function removeClip(clipId) {
    if (busy || !window.confirm('Remove this View Once clip?')) return
    setBusy(true)
    setError('')
    try {
      await viewOnceApi.remove(clipId)
      void onRefresh?.()
    } catch (removeError) {
      setError(removeError.message || 'The clip could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="hn-view-once-manager-backdrop" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose?.()
  }}>
    <div className="hn-view-once-manager" role="dialog" aria-modal="true" aria-labelledby="hn-view-once-manager-title" data-no-page-swipe>
      <header className="hn-view-once-manager-header">
        <div>
          <span className="hn-view-once-manager-kicker">PRIVATE STATUS</span>
          <h2 id="hn-view-once-manager-title">Your View Once</h2>
          <p>Up to six clips. Each disappears 12 hours after publication.</p>
        </div>
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close status manager">×</button>
      </header>

      <div className="hn-view-once-manager-content">
        <div className="hn-view-once-manager-clips">
          <div className="hn-view-once-manager-section-title">
            <strong>Published clips</strong>
            <span>{clips.length} / 6</span>
          </div>
          {clips.length ? clips.map(clip => <div className="hn-view-once-manager-clip" key={clip.clipId}>
            <div>
              <strong>{formatDuration(clip.durationMs || 0)}</strong>
              <small>Expires {new Date(clip.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>
            </div>
            <button type="button" className="is-danger" disabled={busy} onClick={() => removeClip(clip.clipId)}>Remove</button>
          </div>) : <p className="hn-view-once-manager-empty">No active clips yet. Add your first one below.</p>}
        </div>

        <div className="hn-view-once-manager-upload">
          <div className="hn-view-once-manager-section-title"><strong>Add a clip</strong><span>MP4 · up to 10 seconds</span></div>
          {file && videoUrl ? <div className="hn-view-once-preview-wrap">
            <video ref={videoRef} src={videoUrl} preload="metadata" playsInline onLoadedMetadata={handleLoadedMetadata} />
            <div className="hn-view-once-preview-controls">
              <label htmlFor="hn-view-once-cover-time">Choose cover frame</label>
              <input
                id="hn-view-once-cover-time"
                type="range"
                min="0"
                max={Math.max(0, (durationMs - 100) / 1000)}
                step="0.1"
                value={Math.min(coverTime, Math.max(0, (durationMs - 100) / 1000))}
                onChange={event => seekCoverFrame(event.target.value)}
                disabled={!durationMs}
              />
              <button type="button" className="button button-light" onClick={captureCoverFrame} disabled={!durationMs || durationMs > MAX_CLIP_DURATION_MS}>
                {coverBlob ? 'Replace cover frame' : 'Use this frame as cover'}
              </button>
            </div>
            <div className="hn-view-once-file-meta">
              <span>{file.name}</span>
              <span>{durationMs ? formatDuration(durationMs) : 'Reading duration…'}</span>
            </div>
          </div> : <button type="button" className="hn-view-once-file-picker" onClick={() => fileInputRef.current?.click()}>
            <span aria-hidden="true">＋</span>
            <strong>Choose an MP4 clip</strong>
            <small>Maximum 50 MiB in this build (current safety ceiling)</small>
          </button>}
          <label className="hn-view-once-rights-attestation">
            <input
              type="checkbox"
              checked={rightsConfirmed || rightsAttested}
              onChange={event => setRightsConfirmed(event.target.checked)}
              disabled={busy || rightsAttested}
            />
            <span>I own this video or have permission to share it, and I have obtained any consent required from people shown in it.</span>
          </label>
          <input ref={fileInputRef} className="hn-view-once-file-input" type="file" accept="video/mp4,.mp4" onChange={selectFile} />

          {busy && step.toLowerCase().includes('uploading private video') && <div className="hn-view-once-upload-progress" role="status" aria-live="polite">
            <progress max="100" value={uploadProgress} />
            <small>{uploadProgress}% uploaded</small>
            <button type="button" className="button button-light" onClick={cancelCurrentUpload}>Cancel upload</button>
          </div>}
          {file && <div className="hn-view-once-manager-actions">
            <button type="button" className="button button-light" disabled={busy} onClick={() => {
              if (pendingUpload?.sessionId) void viewOnceApi.cancelUpload(pendingUpload.sessionId).catch(() => {})
              setPendingUpload(null); setFile(null); setVideoUrl(''); setCoverBlob(null); setDurationMs(0); setError(''); setSuccess('')
            }}>Choose another</button>
            <button type="button" className="button button-primary" disabled={busy || !rightsConfirmed && !rightsAttested || !durationMs || durationMs > MAX_CLIP_DURATION_MS || clips.length >= 6} onClick={publishClip}>
              {busy ? (step || 'Working…') : 'Publish clip'}
            </button>
          </div>}
          {clips.length >= 6 && <small className="hn-view-once-manager-limit">Your status already has six active clips.</small>}
        </div>
      </div>

      {reviewStatus && <p className="hn-view-once-manager-review" role="status">
        Upload {reviewStatus.assetId.slice(0, 8)} is awaiting technical processing and independent review. It is not visible to other members yet.
      </p>}
      {error && <p className="hn-view-once-manager-error" role="alert">{error}</p>}
      {success && <p className="hn-view-once-manager-success" role="status">{success}</p>}
    </div>
  </section>
}
