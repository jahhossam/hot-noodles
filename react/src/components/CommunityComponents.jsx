import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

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


export function PostCard({ post, currentUserId, liked, saved, onToggleLike, onToggleSave, onBoost, onCommentCountChange }) {
  const [imageUrl, setImageUrl] = useState('')
  const [imageError, setImageError] = useState('')
  const [busy, setBusy] = useState('')
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [comments, setComments] = useState([])
  const [commentsLoading, setCommentsLoading] = useState(false)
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

  async function loadComments() {
    setCommentsLoading(true)
    setCommentStatus('')
    try {
      const { data, error } = await supabase.from('comments')
        .select('id,user_id,body,created_at')
        .eq('post_id', post.id)
        .order('created_at', { ascending: true })
        .limit(100)
      if (error) throw error
      const rows = data || []
      const ids = [...new Set(rows.map(row => row.user_id))]
      let profiles = []
      if (ids.length) {
        const result = await supabase.from('profiles').select('id,display_name,username,avatar_url').in('id', ids)
        if (result.error) throw result.error
        profiles = result.data || []
      }
      const byId = new Map(profiles.map(person => [person.id, person]))
      setComments(rows.map(row => ({ ...row, profile: byId.get(row.user_id) || {} })))
      onCommentCountChange(post.id, rows.length)
    } catch (error) {
      setCommentStatus(error.message || 'Could not load comments.')
    } finally {
      setCommentsLoading(false)
    }
  }

  async function submitComment(event) {
    event.preventDefault()
    const body = commentBody.trim()
    if (!body) return
    setBusy('comment')
    setCommentStatus('Sending…')
    try {
      const { error } = await supabase.from('comments').insert({ post_id: post.id, user_id: currentUserId, body })
      if (error) throw error
      setCommentBody('')
      await loadComments()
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
      const { error } = await supabase.from('comments').delete().eq('id', commentId).eq('user_id', currentUserId)
      if (error) throw error
      await loadComments()
    } catch (error) {
      setCommentStatus(error.message || 'Could not delete comment.')
    } finally {
      setBusy('')
    }
  }

  const progress = unlocked ? 100 : Math.min(100, Math.round((total / target) * 100))

  return <article className="post-card">
    <header className="post-header">
      <Avatar url={post.avatar_url} name={ownerName} />
      <div className="post-owner">
        <strong>{ownerName}</strong>
        <span>{post.username ? `@${post.username} · ` : ''}{post.published_at ? new Date(post.published_at).toLocaleDateString() : 'Shared moment'}</span>
      </div>
      {post.owner_id === currentUserId && <span className="you-tag">You</span>}
    </header>
    <div className={`post-media ${locked ? 'post-locked' : ''}`}>
      {locked ? <div className="locked-content">
        <span className="lock-symbol">⌑</span>
        <strong>Locked moment</strong>
        <span>{total} / {target} boosts to unlock</span>
      </div> : imageUrl ? <img className="post-image" src={imageUrl} alt="Shared moment" /> :
        <div className="media-message">{imageError || 'Loading moment…'}</div>}
    </div>
    {post.caption && <p className="post-caption">{post.caption}</p>}
    {post.visibility === 'locked' && <div className="boost-progress">
      <div className="progress-top">
        <strong>{unlocked ? 'Moment unlocked' : post.owner_id === currentUserId ? 'Your moment’s boost progress' : 'Help unlock this moment'}</strong>
        <span>{total} / {target}</span>
      </div>
      <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
      <p>{unlocked ? 'The image is unlocked for everyone.' : `${Math.max(0, target - total)} more boosts needed to unlock.`}</p>
    </div>}
    <div className="post-actions">
      <button className="action-button boost-button" disabled={busy === 'boost'} onClick={async () => { setBusy('boost'); await onBoost(post.id); setBusy('') }}>
        {busy === 'boost' ? 'Boosting…' : '⚡ Boost'} <span>{total}</span>
      </button>
      <button className={liked ? 'action-button liked' : 'action-button'} disabled={busy === 'like'} onClick={async () => { setBusy('like'); await onToggleLike(post.id); setBusy('') }}>
        {liked ? '♥' : '♡'} {Number(post.like_count) || 0}
      </button>
      <button className="action-button" onClick={() => { const next = !commentsOpen; setCommentsOpen(next); if (next) loadComments() }}>
        ◌ {Number(post.comment_count) || 0} comments
      </button>
      <button className="action-button" disabled={busy === 'save'} onClick={async () => { setBusy('save'); await onToggleSave(post.id); setBusy('') }}>
        {saved ? '✓ Saved' : '＋ Save'}
      </button>
    </div>
    {commentsOpen && <section className="comments-panel">
      <div className="comment-list">
        {commentsLoading && <p className="comment-status">Loading comments…</p>}
        {!commentsLoading && comments.length === 0 && <p className="comment-status">No comments yet. Start the conversation.</p>}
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

