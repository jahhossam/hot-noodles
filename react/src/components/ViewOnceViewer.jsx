import { useEffect, useRef, useState } from 'react'
import { viewOnceApi } from '../lib/viewOnceApi'
import { Avatar } from './CommunityComponents'

export default function ViewOnceViewer({ status, onClose, onRefresh }) {
  const clips = status?.clips || []
  const [index, setIndex] = useState(0)
  const [claim, setClaim] = useState(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [progress, setProgress] = useState(0)
  const [reply, setReply] = useState('')
  const [replyState, setReplyState] = useState('')
  const videoRef = useRef(null)
  const claimRef = useRef(null)
  const startedRef = useRef(false)
  const completionRef = useRef(false)
  const activeClip = clips[index] || null



  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  useEffect(() => {
    if (!activeClip) return undefined
    let disposed = false
    setClaim(null)
    setError('')
    setProgress(0)
    setCompleted(false)
    setPlaying(false)
    setStarting(false)
    setReply('')
    setReplyState('')
    startedRef.current = false
    completionRef.current = false
    claimRef.current = null

    viewOnceApi.claim(activeClip.clipId).then(result => {
      if (disposed) {
        if (result?.claimId) void viewOnceApi.release(activeClip.clipId, result.claimId).catch(() => {})
        return
      }
      const nextClaim = { clipId: activeClip.clipId, claimId: result.claimId }
      claimRef.current = nextClaim
      setClaim(nextClaim)
    }).catch(requestError => {
      if (disposed) return
      setError(requestError.message || 'This clip is unavailable.')
    })

    return () => {
      disposed = true
      const active = claimRef.current
      if (active?.clipId === activeClip.clipId && !completionRef.current) {
        claimRef.current = null
        void viewOnceApi.release(active.clipId, active.claimId).catch(() => {})
      }
      videoRef.current?.pause()
    }
  }, [activeClip?.clipId])

  useEffect(() => () => {
    const active = claimRef.current
    if (active && !completionRef.current) {
      void viewOnceApi.release(active.clipId, active.claimId).catch(() => {})
    }
  }, [])

  async function startPlayback() {
    if (!activeClip || !claim || starting) return
    setStarting(true)
    try {
      if (!startedRef.current) {
        await viewOnceApi.start(activeClip.clipId)
        startedRef.current = true
      }
      await videoRef.current?.play()
    } catch (requestError) {
      setError(requestError.message || 'Playback could not start.')
    } finally {
      setStarting(false)
    }
  }

  async function completePlayback() {
    if (!activeClip || completionRef.current) return
    try {
      await viewOnceApi.complete(activeClip.clipId)
      completionRef.current = true
      claimRef.current = null
      setClaim(null)
      setCompleted(true)
      setError('')
      setPlaying(false)
      setProgress(100)
      void onRefresh?.()
      if (index + 1 < clips.length) {
        window.setTimeout(() => setIndex(current => current + 1), 650)
      }
    } catch (requestError) {
      setError(requestError.message || 'This view could not be completed.')
    }
  }

  async function sendPrivateReply(event) {
    event.preventDefault()
    const text = reply.trim()
    if (!text || !activeClip) return
    setReplyState('Sending…')
    try {
      await viewOnceApi.sendReply(activeClip.clipId, text)
      setReply('')
      setReplyState('Sent privately')
    } catch (requestError) {
      setReplyState(requestError.message || 'Could not send reply.')
    }
  }

  function goToClip(nextIndex) {
    if (nextIndex < 0 || nextIndex >= clips.length || nextIndex === index) return
    setIndex(nextIndex)
  }

  if (!status) return null

  return <section className="hn-view-once-viewer" data-no-page-swipe role="dialog" aria-modal="true" aria-label="View Once viewer">
    <div className="hn-view-once-viewer-top">
      <div className="hn-view-once-progress" aria-label={`Clip ${index + 1} of ${clips.length}`}>
        {clips.map((clip, clipIndex) => <span key={clip.clipId} className={clipIndex < index || (clipIndex === index && completed) ? 'is-complete' : clipIndex === index ? 'is-current' : ''}>
          {clipIndex === index && <i style={{ width: progress + '%' }} />}
        </span>)}
      </div>
      <div className="hn-view-once-viewer-owner">
        <Avatar url={status.profile?.avatar_url} name={status.profile?.display_name || status.profile?.username || 'Member'} />
        <div>
          <strong>{status.profile?.display_name || status.profile?.username || 'Member'}</strong>
          <small>View Once</small>
        </div>
      </div>
      <button type="button" className="hn-view-once-close" onClick={onClose} aria-label="Close View Once">×</button>
    </div>

    {activeClip ? <>
      <div className="hn-view-once-video-stage">
        {claim && !error && <video
          ref={videoRef}
          src={viewOnceApi.mediaUrl(activeClip.clipId)}
          playsInline
          preload="metadata"
          controls={false}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={event => {
            const video = event.currentTarget
            if (Number.isFinite(video.duration) && video.duration > 0) {
              setProgress(Math.min(100, video.currentTime / video.duration * 100))
            }
          }}
          onEnded={completePlayback}
          onError={() => setError('This clip could not be loaded. Check your connection and try again.')}
          onClick={() => {
            if (videoRef.current?.paused) void startPlayback()
            else videoRef.current?.pause()
          }}
        />}
        {!playing && !completed && !error && <button type="button" className="hn-view-once-play" onClick={startPlayback} disabled={!claim || starting}>
          {starting ? 'Starting…' : claim ? 'Play' : 'Loading…'}
        </button>}
        {completed && <div className="hn-view-once-complete">Viewed</div>}
        {error && <div className="hn-view-once-error"><p>{error}</p><button type="button" onClick={() => goToClip(index + 1)}>Next clip</button></div>}
      </div>
      <div className="hn-view-once-viewer-bottom">
        <span>{index + 1} / {clips.length}</span>
        <form onSubmit={sendPrivateReply} className="hn-view-once-reply-form">
          <input
            value={reply}
            onChange={event => setReply(event.target.value)}
            maxLength={1000}
            placeholder="Reply privately…"
            aria-label="Private reply"
          />
          <button type="submit" disabled={!reply.trim()}>Send</button>
        </form>
        {replyState && <small role="status">{replyState}</small>}
        {index > 0 && <button type="button" onClick={() => goToClip(index - 1)} aria-label="Previous clip">‹</button>}
        {index + 1 < clips.length && <button type="button" onClick={() => goToClip(index + 1)} aria-label="Next clip">›</button>}
        {completed && <button type="button" onClick={onClose} aria-label="Done viewing">Done</button>}
      </div>
    </> : <div className="hn-view-once-error"><p>No clips are available.</p><button type="button" onClick={onClose}>Close</button></div>}
  </section>
}
