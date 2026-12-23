import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useDialogAccessibility } from '../hooks/useDialogAccessibility'

export default function PhotoViewer({
  imageUrl, mediaId, postId, caption, onClose,
  currentIndex = 0, totalCount = 1, onPrevious, onNext,
  navigationDisabled = false, navigationError = '', footer = null,
}) {
  const [downloadState, setDownloadState] = useState('')
  const [imageLoaded, setImageLoaded] = useState(false)
  const [imageError, setImageError] = useState(false)
  const [displayImageUrl, setDisplayImageUrl] = useState(imageUrl)
  const [refreshAttempted, setRefreshAttempted] = useState(false)
  const [refreshingImage, setRefreshingImage] = useState(false)
  const dialogRef = useRef(null)
  const closeButtonRef = useRef(null)
  const swipeStartRef = useRef(null)
  useDialogAccessibility({ dialogRef, onClose, initialFocusRef: closeButtonRef })

  useEffect(() => {
    setImageLoaded(false)
    setImageError(false)
    setDisplayImageUrl(imageUrl)
    setRefreshAttempted(false)
    setRefreshingImage(false)
  }, [imageUrl])

  async function handleImageError() {
    setImageLoaded(false)
    if (!mediaId || refreshAttempted || refreshingImage) {
      setImageError(true)
      return
    }
    setRefreshAttempted(true)
    setRefreshingImage(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Your session has expired.')
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/media-url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ media_id: mediaId }),
      })
      const payload = await response.json()
      if (!response.ok || !payload.signed_url) throw new Error(payload.error || 'Could not refresh image access.')
      setDisplayImageUrl(payload.signed_url)
      setImageError(false)
    } catch {
      setImageError(true)
    } finally {
      setRefreshingImage(false)
    }
  }

  async function downloadImage() {
    if (!imageUrl || downloadState === 'downloading') return
    try {
      if (localStorage.getItem('hn-confirm-downloads') === 'true' && !window.confirm('Download this photo to your device?')) return
    } catch {}
    setDownloadState('downloading')
    try {
      let downloadUrl = imageUrl
      if (mediaId) {
        const { data: { session } } = await supabase.auth.getSession()
        if (!session?.access_token) throw new Error('Your session has expired.')
        const signed = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/media-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ media_id: mediaId }),
        })
        const payload = await signed.json()
        if (!signed.ok || !payload.signed_url) throw new Error(payload.error || 'Could not refresh image access.')
        downloadUrl = payload.signed_url
      }
      const response = await fetch(downloadUrl)
      if (!response.ok) throw new Error('Download failed.')
      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = `hot-noodles-${postId || 'moment'}.${blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : blob.type.includes('gif') ? 'gif' : blob.type.includes('avif') ? 'avif' : 'jpg'}`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000)
      setDownloadState('complete')
      window.setTimeout(() => setDownloadState(''), 2200)
    } catch {
      setDownloadState('error')
    }
  }

  return <div
    ref={dialogRef}
    tabIndex={-1}
    className="photo-viewer"
    role="dialog"
    aria-modal="true"
    aria-label="Photo viewer"
    onKeyDown={event => {
      if (event.key === 'ArrowLeft' && currentIndex > 0) { event.preventDefault(); onPrevious?.() }
      if (event.key === 'ArrowRight' && currentIndex < totalCount - 1) { event.preventDefault(); onNext?.() }
    }}
    onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
  >
    <div className="photo-viewer-toolbar">
      <span className="photo-viewer-heading">
        <span>{caption || 'Shared moment'}</span>
        {totalCount > 1 && <small>{currentIndex + 1} / {totalCount}</small>}
      </span>
      <div>
        <button type="button" className="photo-viewer-download" onClick={downloadImage} disabled={downloadState === 'downloading'}>
          {downloadState === 'downloading' ? 'Preparing…' : downloadState === 'complete' ? 'Downloaded' : 'Download'}
        </button>
        <button ref={closeButtonRef} type="button" className="photo-viewer-close" onClick={onClose} aria-label="Close photo">×</button>
      </div>
    </div>
    <div
      className="photo-viewer-stage"
      onPointerDown={event => {
        if (event.pointerType === 'mouse' || !event.isPrimary) return
        swipeStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
      }}
      onPointerUp={event => {
        const start = swipeStartRef.current
        swipeStartRef.current = null
        if (!start || start.pointerId !== event.pointerId || navigationDisabled) return
        const dx = event.clientX - start.x
        const dy = event.clientY - start.y
        if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.25) return
        if (dx < 0 && currentIndex < totalCount - 1) onNext?.()
        if (dx > 0 && currentIndex > 0) onPrevious?.()
      }}
      onPointerCancel={() => { swipeStartRef.current = null }}
      aria-label="Photo. Swipe left for next or right for previous."
      aria-busy={!imageLoaded && !imageError}
    >
      {!imageLoaded && !imageError && <div className="photo-viewer-image-loading" role="status">{refreshingImage ? 'Refreshing image access…' : navigationDisabled ? 'Loading next photo…' : 'Loading full-resolution image…'}</div>}
      {imageError
        ? <p className="photo-viewer-image-error" role="alert">This image could not be displayed. You can still try downloading it.</p>
        : <>
            {totalCount > 1 && <button type="button" className="photo-viewer-nav photo-viewer-prev" onClick={onPrevious} disabled={currentIndex <= 0 || navigationDisabled} aria-label="Previous photo">‹</button>}
            <img
              src={displayImageUrl}
              alt={caption || 'Shared moment'}
              loading="eager"
              decoding="async"
              fetchPriority="high"
              draggable="false"
              className={imageLoaded ? 'is-loaded' : ''}
              onLoad={() => setImageLoaded(true)}
              onError={handleImageError}
            />
            {totalCount > 1 && <button type="button" className="photo-viewer-nav photo-viewer-next" onClick={onNext} disabled={currentIndex >= totalCount - 1 || navigationDisabled} aria-label="Next photo">›</button>}
          </>}
    </div>
    {navigationDisabled && <p className="photo-viewer-navigation-status" role="status">Loading next photo…</p>}
    {navigationError && <p className="photo-viewer-error" role="status">{navigationError}</p>}
    {downloadState === 'error' && <p className="photo-viewer-error" role="alert">Could not download this image. Please try again.</p>}
    {footer}
  </div>
}
