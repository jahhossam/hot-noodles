import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { viewOnceRequest } from '../lib/viewOnceApi.js'
import { Avatar } from './CommunityComponents.jsx'
import './ViewOnceRail.css'

function displayProfile(profile, fallback = 'Member') {
  return profile?.display_name || profile?.username || fallback
}

function formatExpiry(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Expiry unavailable'
  return 'Expires ' + date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function ViewOnceOwnerManager({ status, profile, onClose, onChanged }) {
  const [removingId, setRemovingId] = useState('')
  const [error, setError] = useState('')
  const [remainingClips, setRemainingClips] = useState(status.clips || [])
  const [expandedReplies, setExpandedReplies] = useState('')
  const [repliesByClip, setRepliesByClip] = useState({})
  const [loadingReplies, setLoadingReplies] = useState('')
  const clips = remainingClips

  useEffect(() => setRemainingClips(status.clips || []), [status.statusId, status.clips])

  async function toggleReplies(clipId) {
    if (expandedReplies === clipId) {
      setExpandedReplies('')
      return
    }
    setLoadingReplies(clipId)
    setError('')
    try {
      const result = await viewOnceRequest('/api/view-once/' + encodeURIComponent(clipId) + '/replies')
      setRepliesByClip(current => ({ ...current, [clipId]: result.replies || [] }))
      setExpandedReplies(clipId)
    } catch (requestError) {
      setError(requestError.message || 'Could not load private replies.')
    } finally {
      setLoadingReplies('')
    }
  }

  async function removeClip(clipId) {
    setRemovingId(clipId)
    setError('')
    try {
      await viewOnceRequest('/api/view-once/' + encodeURIComponent(clipId), { method: 'DELETE' })
      const nextStatuses = await onChanged()
      const updatedStatus = nextStatuses?.find(item => item.statusId === status.statusId)
      const nextClips = updatedStatus?.clips || clips.filter(clip => clip.clipId !== clipId)
      setRemainingClips(nextClips)
      if (!nextClips.length) onClose()
    } catch (requestError) {
      setError(requestError.message || 'Could not remove this clip.')
    } finally {
      setRemovingId('')
    }
  }

  return (
    <div className="hn-view-once-backdrop" role="presentation" onMouseDown={event => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="hn-view-once-owner-panel" role="dialog" aria-modal="true" aria-label="Your View Once status">
        <header className="hn-view-once-panel-header">
          <div className="hn-view-once-owner-identity">
            <Avatar url={profile?.avatar_url} name={displayProfile(profile, 'You')} />
            <div><strong>Your status</strong><span>{clips.length} active {clips.length === 1 ? 'clip' : 'clips'}</span></div>
          </div>
          <button className="hn-view-once-close" type="button" aria-label="Close your status" onClick={onClose}>×</button>
        </header>
        <p className="hn-view-once-owner-note">Each clip expires 12 hours after its own publication. Adding another clip does not extend older clips.</p>
        {error && <p className="hn-view-once-error" role="alert">{error}</p>}
        <div className="hn-view-once-owner-list">
          {clips.map((clip, index) => (
            <article className="hn-view-once-owner-clip" key={clip.clipId}>
              <div className="hn-view-once-owner-clip-index">{index + 1}</div>
              <div className="hn-view-once-owner-clip-copy">
                <strong>Clip {index + 1}</strong>
                <span>{Math.round((clip.durationMs || 0) / 1000)} sec · {formatExpiry(clip.expiresAt)}</span>
              </div>
              <button
                type="button"
                className="hn-view-once-replies-toggle"
                disabled={loadingReplies === clip.clipId}
                onClick={() => toggleReplies(clip.clipId)}
              >{loadingReplies === clip.clipId ? 'Loading…' : expandedReplies === clip.clipId ? 'Hide replies' : 'View replies'}</button>
              <button
                type="button"
                className="hn-view-once-remove"
                disabled={removingId === clip.clipId}
                onClick={() => removeClip(clip.clipId)}
              >{removingId === clip.clipId ? 'Removing…' : 'Remove'}</button>
              {expandedReplies === clip.clipId && (
                <div className="hn-view-once-owner-replies">
                  {(repliesByClip[clip.clipId] || []).length
                    ? repliesByClip[clip.clipId].map(reply => (
                      <article key={reply.replyId || reply.id}>
                        <strong>{reply.senderId === profile?.id ? 'You' : 'Viewer'}</strong>
                        <p>{reply.text}</p>
                        <time>{new Date(reply.createdAt).toLocaleString()}</time>
                      </article>
                    ))
                    : <p>No private replies yet.</p>}
                </div>
              )}
            </article>
          ))}
          {!clips.length && <p className="hn-view-once-empty">No active clips right now.</p>}
        </div>
        <footer className="hn-view-once-panel-footer">Removed clips are blocked immediately. Private storage cleanup runs separately.</footer>
      </section>
    </div>
  )
}

function ViewOnceViewer({ status, profile, onClose, onConsumed }) {
  const [clipIndex, setClipIndex] = useState(0)
  const [remainingClips, setRemainingClips] = useState(status.clips || [])
  const [completedClipIds, setCompletedClipIds] = useState([])
  const [lease, setLease] = useState(null)
  const [claiming, setClaiming] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [completing, setCompleting] = useState(false)
  const [completedClip, setCompletedClip] = useState(null)
  const [awaitingContinue, setAwaitingContinue] = useState(false)
  const [replyText, setReplyText] = useState('')
  const [replySending, setReplySending] = useState(false)
  const [replySent, setReplySent] = useState(false)
  const [replyError, setReplyError] = useState('')
  const videoRef = useRef(null)
  const leaseRef = useRef(null)
  const startPromiseRef = useRef(null)
  const completedRef = useRef(false)
  const allClips = status.clips || []
  const clips = remainingClips
  const clip = clips[clipIndex]
  const displayClip = awaitingContinue ? completedClip : clip
  const currentOriginalIndex = allClips.findIndex(item => item.clipId === displayClip?.clipId)

  const releaseClaim = useCallback((clipToRelease, claimId) => {
    if (!clipToRelease || !claimId) return
    return viewOnceRequest(
      '/api/view-once/' + encodeURIComponent(clipToRelease) + '/claim?leaseId=' + encodeURIComponent(claimId),
      { method: 'DELETE', keepalive: true },
    ).catch(() => {})
  }, [])

  const releaseActiveLease = useCallback(() => {
    const active = leaseRef.current
    if (!active || completedRef.current) return
    leaseRef.current = null
    return releaseClaim(active.clipId, active.claimId)
  }, [releaseClaim])

  const closeViewer = useCallback(async () => {
    await releaseActiveLease()
    onClose()
  }, [releaseActiveLease, onClose])

  useEffect(() => {
    if (awaitingContinue) {
      setClaiming(false)
      return undefined
    }
    if (!clip?.clipId) {
      setClaiming(false)
      return undefined
    }
    let cancelled = false
    setClaiming(true)
    setLease(null)
    setPlaying(false)
    setProgress(0)
    setError('')
    startPromiseRef.current = null
    completedRef.current = false
    leaseRef.current = null

    viewOnceRequest('/api/view-once/' + encodeURIComponent(clip.clipId) + '/claim', { method: 'POST' })
      .then(result => {
        const nextLease = { clipId: clip.clipId, claimId: result.claimId }
        if (cancelled) {
          releaseClaim(nextLease.clipId, nextLease.claimId)
          return
        }
        leaseRef.current = nextLease
        setLease(nextLease)
      })
      .catch(requestError => {
        if (!cancelled) setError(requestError.status === 409
          ? 'This clip is already being viewed or has already been watched.'
          : requestError.message || 'This clip is unavailable.')
      })
      .finally(() => {
        if (!cancelled) setClaiming(false)
      })

    return () => {
      cancelled = true
      const active = leaseRef.current
      if (active?.clipId === clip.clipId) releaseActiveLease()
    }
  }, [clip?.clipId, awaitingContinue, releaseClaim, releaseActiveLease])

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState !== 'hidden') return
      videoRef.current?.pause()
      void closeViewer()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [closeViewer])

  useEffect(() => {
    function handleEscape(event) {
      if (event.key === 'Escape') void closeViewer()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [closeViewer])

  async function startPlayback() {
    if (!lease || !videoRef.current || playing) return
    setError('')
    const startRequest = viewOnceRequest(
      '/api/view-once/' + encodeURIComponent(lease.clipId) + '/start',
      { method: 'POST' },
    )
    startPromiseRef.current = startRequest
    try {
      const playRequest = videoRef.current.play()
      await Promise.all([playRequest, startRequest])
      setPlaying(true)
    } catch (requestError) {
      videoRef.current?.pause()
      setPlaying(false)
      setError(requestError.message || 'Playback could not start. Try again.')
      releaseActiveLease()
    }
  }

  async function navigateClip(nextIndex) {
    if (nextIndex < 0 || nextIndex >= clips.length || nextIndex === clipIndex) return
    await releaseActiveLease()
    setLease(null)
    setError('')
    setClipIndex(nextIndex)
  }

  async function completePlayback() {
    if (!lease || completing || completedRef.current) return
    setCompleting(true)
    setError('')
    try {
      if (startPromiseRef.current) await startPromiseRef.current
      await viewOnceRequest(
        '/api/view-once/' + encodeURIComponent(lease.clipId) + '/complete',
        { method: 'POST' },
      )
      completedRef.current = true
      leaseRef.current = null
      setLease(null)
      setPlaying(false)
      setProgress(100)
      const nextClips = clips.filter(item => item.clipId !== clip.clipId)
      setCompletedClipIds(current => [...current, clip.clipId])
      setCompletedClip(clip)
      setAwaitingContinue(true)
      setReplyText('')
      setReplySent(false)
      setReplyError('')
      setRemainingClips(nextClips)
      if (nextClips.length) setClipIndex(index => Math.min(index, nextClips.length - 1))
      await onConsumed()
    } catch (requestError) {
      setError(requestError.status === 409
        ? 'Completion is not confirmed yet. Keep this viewer open and retry.'
        : requestError.message || 'Could not confirm this view.')
    } finally {
      setCompleting(false)
    }
  }

  async function sendPrivateReply(event) {
    event.preventDefault()
    if (!completedClip || !replyText.trim() || replySending) return
    setReplySending(true)
    setReplyError('')
    try {
      await viewOnceRequest('/api/view-once/' + encodeURIComponent(completedClip.clipId) + '/replies', {
        method: 'POST',
        body: { text: replyText.trim() },
      })
      setReplyText('')
      setReplySent(true)
    } catch (requestError) {
      setReplyError(requestError.message || 'Could not send your private reply.')
    } finally {
      setReplySending(false)
    }
  }

  function continueAfterCompletion() {
    if (!awaitingContinue) return
    if (!clips.length) {
      void closeViewer()
      return
    }
    setAwaitingContinue(false)
    setCompletedClip(null)
    setReplyText('')
    setReplySent(false)
    setReplyError('')
    setClaiming(true)
  }

  const ownerName = displayProfile(profile, 'Member')

  return (
    <div className="hn-view-once-viewer" role="dialog" aria-modal="true" aria-label={ownerName + ' View Once status'} data-no-page-swipe>
      <header className="hn-view-once-viewer-header">
        <div className="hn-view-once-progress" aria-label={'Clip ' + (currentOriginalIndex + 1) + ' of ' + allClips.length}>
          {allClips.map(item => (
            <span className="hn-view-once-progress-track" key={item.clipId}>
              <i style={{ width: completedClipIds.includes(item.clipId) ? '100%' : item.clipId === clip?.clipId ? progress + '%' : '0%' }} />
            </span>
          ))}
        </div>
        <div className="hn-view-once-viewer-identity">
          <Avatar url={profile?.avatar_url} name={ownerName} />
          <div><strong>{ownerName}</strong><span>{currentOriginalIndex + 1} of {allClips.length} · View Once</span></div>
        </div>
        <button className="hn-view-once-close" type="button" aria-label="Close View Once" onClick={() => void closeViewer()}>×</button>
      </header>

      <div className="hn-view-once-video-stage">
        {clip && lease && (
          <video
            key={clip.clipId}
            ref={videoRef}
            src={'/media/view-once/' + encodeURIComponent(clip.clipId)}
            playsInline
            preload="none"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={event => {
              const video = event.currentTarget
              if (video.duration > 0) setProgress(Math.min(100, video.currentTime / video.duration * 100))
            }}
            onEnded={completePlayback}
            onError={() => setError('This clip could not be loaded. Your claim can be retried after it is released or expires.')}
          />
        )}
        {claiming && <div className="hn-view-once-loading">Preparing private clip…</div>}
        {!claiming && lease && !playing && (
          <button className="hn-view-once-play" type="button" onClick={startPlayback}>
            <span aria-hidden="true">▶</span><strong>Play clip</strong>
          </button>
        )}
        {!claiming && error && (
          <div className="hn-view-once-viewer-error" role="alert">
            <p>{error}</p>
            {lease && !completedRef.current && <button type="button" onClick={completePlayback} disabled={completing}>Retry completion</button>}
          </div>
        )}
        {!claiming && !lease && !error && !awaitingContinue && <div className="hn-view-once-loading">Opening next clip…</div>}
        {awaitingContinue && completedClip && (
          <form className="hn-view-once-reply-panel" onSubmit={sendPrivateReply}>
            <span className="hn-view-once-reply-check">✓</span>
            <strong>Clip viewed</strong>
            <p>Send a private reply to {ownerName}. Only you and the creator can see it.</p>
            <label htmlFor="hn-view-once-reply-text">Private reply</label>
            <textarea
              id="hn-view-once-reply-text"
              value={replyText}
              onChange={event => setReplyText(event.target.value.slice(0, 1000))}
              maxLength={1000}
              rows={3}
              placeholder="Write a reply…"
            />
            <div className="hn-view-once-reply-actions">
              <span>{replyText.length}/1000</span>
              <button type="submit" disabled={!replyText.trim() || replySending}>{replySending ? 'Sending…' : 'Send privately'}</button>
            </div>
            {replySent && <p className="hn-view-once-reply-success" role="status">Reply sent privately.</p>}
            {replyError && <p className="hn-view-once-reply-error" role="alert">{replyError}</p>}
          </form>
        )}
      </div>

      <footer className="hn-view-once-viewer-footer">
        <button type="button" onClick={() => navigateClip(clipIndex - 1)} disabled={awaitingContinue || clipIndex === 0}>Previous</button>
        <span>Private · One view per clip</span>
        <span>{displayClip?.durationMs ? Math.round(displayClip.durationMs / 1000) + ' sec max' : ''}</span>
        {awaitingContinue
          ? <button type="button" onClick={continueAfterCompletion}>{clips.length ? 'Continue' : 'Done'}</button>
          : <button type="button" onClick={() => navigateClip(clipIndex + 1)} disabled={clipIndex >= clips.length - 1}>Next</button>}
      </footer>
    </div>
  )
}

export default function ViewOnceRail({ userId, profile, enabled = true }) {
  const [statuses, setStatuses] = useState([])
  const [profiles, setProfiles] = useState({})
  const [activeStatus, setActiveStatus] = useState(null)
  const [ownerStatus, setOwnerStatus] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadRail = useCallback(async (signal) => {
    const result = await viewOnceRequest('/api/view-once/rail', { signal })
    const nextStatuses = Array.isArray(result.statuses) ? result.statuses : []
    setStatuses(nextStatuses)
    const ownerIds = [...new Set(nextStatuses.map(status => status.ownerId).filter(Boolean))]
    if (userId) ownerIds.push(userId)
    const uniqueIds = [...new Set(ownerIds)]
    if (uniqueIds.length) {
      const { data, error: profileError } = await supabase
        .from('profiles')
        .select('id,username,display_name,avatar_url')
        .in('id', uniqueIds)
      if (profileError) throw profileError
      const map = Object.fromEntries((data || []).map(item => [item.id, item]))
      if (profile?.id) map[profile.id] = { ...map[profile.id], ...profile }
      setProfiles(current => ({ ...current, ...map }))
    } else {
      setProfiles({})
    }
    return nextStatuses
  }, [userId, profile])

  const refreshRail = useCallback(async () => {
    try {
      setError('')
      return await loadRail()
    } catch (requestError) {
      setError(requestError.message || 'View Once is temporarily unavailable.')
      return null
    }
  }, [loadRail])

  useEffect(() => {
    if (!enabled || !userId) {
      setStatuses([])
      return undefined
    }
    const controller = new AbortController()
    setLoading(true)
    loadRail(controller.signal)
      .catch(requestError => {
        if (requestError.name !== 'AbortError') setError(requestError.message || 'View Once is temporarily unavailable.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [enabled, userId, loadRail])

  const orderedStatuses = useMemo(() => [...statuses].sort((left, right) => {
    if (left.ownerId === userId) return -1
    if (right.ownerId === userId) return 1
    return 0
  }), [statuses, userId])

  const handleCloseViewer = useCallback(() => setActiveStatus(null), [])
  const handleConsumed = useCallback(async () => { await refreshRail() }, [refreshRail])

  if (!enabled || (!orderedStatuses.length && !loading && !error && !activeStatus && !ownerStatus)) return null

  return (
    <>
      {(orderedStatuses.length > 0 || loading || error) && (
      <aside className="hn-view-once-rail" aria-label="View Once statuses" data-no-page-swipe onWheel={event => event.stopPropagation()}>
        {orderedStatuses.map(status => {
          const own = status.ownerId === userId
          const ownerProfile = profiles[status.ownerId]
          const name = own ? 'You' : displayProfile(ownerProfile, 'Member')
          return (
            <button
              type="button"
              className={'hn-view-once-cube' + (own ? ' is-own' : '')}
              key={status.statusId}
              aria-label={own ? 'Open your View Once status' : 'Open ' + name + ' status'}
              title={name}
              onClick={() => own ? setOwnerStatus(status) : setActiveStatus(status)}
            >
              <span className="hn-view-once-cube-image"><Avatar url={ownerProfile?.avatar_url} name={name} /></span>
              <span className="hn-view-once-cube-name">{name}</span>
            </button>
          )
        })}
        {loading && !orderedStatuses.length && <span className="hn-view-once-rail-loading" aria-label="Loading statuses" />}
        {error && <span className="hn-view-once-rail-error" role="status">!</span>}
      </aside>
      )}

      {activeStatus && (
        <ViewOnceViewer
          key={activeStatus.statusId}
          status={activeStatus}
          profile={profiles[activeStatus.ownerId]}
          onClose={handleCloseViewer}
          onConsumed={handleConsumed}
        />
      )}
      {ownerStatus && (
        <ViewOnceOwnerManager
          status={ownerStatus}
          profile={profiles[userId] || profile}
          onClose={() => setOwnerStatus(null)}
          onChanged={refreshRail}
        />
      )}
    </>
  )
}
