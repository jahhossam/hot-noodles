import { useEffect, useState } from 'react'
import { useCreatorLibraryCatalogue, useCreatorLibraryMembership, useCreatorLibraryUpload, useCreatorLibraryUploadStatus } from '../hooks/useCreatorLibrary'
import { creatorLibraryApi, isCreatorLibraryEnabled } from '../lib/creatorLibraryApi'

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 1) return 'Video'
  const minutes = Math.floor(seconds / 60)
  const remaining = Math.floor(seconds % 60)
  return minutes ? minutes + ':' + String(remaining).padStart(2, '0') : remaining + ' sec'
}

export default function CreatorLibraryPage({ creatorId, viewerId }) {
  const isOwner = creatorId === viewerId
  const [progress, setProgress] = useState(0)
  const [uploadId, setUploadId] = useState(null)
  const [message, setMessage] = useState('')
  const [selectedFile, setSelectedFile] = useState(null)
  const [activeAsset, setActiveAsset] = useState(null)
  const [playbackUrl, setPlaybackUrl] = useState('')
  const [playbackLoading, setPlaybackLoading] = useState(false)
  const [playbackError, setPlaybackError] = useState('')
  const membership = useCreatorLibraryMembership(creatorId, { enabled: !isOwner })
  const catalogue = useCreatorLibraryCatalogue(creatorId, {
    enabled: isOwner || membership.data?.active === true,
  })
  const upload = useCreatorLibraryUpload(creatorId)
  const uploadStatus = useCreatorLibraryUploadStatus(uploadId)

  useEffect(() => {
    const state = uploadStatus.data?.upload?.state
    if (state === 'processed') {
      setMessage('Your video has finished processing and is in your library.')
      catalogue.refetch()
    } else if (state === 'failed') {
      setMessage('Processing failed. Your upload is retained for diagnosis; try again after reviewing the file.')
    }
  }, [uploadStatus.data?.upload?.state])

  useEffect(() => {
    if (!activeAsset) return undefined
    const controller = new AbortController()
    let objectUrl = ''
    let current = true
    setPlaybackLoading(true)
    setPlaybackError('')
    setPlaybackUrl('')
    creatorLibraryApi.playbackResponse(creatorId, activeAsset.id, { signal: controller.signal })
      .then(response => response.blob())
      .then(blob => {
        if (!current) return
        if (!blob.size || (blob.type && !blob.type.startsWith('video/'))) {
          throw new Error('The protected playback response was not a valid video.')
        }
        objectUrl = URL.createObjectURL(blob)
        setPlaybackUrl(objectUrl)
      })
      .catch(error => {
        if (current && error.name !== 'AbortError') setPlaybackError(error.message || 'The private video could not be loaded.')
      })
      .finally(() => {
        if (current) setPlaybackLoading(false)
      })
    return () => {
      current = false
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [creatorId, activeAsset?.id])

  async function submitUpload(event) {
    event.preventDefault()
    const form = event.currentTarget
    if (!selectedFile || upload.isPending) return
    setMessage('')
    setProgress(0)
    setUploadId(null)
    try {
      const result = await upload.mutateAsync({
        file: selectedFile,
        onProgress: (sent, total) => setProgress(total ? Math.round(sent / total * 100) : 0),
      })
      setUploadId(result.uploadId)
      setMessage('Upload received. Processing has started.')
      setSelectedFile(null)
      form.reset()
    } catch (error) {
      setMessage(error.message || 'The video could not be uploaded.')
    }
  }

  if (!isCreatorLibraryEnabled) {
    return <section className="creator-library-page"><p className="creator-library-kicker">HOT-NOODLES / CREATOR</p><h1>Creator Library</h1><p>Creator Library is not connected on this deployment yet.</p></section>
  }

  if (!isOwner && membership.isLoading) {
    return <section className="creator-library-page"><p>Checking library access…</p></section>
  }
  if (!isOwner && (membership.isError || !membership.data?.active)) {
    return <section className="creator-library-page"><p className="creator-library-kicker">HOT-NOODLES / CREATOR</p><h1>Creator Library</h1><p>An active membership is required to view this library.</p></section>
  }

  const assets = catalogue.data?.assets || []
  const currentState = uploadStatus.data?.upload?.state

  return <section className="creator-library-page">
    <div className="creator-library-heading">
      <div><p className="creator-library-kicker">HOT-NOODLES / CREATOR</p><h1>Creator Library</h1><p>Private videos shared by this creator.</p></div>
      {isOwner && <span className="creator-library-owner-tag">Your library</span>}
    </div>

    {isOwner && <form className="creator-library-upload" onSubmit={submitUpload}>
      <label htmlFor="creator-library-video">Add a video</label>
      <input
        id="creator-library-video"
        type="file"
        accept="video/mp4,video/quicktime,video/webm"
        onChange={event => setSelectedFile(event.target.files?.[0] || null)}
        disabled={upload.isPending}
      />
      <p>MP4, MOV or WebM. Maximum upload size: 300 MB.</p>
      <button type="submit" disabled={!selectedFile || upload.isPending}>
        {upload.isPending ? 'Uploading…' : 'Upload video'}
      </button>
      {upload.isPending && <div className="creator-library-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}><span style={{ width: progress + '%' }} /></div>}
      {message && <p className="creator-library-message" role="status">{message}</p>}
      {uploadStatus.isLoading && uploadId && <p>Checking processing status…</p>}
      {currentState && <p className="creator-library-state">Upload status: {currentState}</p>}
    </form>}

    {catalogue.isLoading ? <p>Loading videos…</p>
      : catalogue.isError ? <p role="alert">{catalogue.error.message || 'Could not load this library.'}</p>
        : assets.length === 0 ? <div className="creator-library-empty"><strong>No videos yet</strong><span>{isOwner ? 'Your uploaded videos will appear here after processing.' : 'This creator has not published any videos yet.'}</span></div>
          : <div className="creator-library-grid">{assets.map(asset => <article className="creator-library-item" key={asset.id}>
              <button type="button" className="creator-library-play" onClick={() => setActiveAsset(asset)} aria-label={'Play ' + (asset.title || 'video')}>
                <span aria-hidden="true">▶</span>
              </button>
              <div className="creator-library-item-copy"><strong>{asset.title || 'Untitled video'}</strong><span>{formatDuration(asset.durationSeconds)}</span><small>{asset.lifecycle === 'published' ? 'Published' : 'Draft'}{asset.moderationStatus ? ' · ' + asset.moderationStatus : ''}</small></div>
            </article>)}</div>}

    {activeAsset && <div className="creator-library-player-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setActiveAsset(null) }}>
      <section className="creator-library-player" role="dialog" aria-modal="true" aria-label={activeAsset.title || 'Video player'}>
        <div className="creator-library-player-heading"><strong>{activeAsset.title || 'Untitled video'}</strong><button type="button" onClick={() => setActiveAsset(null)} aria-label="Close video">×</button></div>
        {playbackLoading && <p role="status">Loading protected video…</p>}
        {playbackError && <p className="creator-library-playback-error" role="alert">{playbackError}</p>}
        {playbackUrl && <video key={playbackUrl} src={playbackUrl} controls playsInline preload="metadata" />}
        <p className="creator-library-player-note">Playback is authorized by the private library gateway. Closing this player clears the temporary video URL.</p>
      </section>
    </div>}
  </section>
}
