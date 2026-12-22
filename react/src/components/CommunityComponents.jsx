import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { usePostComments, useAddPostComment, useDeletePostComment } from '../hooks/usePostComments'
import PhotoViewer from './PhotoViewer'

export function Avatar({ url, name = 'Member', large = false }) {
  return <div className={large ? 'avatar avatar-large' : 'avatar'}>
    {url ? <img src={url} alt="" /> : (name.trim().slice(0, 1).toUpperCase() || 'H')}
  </div>
}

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


export function PostCard({ post, currentUserId, liked, saved, onToggleLike, onToggleSave, onBoost, onCommentCountChange, onOpenProfile, onEditCaption, onEditBoostTarget, onDeletePost }) {
  const [imageUrl, setImageUrl] = useState('')
  const [imageError, setImageError] = useState('')
  const [busy, setBusy] = useState('')
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [ownerMenuOpen, setOwnerMenuOpen] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [commentBody, setCommentBody] = useState('')
  const [commentStatus, setCommentStatus] = useState('')
  const ownerName = post.display_name || post.username || 'Hot-noodles member'
  const total = Number(post.boost_total) || 0
  const target = Math.max(1, Number(post.boost_threshold) || 1)
  const unlocked = Boolean(post.image_unlocked_at) || total >= target || post.owner_id === currentUserId
  const locked = post.visibility === 'locked' && !unlocked

  useEffect(() => {
    let cancelled = false
    if (locked || !post.media_id) return undefined
    edge('media-url', { media_id: post.media_id })
      .then(result => { if (!cancelled) setImageUrl(result.signed_url) })
      .catch(error => { if (!cancelled) setImageError(error.message || 'Media is unavailable.') })
    return () => { cancelled = true }
  }, [post.id, post.media_id, locked])

  const commentsQuery = usePostComments(post.id, commentsOpen)
  const comments = commentsQuery.data || []
  const commentsLoading = commentsQuery.isLoading
  const addComment = useAddPostComment(post.id, currentUserId)
  const removeComment = useDeletePostComment(post.id, currentUserId)

  useEffect(() => {
    if (commentsQuery.data) onCommentCountChange(post.id, commentsQuery.data.length)
  }, [commentsQuery.data, post.id])

  async function editCaption() {
    const existing = post.caption || ''
    const next = window.prompt('Edit your caption (maximum 1,200 characters):', existing)
    if (next === null) return
    const caption = next.trim()
    if (caption.length > 1200) { setCommentStatus('Captions can contain up to 1,200 characters.'); return }
    if (caption === existing) return
    setBusy('edit')
    try { await onEditCaption(post.id, caption) }
    catch (error) { setCommentStatus(error.message || 'Could not update caption.') }
    finally { setBusy('') }
  }

  async function editBoostTarget() {
    const current = Math.max(1, Number(post.boost_threshold) || 1)
    const raw = window.prompt('How many boosts should unlock this image? Enter a number from 1 to 1,000,000:', String(current))
    if (raw === null) return
    if (!/^\d+$/.test(raw.trim())) { setCommentStatus('Enter a whole number between 1 and 1,000,000.'); return }
    const target = Number(raw.trim())
    if (!Number.isSafeInteger(target) || target < 1 || target > 1000000) { setCommentStatus('The target must be between 1 and 1,000,000 boosts.'); return }
    if (target === current) return
    setBusy('target')
    try { await onEditBoostTarget(post.id, target) }
    catch (error) { setCommentStatus(error.message || 'Could not update the boost target.') }
    finally { setBusy('') }
  }

  async function deleteOwnedPost() {
    if (!window.confirm('Delete this post permanently? Its comments, likes, saves and post boost records will also be removed. Your lifetime boost total will remain unchanged. This cannot be undone.')) return
    setBusy('delete')
    try { await onDeletePost(post.id, post.media_id) }
    catch (error) { setCommentStatus(error.message || 'Could not delete this post.') }
    finally { setBusy('') }
  }

  async function submitComment(event) {
    event.preventDefault()
    const body = commentBody.trim()
    if (!body) return
    setBusy('comment')
    setCommentStatus('Sending…')
    try {
      await addComment.mutateAsync(body)
      setCommentBody('')
      setCommentStatus('Comment posted.')
    } catch (error) {
      setCommentStatus(error.message || 'Could not post comment.')
    } finally {
      setBusy('')
    }
  }

  async function deleteComment(commentId) {
    setBusy(commentId)
    try {
      await removeComment.mutateAsync(commentId)
    } catch (error) {
      setCommentStatus(error.message || 'Could not delete comment.')
    } finally {
      setBusy('')
    }
  }

  const progress = unlocked ? 100 : Math.min(100, Math.round((total / target) * 100))

  return <article className="post-card">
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
            <button type="button" disabled={Boolean(busy)} onClick={() => { setOwnerMenuOpen(false); editCaption() }}>Edit caption</button>
            {post.visibility === 'locked' && <button type="button" disabled={Boolean(busy)} onClick={() => { setOwnerMenuOpen(false); editBoostTarget() }}>Edit unlock target</button>}
            <button type="button" className="danger" disabled={Boolean(busy)} onClick={() => { setOwnerMenuOpen(false); deleteOwnedPost() }}>{busy === 'delete' ? 'Deleting…' : 'Delete moment'}</button>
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
      </div> : imageUrl ? <img className="post-image post-image-expandable" src={imageUrl} alt="Open shared moment" role="button" tabIndex={0} onError={() => { setImageError('This image could not be loaded.'); setImageUrl('') }} onClick={() => setViewerOpen(true)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setViewerOpen(true) } }} /> :
        <div className={imageError ? 'media-message media-error' : 'media-message'}>{imageError || <><span className="media-spinner" />Loading moment…</>}</div>}
    </div>
    {post.caption && <p className="post-caption">{post.caption}</p>}
    {viewerOpen && imageUrl && <PhotoViewer imageUrl={imageUrl} mediaId={post.media_id} postId={post.id} caption={post.caption} onClose={() => setViewerOpen(false)} />}
    {post.visibility === 'locked' && <div className="boost-progress">
      <div className="progress-top">
        <strong>{unlocked ? 'Moment unlocked' : post.owner_id === currentUserId ? 'Your moment’s boost progress' : 'Help unlock this moment'}</strong>
        <span>{total} / {target}</span>
      </div>
      <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
      <p>{unlocked ? 'The image is unlocked for everyone.' : `${Math.max(0, target - total)} more boosts needed to unlock.`}</p>
    </div>}
    <div className="post-actions">
      {post.owner_id !== currentUserId && <button className="action-button boost-button" disabled={busy === 'boost'} onClick={async () => { setBusy('boost'); await onBoost(post.id); setBusy('') }}>
        {busy === 'boost' ? 'Boosting…' : <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m13 2-9 12h7l-1 8 10-13h-7l1-7Z" /></svg> Boost</>} <span>{total.toLocaleString()}</span>
      </button>}
      <button className={liked ? 'action-button liked' : 'action-button'} disabled={busy === 'like'} onClick={async () => { setBusy('like'); await onToggleLike(post.id); setBusy('') }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 11-8.8 11s-8.8-5.9-8.8-11A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 8.8 2.3Z" /></svg> {Number(post.like_count) || 0}
      </button>
      <button className="action-button" onClick={() => { setCommentsOpen(value => !value); setCommentStatus('') }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-9.5A7.5 7.5 0 0 1 10.5 4h2A7.5 7.5 0 0 1 20 11.5Z" /></svg> {Number(post.comment_count) || 0}
      </button>
      <button className="action-button" disabled={busy === 'save'} onClick={async () => { setBusy('save'); await onToggleSave(post.id); setBusy('') }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z" /></svg> {saved ? 'Saved' : 'Save'}
      </button>
    </div>
    {commentsOpen && <section className="comments-panel">
      <div className="comment-list">
        {commentsLoading && <p className="comment-status">Loading comments…</p>}
        {commentsQuery.isError && <p className="comment-status">{commentsQuery.error.message || 'Could not load comments.'}</p>}
        {!commentsLoading && !commentsQuery.isError && comments.length === 0 && <p className="comment-status">No comments yet. Start the conversation.</p>}
        {comments.map(comment => {
          const name = comment.profile.display_name || comment.profile.username || 'Member'
          return <div className="comment-row" key={comment.id}>
            <Avatar url={comment.profile.avatar_url} name={name} />
            <div className="comment-copy"><strong>{name}</strong><span>{new Date(comment.created_at).toLocaleString()}</span><p>{comment.body}</p></div>
            {comment.user_id === currentUserId && <button className="comment-delete" disabled={busy === comment.id} onClick={() => deleteComment(comment.id)}>Delete</button>}
          </div>
        })}
      </div>
      <form className="comment-form" onSubmit={submitComment}>
        <input value={commentBody} onChange={event => setCommentBody(event.target.value)} maxLength={2000} placeholder="Write a comment…" required />
        <button className="button button-primary" disabled={busy === 'comment' || !commentBody.trim()}>{busy === 'comment' ? 'Sending…' : 'Send'}</button>
      </form>
      {commentStatus && <p className="comment-status">{commentStatus}</p>}
    </section>}
  </article>
}

export function EmptyState({ title, children }) {
  return <div className="empty-state">
    <span className="empty-state-mark" aria-hidden="true"><svg viewBox="0 0 48 48"><rect x="7" y="7" width="34" height="34" rx="12" /><circle cx="18" cy="19" r="3" /><path d="m10 34 10-10 7 7 5-5 6 8" /></svg></span>
    <strong>{title}</strong><p>{children}</p>
  </div>
}

