import { memo, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { usePostComments, useAddPostComment, useDeletePostComment } from '../hooks/usePostComments'
import PhotoViewer from './PhotoViewer'
import PostManagementDialog from './PostManagementDialog'

function getAvatarDeliveryUrl(url, size) {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    const marker = '/storage/v1/object/public/profile-avatars/'
    const position = parsed.pathname.indexOf(marker)
    // Only transform known public profile-avatar objects. External and signed
    // URLs are left untouched so their existing access signatures remain valid.
    if (position < 0) return url
    const objectPath = parsed.pathname.slice(position + marker.length)
    if (!objectPath) return url
    parsed.pathname = parsed.pathname.slice(0, position) +
      '/storage/v1/render/image/public/profile-avatars/' + objectPath
    parsed.search = ''
    parsed.searchParams.set('width', String(size))
    parsed.searchParams.set('height', String(size))
    parsed.searchParams.set('resize', 'cover')
    parsed.searchParams.set('quality', '72')
    return parsed.toString()
  } catch {
    return url
  }
}

export const Avatar = memo(function Avatar({ url, name = 'Member', large = false }) {
  const [useOriginal, setUseOriginal] = useState(false)
  useEffect(() => setUseOriginal(false), [url])
  const size = large ? 192 : 96
  const optimizedUrl = useOriginal ? url : getAvatarDeliveryUrl(url, size)
  return <div className={large ? 'avatar avatar-large' : 'avatar'}>
    {url ? <img
      src={optimizedUrl}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (!useOriginal && optimizedUrl !== url) setUseOriginal(true)
      }}
    /> : (name.trim().slice(0, 1).toUpperCase() || 'H')}
  </div>
})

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

// Signed media links last 120 seconds at the edge function. Keep them in memory
// for slightly less than that, and share in-flight requests between post cards.
const signedMediaCache = new Map()
const pendingMediaRequests = new Map()
const MEDIA_CACHE_LIMIT = 200
const MEDIA_EXPIRY_SAFETY_MS = 15_000

function invalidateSignedMediaUrl(mediaId, userId) {
  signedMediaCache.delete(`${userId}:${mediaId}`)
}

async function getSignedMediaUrl(mediaId, userId, forceRefresh = false) {
  const cacheKey = `${userId}:${mediaId}`
  const cached = signedMediaCache.get(cacheKey)

  if (forceRefresh) {
    signedMediaCache.delete(cacheKey)
  } else if (cached && cached.expiresAt > Date.now()) {
    // Refresh insertion order so frequently revisited media stays in the small cache.
    signedMediaCache.delete(cacheKey)
    signedMediaCache.set(cacheKey, cached)
    return cached.urls
  } else if (cached) {
    signedMediaCache.delete(cacheKey)
  }

  if (!forceRefresh && pendingMediaRequests.has(cacheKey)) {
    return pendingMediaRequests.get(cacheKey)
  }

  const request = edge('media-url', { media_id: mediaId }).then(result => {
    if (!result?.signed_url) throw new Error('The media link could not be created.')
    const urls = { full: result.signed_url, thumbnail: result.thumbnail_url || null }
    const lifetime = Math.max(0, (Number(result.expires_in) || 120) * 1000 - MEDIA_EXPIRY_SAFETY_MS)
    if (lifetime > 0) {
      signedMediaCache.set(cacheKey, { urls, expiresAt: Date.now() + lifetime })
      while (signedMediaCache.size > MEDIA_CACHE_LIMIT) {
        signedMediaCache.delete(signedMediaCache.keys().next().value)
      }
    }
    return urls
  }).finally(() => {
    if (pendingMediaRequests.get(cacheKey) === request) pendingMediaRequests.delete(cacheKey)
  })

  pendingMediaRequests.set(cacheKey, request)
  return request
}


