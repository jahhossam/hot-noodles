import { useCallback, useEffect, useState } from 'react'
import { supabase } from './lib/supabase'

const VIEWS = [
  { id: 'feed', label: 'Your feed', icon: '⌂' },
  { id: 'following', label: 'Following', icon: '♡' },
  { id: 'saved', label: 'Saved moments', icon: '▣' },
  { id: 'discover', label: 'Discover', icon: '⌕' },
]

function Avatar({ url, name = 'Member', large = false }) {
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

function AuthScreen({ onSignedIn }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setStatus('Signing in…')
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      if (error) throw error
      onSignedIn(data.user)
    } catch (error) {
      setStatus(error.message || 'Sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="auth-screen">
    <section className="auth-card">
      <div className="brand">hot-noodles <span>🍜</span></div>
      <p className="eyebrow auth-eyebrow">A MORE PERSONAL PLACE</p>
      <h1>Your moments, your people.</h1>
      <p className="muted">Sign in to continue to Hot-noodles.</p>
      <form onSubmit={submit} className="auth-form">
        <label htmlFor="email">EMAIL</label>
        <input id="email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required />
        <label htmlFor="password">PASSWORD</label>
        <input id="password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
        <button className="button button-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="status" role="status">{status}</p>
      </form>
    </section>
  </main>
}

function PostCard({ post, currentUserId, liked, saved, onToggleLike, onToggleSave, onBoost, onCommentCountChange }) {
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
function EmptyState({ title, children }) {
  return <div className="empty-state"><strong>{title}</strong><p>{children}</p></div>
}

export default function App() {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const [view, setView] = useState('feed')
  const [posts, setPosts] = useState([])
  const [likedIds, setLikedIds] = useState(new Set())
  const [savedIds, setSavedIds] = useState(new Set())
  const [people, setPeople] = useState([])
  const [followingIds, setFollowingIds] = useState(new Set())
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadProfile = useCallback(async activeUser => {
    const { data, error: queryError } = await supabase.from('profiles').select('*').eq('id', activeUser.id).maybeSingle()
    if (queryError) throw queryError
    setProfile(data)
  }, [])

  useEffect(() => {
    let alive = true
    supabase.auth.getSession().then(async ({ data, error: sessionError }) => {
      if (!alive) return
      if (sessionError) setError(sessionError.message)
      const activeUser = data.session?.user || null
      setUser(activeUser)
      if (activeUser) {
        try { await loadProfile(activeUser) } catch (loadError) { setError(loadError.message) }
      }
      if (alive) setAuthReady(true)
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      const activeUser = session?.user || null
      setUser(activeUser)
      if (!activeUser) {
        setProfile(null)
        setPosts([])
      } else {
        window.setTimeout(() => {
          if (alive) loadProfile(activeUser).catch(loadError => setError(loadError.message))
        }, 0)
      }
    })
    return () => {
      alive = false
      listener.subscription.unsubscribe()
    }
  }, [loadProfile])

  const loadView = useCallback(async () => {
    if (!user) return
    setLoading(true)
    setError('')
    try {
      if (view === 'discover') {
        const [{ data: members, error: peopleError }, { data: links, error: linksError }] = await Promise.all([
          supabase.from('profiles').select('id,username,display_name,bio,avatar_url').neq('id', user.id).order('created_at', { ascending: false }).limit(60),
          supabase.from('follows').select('followed_id').eq('follower_id', user.id),
        ])
        if (peopleError) throw peopleError
        if (linksError) throw linksError
        setPeople(members || [])
        setFollowingIds(new Set((links || []).map(link => link.followed_id)))
        setPosts([])
      } else {
        let rows = []
        if (view === 'saved') {
          const { data: marks, error: marksError } = await supabase.from('bookmarks').select('post_id,created_at').eq('user_id', user.id).order('created_at', { ascending: false })
          if (marksError) throw marksError
          const ids = (marks || []).map(mark => mark.post_id)
          if (ids.length) {
            const { data, error: feedError } = await supabase.from('post_feed').select('*').in('id', ids)
            if (feedError) throw feedError
            const byId = new Map((data || []).map(post => [post.id, post]))
            rows = ids.map(id => byId.get(id)).filter(Boolean)
          }
        } else if (view === 'following') {
          const { data: links, error: linksError } = await supabase.from('follows').select('followed_id').eq('follower_id', user.id)
          if (linksError) throw linksError
          const ids = (links || []).map(link => link.followed_id)
          if (ids.length) {
            const { data, error: feedError } = await supabase.from('post_feed').select('*').in('owner_id', ids).order('published_at', { ascending: false }).limit(30)
            if (feedError) throw feedError
            rows = data || []
          }
        } else {
          const { data, error: feedError } = await supabase.from('post_feed').select('*').order('published_at', { ascending: false }).limit(30)
          if (feedError) throw feedError
          rows = data || []
        }
        setPosts(rows)
        const [{ data: likes, error: likesError }, { data: marks, error: marksError }] = await Promise.all([
          supabase.from('likes').select('post_id').eq('user_id', user.id),
          supabase.from('bookmarks').select('post_id').eq('user_id', user.id),
        ])
        if (likesError) throw likesError
        if (marksError) throw marksError
        setLikedIds(new Set((likes || []).map(row => row.post_id)))
        setSavedIds(new Set((marks || []).map(row => row.post_id)))
      }
    } catch (loadError) {
      setError(loadError.message || 'Could not load this section.')
    } finally {
      setLoading(false)
    }
  }, [user, view])

  useEffect(() => {
    if (user) loadView()
  }, [user, loadView])

  async function signOut() {
    const { error: signOutError } = await supabase.auth.signOut()
    if (signOutError) setError(signOutError.message)
  }

  async function toggleLike(postId) {
    const wasLiked = likedIds.has(postId)
    try {
      const result = wasLiked
        ? await supabase.from('likes').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('likes').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
      setLikedIds(previous => {
        const next = new Set(previous)
        if (wasLiked) next.delete(postId)
        else next.add(postId)
        return next
      })
      setPosts(previous => previous.map(post => post.id === postId
        ? { ...post, like_count: Math.max(0, (Number(post.like_count) || 0) + (wasLiked ? -1 : 1)) }
        : post))
    } catch (actionError) {
      setError(actionError.message || 'Could not update like.')
    }
  }

  async function toggleSave(postId) {
    const wasSaved = savedIds.has(postId)
    try {
      const result = wasSaved
        ? await supabase.from('bookmarks').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('bookmarks').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
      setSavedIds(previous => {
        const next = new Set(previous)
        if (wasSaved) next.delete(postId)
        else next.add(postId)
        return next
      })
      if (wasSaved && view === 'saved') setPosts(previous => previous.filter(post => post.id !== postId))
    } catch (actionError) {
      setError(actionError.message || 'Could not update saved moments.')
    }
  }

  async function boostPost(postId) {
    try {
      const { data, error: boostError } = await supabase.rpc('boost_post', {
        p_post_id: postId,
        p_idempotency_key: crypto.randomUUID(),
      })
      if (boostError) throw boostError
      setPosts(previous => previous.map(post => post.id === postId
        ? {
            ...post,
            boost_total: data.boost_total,
            boost_threshold: data.boost_threshold,
            image_unlocked_at: data.image_unlocked_at,
            owner_boosts_received: data.owner_boosts_received,
          }
        : post))
    } catch (actionError) {
      setError(actionError.message || 'Could not boost this moment.')
    }
  }

  function updateCommentCount(postId, count) {
    setPosts(previous => previous.map(post => post.id === postId ? { ...post, comment_count: count } : post))
  }

  async function toggleFollow(memberId) {
    const wasFollowing = followingIds.has(memberId)
    try {
      if (wasFollowing) {
        const { error: removeError } = await supabase.from('follows').delete().eq('follower_id', user.id).eq('followed_id', memberId)
        if (removeError) throw removeError
      } else {
        const { error: addError } = await supabase.from('follows').insert({ follower_id: user.id, followed_id: memberId })
        if (addError) throw addError
      }
      setFollowingIds(previous => {
        const next = new Set(previous)
        if (wasFollowing) next.delete(memberId)
        else next.add(memberId)
        return next
      })
    } catch (followError) {
      setError(followError.message || 'Could not update follow.')
    }
  }

  if (!authReady) return <div className="boot-screen"><div className="brand">hot-noodles <span>🍜</span></div><p>Connecting…</p></div>
  if (!user) return <AuthScreen onSignedIn={setUser} />

  const displayName = profile?.display_name || profile?.username || 'Member'

  return <div className="app">
    <header className="topbar">
      <div className="brand">hot-noodles <span>🍜</span></div>
      <div className="top-actions">
        <span className="top-name">{displayName}</span>
        <Avatar url={profile?.avatar_url} name={displayName} />
        <button className="button button-quiet" onClick={signOut}>Sign out</button>
      </div>
    </header>
    <div className="app-layout">
      <aside className="sidebar">
        <div className="side-profile">
          <Avatar url={profile?.avatar_url} name={displayName} large />
          <strong>{displayName}</strong>
          <span>{profile?.username ? `@${profile.username}` : 'Hot-noodles member'}</span>
        </div>
        <nav className="nav-list" aria-label="Main navigation">
          {VIEWS.map(item => <button key={item.id} className={view === item.id ? 'nav-item active' : 'nav-item'} onClick={() => setView(item.id)}>
            <span className="nav-icon">{item.icon}</span>{item.label}
          </button>)}
        </nav>
        <p className="sidebar-note">A more personal place for your moments.</p>
      </aside>
      <main className="main-content">
        <section className="welcome">
          <span className="eyebrow">HOT-NOODLES COMMUNITY</span>
          <h1>{view === 'discover' ? 'Find your people.' : view === 'following' ? 'Your circle.' : view === 'saved' ? 'Keep the moments.' : 'A little more personal.'}</h1>
          <p>Share the moments that make life yours.</p>
        </section>
        <div className="section-heading">
          <div>
            <h2>{VIEWS.find(item => item.id === view)?.label}</h2>
            <p>{view === 'following' ? 'Moments from people you follow' : view === 'saved' ? 'Your bookmarked moments' : view === 'discover' ? 'Search and follow members' : 'Fresh moments from the community'}</p>
          </div>
          <button className="button button-light" onClick={loadView} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
        </div>
        {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss">×</button></div>}
        {view === 'discover' ? <section className="discover-section">
          <input className="search-input" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by name or username…" />
          {people.filter(person => `${person.display_name || ''} ${person.username || ''}`.toLowerCase().includes(search.toLowerCase())).map(person => {
            const name = person.display_name || person.username || 'Member'
            const following = followingIds.has(person.id)
            return <article className="person-card" key={person.id}>
              <Avatar url={person.avatar_url} name={name} />
              <div className="person-info"><strong>{name}</strong><span>{person.username ? `@${person.username}` : 'Hot-noodles member'}</span>{person.bio && <p>{person.bio}</p>}</div>
              <button className={following ? 'button button-light' : 'button button-primary'} onClick={() => toggleFollow(person.id)}>{following ? 'Following' : 'Follow'}</button>
            </article>
          })}
          {!loading && people.length === 0 && <EmptyState title="No members to show yet">New members will appear here.</EmptyState>}
        </section> : <section className="post-list">
          {posts.map(post => <PostCard key={post.id} post={post} currentUserId={user.id} liked={likedIds.has(post.id)} saved={savedIds.has(post.id)} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} />)}
          {!loading && posts.length === 0 && <EmptyState title={view === 'saved' ? 'Nothing saved yet.' : view === 'following' ? 'Your network starts here.' : 'Your feed starts here.'}>{view === 'saved' ? 'Saved moments will appear here.' : view === 'following' ? 'Follow members to see their moments here.' : 'When members share moments, they will appear here.'}</EmptyState>}
        </section>}
        {loading && <p className="loading-note">Loading {VIEWS.find(item => item.id === view)?.label.toLowerCase()}…</p>}
      </main>
    </div>
  </div>
}
