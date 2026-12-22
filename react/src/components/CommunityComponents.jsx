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
      {post.owner_id === currentUserId && <>
        <span className="you-tag">You</span>
        <div className="post-owner-actions">
          <button className="owner-action-button" disabled={Boolean(busy)} onClick={editCaption}>Edit</button>
          {post.visibility === 'locked' && <button className="owner-action-button" disabled={Boolean(busy)} onClick={editBoostTarget}>Edit target</button>}
          <button className="owner-action-button danger" disabled={Boolean(busy)} onClick={deleteOwnedPost}>{busy === 'delete' ? 'Deleting…' : 'Delete'}</button>
        </div>
      </>}
    </header>
    <div className={`post-media ${locked ? 'post-locked' : ''}`}>
      {locked ? <div className="locked-content">
        <span className="lock-symbol">⌑</span>
        <strong>Locked moment</strong>
        <span>{total} / {target} boosts to unlock</span>
      </div> : imageUrl ? <img className="post-image post-image-expandable" src={imageUrl} alt="Open shared moment" role="button" tabIndex={0} onClick={() => setViewerOpen(true)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setViewerOpen(true) } }} /> :
        <div className="media-message">{imageError || 'Loading moment…'}</div>}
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
        {busy === 'boost' ? 'Boosting…' : '⚡ Boost'} <span>{total}</span>
      </button>}
      <button className={liked ? 'action-button liked' : 'action-button'} disabled={busy === 'like'} onClick={async () => { setBusy('like'); await onToggleLike(post.id); setBusy('') }}>
        {liked ? '♥' : '♡'} {Number(post.like_count) || 0}
      </button>
      <button className="action-button" onClick={() => { setCommentsOpen(value => !value); setCommentStatus('') }}>
        ◌ {Number(post.comment_count) || 0} comments
      </button>
      <button className="action-button" disabled={busy === 'save'} onClick={async () => { setBusy('save'); await onToggleSave(post.id); setBusy('') }}>
        {saved ? '✓ Saved' : '＋ Save'}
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
  return <div className="empty-state"><strong>{title}</strong><p>{children}</p></div>
}