const PostCardComponent = memo(function PostCard({ post, currentUserId, liked, saved, onToggleLike, onToggleSave, onBoost, onCommentCountChange, onOpenProfile, onEditCaption, onEditBoostTarget, onDeletePost }) {
  const cardRef = useRef(null)
  const [mediaNearViewport, setMediaNearViewport] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const [thumbnailUrl, setThumbnailUrl] = useState('')
  const [imageError, setImageError] = useState('')
  const [thumbnailLoaded, setThumbnailLoaded] = useState(false)
  const [imageLoaded, setImageLoaded] = useState(false)
  const mediaRetryRef = useRef(0)
  useEffect(() => {
    setThumbnailLoaded(false)
  }, [thumbnailUrl])
  useEffect(() => {
    mediaRetryRef.current = 0
    setImageUrl('')
    setThumbnailUrl('')
    setImageError('')
    setThumbnailLoaded(false)
    setImageLoaded(false)
  }, [post.media_id])
  const [busyActions, setBusyActions] = useState({})
  const setActionBusy = (key, value) => setBusyActions(current => ({ ...current, [key]: value }))
  const isBusy = key => Boolean(busyActions[key])
  const hasPendingAction = Object.values(busyActions).some(Boolean)
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [ownerMenuOpen, setOwnerMenuOpen] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [commentBody, setCommentBody] = useState('')
  const [commentStatus, setCommentStatus] = useState('')
  const [managementDialog, setManagementDialog] = useState(null)
  const ownerName = post.display_name || post.username || 'Hot-noodles member'
  const total = Number(post.boost_total) || 0
  const target = Math.max(1, Number(post.boost_threshold) || 1)
  const unlocked = Boolean(post.image_unlocked_at) || total >= target || post.owner_id === currentUserId
  const locked = post.visibility === 'locked' && !unlocked

  useEffect(() => {
    const node = cardRef.current
    if (!node || locked || !post.media_id || mediaNearViewport) return undefined
    if (!('IntersectionObserver' in window)) {
      setMediaNearViewport(true)
      return undefined
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setMediaNearViewport(true)
        observer.disconnect()
      }
    }, { rootMargin: '700px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [post.id, post.media_id, locked, mediaNearViewport])

  useEffect(() => {
    let cancelled = false
    if (locked || !post.media_id || !mediaNearViewport) return undefined
    setImageError('')
    setImageLoaded(false)
    getSignedMediaUrl(post.media_id, currentUserId)
      .then(urls => { if (!cancelled) { setImageUrl(urls.full); setThumbnailUrl(urls.thumbnail || '') } })
      .catch(error => { if (!cancelled) setImageError(error.message || 'Media is unavailable.') })
    return () => { cancelled = true }
  }, [post.id, post.media_id, locked, mediaNearViewport])

  const commentsQuery = usePostComments(post.id, commentsOpen)
  const comments = commentsQuery.data?.items || []
  const commentsLoading = commentsQuery.isLoading
  const addComment = useAddPostComment(post.id, currentUserId)
  const removeComment = useDeletePostComment(post.id, currentUserId)

  useEffect(() => {
    if (commentsQuery.data) onCommentCountChange(post.id, commentsQuery.data.totalCount)
  }, [commentsQuery.data, post.id])

  function openManagementDialog(mode) {
    const initialValue = mode === 'caption'
      ? post.caption || ''
      : String(Math.max(1, Number(post.boost_threshold) || 1))
    setManagementDialog({ mode, initialValue })
  }

  async function confirmManagementChange(value) {
    if (managementDialog?.mode === 'caption') {
      if (value === (post.caption || '').trim()) return
      await onEditCaption(post.id, value)
    } else if (managementDialog?.mode === 'target') {
      if (value === Math.max(1, Number(post.boost_threshold) || 1)) return
      await onEditBoostTarget(post.id, value)
    } else if (managementDialog?.mode === 'delete') {
      await onDeletePost(post.id, post.media_id)
    }
  }

  async function submitComment(event) {
    event.preventDefault()
    const body = commentBody.trim()
    if (!body) return
    setActionBusy('comment', true)
    setCommentStatus('Sending…')
    try {
      await addComment.mutateAsync(body)
      setCommentBody('')
      setCommentStatus('Comment posted.')
    } catch (error) {
      setCommentStatus(error.message || 'Could not post comment.')
    } finally {
      setActionBusy('comment', false)
    }
  }

  async function deleteComment(commentId) {
    const actionKey = `comment:${commentId}`
    setActionBusy(actionKey, true)
    try {
      await removeComment.mutateAsync(commentId)
    } catch (error) {
      setCommentStatus(error.message || 'Could not delete comment.')
    } finally {
      setActionBusy(actionKey, false)
    }
  }

  const progress = unlocked ? 100 : Math.min(100, Math.round((total / target) * 100))

  return <article ref={cardRef} className="post-card">
    <header className="post-header">
      <button type="button" className="post-profile-trigger" onClick={() => onOpenProfile?.(post.owner_id)} aria-label={`Open ${ownerName}'s profile`}>
        <Avatar url={post.avatar_url} name={ownerName} />
        <span className="post-owner">
          <strong>{ownerName}</strong>
          <span>{post.username ? `@${post.username} · ` : ''}{post.published_at ? new Date(post.published_at).toLocaleDateString() : 'Shared moment'} · {Number(post.owner_boosts_received || 0).toLocaleString()} lifetime boosts</span>
        </span>
      </button>
      {post.owner_id === currentUserId && <div className="post-owner-menu-wrap">
        <span className="you-tag">Your moment</span>
        <details className="post-owner-menu" open={ownerMenuOpen} onToggle={event => setOwnerMenuOpen(event.currentTarget.open)}>
          <summary aria-label="More post options" title="More options"><span /><span /><span /></summary>
          <div className="post-owner-menu-popover">
            <button type="button" disabled={hasPendingAction} onClick={() => { setOwnerMenuOpen(false); openManagementDialog('caption') }}>Edit caption</button>
            {post.visibility === 'locked' && <button type="button" disabled={hasPendingAction} onClick={() => { setOwnerMenuOpen(false); openManagementDialog('target') }}>Edit unlock target</button>}
            <button type="button" className="danger" disabled={hasPendingAction} onClick={() => { setOwnerMenuOpen(false); openManagementDialog('delete') }}>{isBusy('delete') ? 'Deleting…' : 'Delete moment'}</button>
          </div>
        </details>
      </div>}
    </header>
    <div className={`post-media ${locked ? 'post-locked' : ''}`}>
      {locked ? <div className="locked-content">
        <span className="lock-symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg></span>
        <strong>Something special is waiting</strong>
        <span>{total.toLocaleString()} of {target.toLocaleString()} boosts</span>
        <span className="locked-hint">Help unlock this moment for everyone</span>
      </div> : <>
        {!thumbnailLoaded && !imageLoaded && <div className={imageError ? 'media-message media-error' : 'media-message post-media-placeholder'}>{imageError || <><span className="media-spinner" />Loading moment…</>}</div>}
        {thumbnailUrl && <img className={thumbnailLoaded ? "post-image post-image-thumbnail is-loaded" : "post-image post-image-thumbnail"} src={thumbnailUrl} alt="" aria-hidden="true" loading="lazy" decoding="async" onLoad={() => setThumbnailLoaded(true)} onError={() => { setThumbnailUrl(''); if (!imageUrl) setImageError('This image could not be loaded.') }} />}
        {imageUrl && <img className={imageLoaded ? 'post-image post-image-expandable is-loaded' : 'post-image post-image-expandable'} src={imageUrl} alt="Open shared moment" loading="lazy" decoding="async" role="button" tabIndex={0} onLoad={() => setImageLoaded(true)} onError={async () => {
          setImageLoaded(false)
          if (mediaRetryRef.current > 0) {
            setImageError('This image could not be loaded.')
            setImageUrl('')
            if (!thumbnailLoaded) setThumbnailUrl('')
            return
          }
          mediaRetryRef.current += 1
          invalidateSignedMediaUrl(post.media_id, currentUserId)
          setImageUrl('')
          setImageError('')
          try {
            const refreshedUrls = await getSignedMediaUrl(post.media_id, currentUserId, true)
            setImageUrl(refreshedUrls.full)
            setThumbnailUrl(refreshedUrls.thumbnail || '')
          } catch (error) {
            setImageError(error.message || 'Media is unavailable.')
          }
        }} onClick={() => setViewerOpen(true)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setViewerOpen(true) } }} />}
      </>}
    </div>
    {post.caption && <p className="post-caption">{post.caption}</p>}
    {viewerOpen && imageUrl && <PhotoViewer imageUrl={imageUrl} mediaId={post.media_id} postId={post.id} caption={post.caption} onClose={() => setViewerOpen(false)} />}
    {managementDialog && <PostManagementDialog
      mode={managementDialog.mode}
      initialValue={managementDialog.initialValue}
      onClose={() => setManagementDialog(null)}
      onConfirm={confirmManagementChange}
    />}
    {post.visibility === 'locked' && <div className="boost-progress">
      <div className="progress-top">
        <strong>{unlocked ? 'Moment unlocked' : post.owner_id === currentUserId ? 'Your moment’s boost progress' : 'Help unlock this moment'}</strong>
        <span>{total} / {target}</span>
      </div>
      <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
      <p>{unlocked ? 'The image is unlocked for everyone.' : `${Math.max(0, target - total)} more boosts needed to unlock.`}</p>
    </div>}
    <div className="post-actions">
      {post.owner_id !== currentUserId && <button type="button" className="action-button boost-button" aria-label={isBusy('boost') ? 'Boosting moment' : 'Boost moment'} disabled={isBusy('boost')} onClick={async () => { setActionBusy('boost', true); try { await onBoost(post.id) } finally { setActionBusy('boost', false) } }}>
        {isBusy('boost') ? 'Boosting…' : <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m13 2-9 12h7l-1 8 10-13h-7l1-7Z" /></svg> Boost</>} <span>{total.toLocaleString()}</span>
      </button>}
      <button type="button" aria-label={isBusy('like') ? 'Liking moment' : liked ? 'Unlike moment' : 'Like moment'} aria-pressed={liked} className={liked ? 'action-button liked' : 'action-button'} disabled={isBusy('like')} onClick={async () => { setActionBusy('like', true); try { await onToggleLike(post.id) } finally { setActionBusy('like', false) } }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 11-8.8 11s-8.8-5.9-8.8-11A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 8.8 2.3Z" /></svg> {isBusy('like') ? 'Liking…' : Number(post.like_count) || 0}
      </button>
      <button type="button" className="action-button" aria-label={commentsOpen ? "Hide comments" : "Show comments"} aria-expanded={commentsOpen} aria-controls={`comments-${post.id}`} onClick={() => { setCommentsOpen(value => !value); setCommentStatus('') }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-9.5A7.5 7.5 0 0 1 10.5 4h2A7.5 7.5 0 0 1 20 11.5Z" /></svg> {Number(post.comment_count) || 0}
      </button>
      <button type="button" className="action-button" aria-label={isBusy('save') ? 'Saving moment' : saved ? 'Remove saved moment' : 'Save moment'} aria-pressed={saved} disabled={isBusy('save')} onClick={async () => { setActionBusy('save', true); try { await onToggleSave(post.id) } finally { setActionBusy('save', false) } }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z" /></svg> {isBusy('save') ? 'Saving…' : saved ? 'Saved' : 'Save'}
      </button>
    </div>
    {commentsOpen && <section id={`comments-${post.id}`} className="comments-panel">
      <div className="comment-list">
        {commentsLoading && <p className="comment-status">Loading comments…</p>}
        {commentsQuery.isError && <p className="comment-status">{commentsQuery.error.message || 'Could not load comments.'}</p>}
        {!commentsLoading && !commentsQuery.isError && comments.length === 0 && <p className="comment-status">No comments yet. Start the conversation.</p>}
        {commentsQuery.data?.totalCount > comments.length && <p className="comment-status">Showing the latest {comments.length} of {commentsQuery.data.totalCount.toLocaleString()} comments.</p>}
        {comments.map(comment => {
          const name = comment.profile.display_name || comment.profile.username || 'Member'
          return <div className="comment-row" key={comment.id}>
            <Avatar url={comment.profile.avatar_url} name={name} />
            <div className="comment-copy"><strong>{name}</strong><span>{new Date(comment.created_at).toLocaleString()}</span><p>{comment.body}</p></div>
            {comment.user_id === currentUserId && <button type="button" className="comment-delete" disabled={isBusy(`comment:${comment.id}`)} onClick={() => deleteComment(comment.id)}>Delete</button>}
          </div>
        })}
      </div>
      <form className="comment-form" onSubmit={submitComment}>
        <input aria-label="Write a comment" value={commentBody} onChange={event => setCommentBody(event.target.value)} maxLength={2000} placeholder="Write a comment…" required />
        <button type="submit" className="button button-primary" disabled={isBusy('comment') || !commentBody.trim()}>{isBusy('comment') ? 'Sending…' : 'Send'}</button>
      </form>
      {commentStatus && <p className="comment-status">{commentStatus}</p>}
    </section>}
  </article>
}, (previous, next) =>
  previous.post === next.post &&
  previous.currentUserId === next.currentUserId &&
  previous.liked === next.liked &&
  previous.saved === next.saved &&
  previous.onToggleLike === next.onToggleLike &&
  previous.onToggleSave === next.onToggleSave &&
  previous.onBoost === next.onBoost &&
  previous.onCommentCountChange === next.onCommentCountChange &&
  previous.onOpenProfile === next.onOpenProfile &&
  previous.onEditCaption === next.onEditCaption &&
  previous.onEditBoostTarget === next.onEditBoostTarget &&
  previous.onDeletePost === next.onDeletePost
)

export const PostCard = PostCardComponent

export function EmptyState({ title, children }) {
  return <div className="empty-state">
    <span className="empty-state-mark" aria-hidden="true"><svg viewBox="0 0 48 48"><rect x="7" y="7" width="34" height="34" rx="12" /><circle cx="18" cy="19" r="3" /><path d="m10 34 10-10 7 7 5-5 6 8" /></svg></span>
    <strong>{title}</strong><p>{children}</p>
  </div>
}

