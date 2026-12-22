import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useCommunityData, communityKeys } from './hooks/useCommunityData'
import { useAuth } from './contexts/AuthContext'
import { supabase } from './lib/supabase'
import { Avatar, PostCard, EmptyState } from './components/CommunityComponents'

const VIEWS = [
  { id: 'feed', label: 'Your feed', icon: '⌂' },
  { id: 'following', label: 'Following', icon: '♡' },
  { id: 'saved', label: 'Saved moments', icon: '▣' },
  { id: 'discover', label: 'Discover', icon: '⌕' },
]

function AuthScreen() {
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

export default function App() {
  const { user, profile, authReady, signOut } = useAuth()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const routeView = location.pathname.slice(1).split('/')[0] || 'feed'
  const [view, setView] = useState(routeView)
  const { data: communityData, isLoading: loading, error: queryError, refetch: loadView } = useCommunityData(user, view)
  const posts = communityData?.posts || []
  const people = communityData?.people || []
  const likedIds = new Set(communityData?.likedIds || [])
  const savedIds = new Set(communityData?.savedIds || [])
  const followingIds = new Set(communityData?.followingIds || [])
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (VIEWS.some(item => item.id === routeView)) {
      setView(routeView)
    } else {
      navigate('/feed', { replace: true })
    }
  }, [routeView, navigate])

  useEffect(() => {
    if (queryError) setError(queryError.message || 'Could not load this section.')
    else setError('')
  }, [queryError])

  function updateCachedCommunity(updater) {
    if (!user) return
    queryClient.setQueriesData({ queryKey: communityKeys.all(user.id) }, previous =>
      previous ? updater(previous) : previous)
  }

  function updateCachedPosts(updater) {
    updateCachedCommunity(previous => ({ ...previous, posts: updater(previous.posts || []) }))
  }

  async function handleSignOut() {
    try {
      await signOut()
    } catch (signOutError) {
      setError(signOutError.message || 'Could not sign out.')
    }
  }

  async function toggleLike(postId) {
    const wasLiked = likedIds.has(postId)
    try {
      const result = wasLiked
        ? await supabase.from('likes').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('likes').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
      updateCachedCommunity(previous => ({
        ...previous,
        likedIds: wasLiked ? previous.likedIds.filter(id => id !== postId) : [...previous.likedIds, postId],
        posts: previous.posts.map(post => post.id === postId
          ? { ...post, like_count: Math.max(0, (Number(post.like_count) || 0) + (wasLiked ? -1 : 1)) }
          : post),
      }))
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
      updateCachedCommunity(previous => ({
        ...previous,
        savedIds: wasSaved ? previous.savedIds.filter(id => id !== postId) : [...previous.savedIds, postId],
        posts: wasSaved && view === 'saved' ? previous.posts.filter(post => post.id !== postId) : previous.posts,
      }))
      await queryClient.invalidateQueries({ queryKey: communityKeys.view(user.id, 'saved') })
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
      updateCachedPosts(previous => previous.map(post => post.id === postId
        ? { ...post, boost_total: data.boost_total, boost_threshold: data.boost_threshold,
            image_unlocked_at: data.image_unlocked_at, owner_boosts_received: data.owner_boosts_received }
        : post))
    } catch (actionError) {
      setError(actionError.message || 'Could not boost this moment.')
    }
  }

  function updateCommentCount(postId, count) {
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, comment_count: count } : post))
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
      updateCachedCommunity(previous => ({
        ...previous,
        followingIds: wasFollowing ? previous.followingIds.filter(id => id !== memberId) : [...previous.followingIds, memberId],
      }))
      await queryClient.invalidateQueries({ queryKey: communityKeys.view(user.id, 'following') })
    } catch (followError) {
      setError(followError.message || 'Could not update follow.')
    }
  }

  if (!authReady) return <div className="boot-screen"><div className="brand">hot-noodles <span>🍜</span></div><p>Connecting…</p></div>
  if (!user) return <AuthScreen />

  const displayName = profile?.display_name || profile?.username || 'Member'

  return <div className="app">
    <header className="topbar">
      <div className="brand">hot-noodles <span>🍜</span></div>
      <div className="top-actions">
        <span className="top-name">{displayName}</span>
        <Avatar url={profile?.avatar_url} name={displayName} />
        <button className="button button-quiet" onClick={handleSignOut}>Sign out</button>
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
          {VIEWS.map(item => <button key={item.id} className={view === item.id ? 'nav-item active' : 'nav-item'} onClick={() => navigate(`/${item.id}`)}>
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
          <button className="button button-light" onClick={() => loadView()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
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
