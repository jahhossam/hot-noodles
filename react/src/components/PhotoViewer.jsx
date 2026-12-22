import { useEffect, useState } from 'react'

export default function PhotoViewer({ imageUrl, postId, caption, onClose }) {
  const [downloadState, setDownloadState] = useState('')
  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  async function downloadImage() {
    if (!imageUrl || downloadState === 'downloading') return
    setDownloadState('downloading')
    try {
      const response = await fetch(imageUrl)
      if (!response.ok) throw new Error('Download failed.')
      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = `hot-noodles-${postId || 'moment'}.${blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : blob.type.includes('gif') ? 'gif' : blob.type.includes('avif') ? 'avif' : 'jpg'}`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(objectUrl)
      setDownloadState('complete')
      window.setTimeout(() => setDownloadState(''), 2200)
    } catch {
      setDownloadState('error')
    }
  }

  return <div className="photo-viewer" role="dialog" aria-modal="true" aria-label="Photo viewer" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="photo-viewer-toolbar">
      <span>{caption || 'Shared moment'}</span>
      <div>
        <button type="button" className="photo-viewer-download" onClick={downloadImage} disabled={downloadState === 'downloading'}>
          {downloadState === 'downloading' ? 'Preparing…' : downloadState === 'complete' ? 'Downloaded' : 'Download'}
        </button>
        <button type="button" className="photo-viewer-close" onClick={onClose} aria-label="Close photo">×</button>
      </div>
    </div>
    <div className="photo-viewer-stage">
      <img src={imageUrl} alt={caption || 'Shared moment'} />
    </div>
    {downloadState === 'error' && <p className="photo-viewer-error">Could not download this image. Try opening it in a new tab.</p>}
  </div>
}
