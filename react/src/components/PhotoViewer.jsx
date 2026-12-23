import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useDialogAccessibility } from '../hooks/useDialogAccessibility'

export default function PhotoViewer({ imageUrl, mediaId, postId, caption, onClose }) {
  const [downloadState, setDownloadState] = useState('')
  const [imageLoaded, setImageLoaded] = useState(false)
  const [imageError, setImageError] = useState(false)
  const [displayImageUrl, setDisplayImageUrl] = useState(imageUrl)
  const [refreshAttempted, setRefreshAttempted] = useState(false)
  const [refreshingImage, setRefreshingImage] = useState(false)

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
  const dialogRef = useRef(null)
  const closeButtonRef = useRef(null)
  useDialogAccessibility({ dialogRef, onClose, initialFocusRef: closeButtonRef })

  async function downloadImage() {
    if (!imageUrl || downloadState === 'downloading') return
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
        if (!signed.ok) throw new Error(payload.error || 'Could not refresh image access.')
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

  return <div ref={dialogRef} tabIndex={-1} className="photo-viewer" role="dialog" aria-modal="true" aria-label="Photo viewer" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="photo-viewer-toolbar">
      <span>{caption || 'Shared moment'}</span>
      <div>
        <button type="button" className="photo-viewer-download" onClick={downloadImage} disabled={downloadState === 'downloading'}>
          {downloadState === 'downloading' ? 'Preparing…' : downloadState === 'complete' ? 'Downloaded' : 'Download'}
        </button>
        <button ref={closeButtonRef} type="button" className="photo-viewer-close" onClick={onClose} aria-label="Close photo">×</button>
      </div>
    </div>
    <div className="photo-viewer-stage" aria-busy={!imageLoaded && !imageError}>
      {!imageLoaded && !imageError && <div className="photo-viewer-image-loading" role="status">{refreshingImage ? 'Refreshing image access…' : 'Loading full-resolution image…'}</div>}
      {imageError
        ? <p className="photo-viewer-image-error" role="alert">This image could not be displayed. You can still try downloading it.</p>
        : <img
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
      }
    </div>
    {downloadState === 'error' && <p className="photo-viewer-error" role="alert">Could not download this image. Please try again.</p>}
  </div>
}
