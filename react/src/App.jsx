import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useCommunityData } from './hooks/useCommunityData'
import { useCommunityActions } from './hooks/useCommunityActions'
import { useAuth } from './contexts/AuthContext'
import { supabase } from './lib/supabase'
import AuthPage from './pages/AuthPage'
import { AppHeader, SidebarNavigation, VIEWS } from './components/AppNavigation'
import DiscoverPage from './pages/DiscoverPage'
import CommunityFeedPage from './pages/CommunityFeedPage'

export default function App() {
  const { user, profile, authReady, signOut } = useAuth()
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
  const { toggleLike, toggleSave, boostPost, toggleFollow } = useCommunityActions({ user, view, likedIds, savedIds, followingIds, setError })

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

  async function handleSignOut() {
    try {
      await signOut()
    } catch (signOutError) {
      setError(signOutError.message || 'Could not sign out.')
    }
  }

  function updateCommentCount(postId, count) {
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, comment_count: count } : post))
  }

  if (!authReady) return <div className="boot-screen"><div className="brand">hot-noodles <span>🍜</span></div><p>Connecting…</p></div>
  if (!user) return <AuthPage />

  const displayName = profile?.display_name || profile?.username || 'Member'

  return <div className="app">
    <AppHeader profile={profile} displayName={displayName} onSignOut={handleSignOut} />
    <div className="app-layout">
      <SidebarNavigation profile={profile} displayName={displayName} view={view} onNavigate={id => navigate(`/${id}`)} />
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
        {view === 'discover' ? <DiscoverPage people={people} followingIds={followingIds} search={search} onSearchChange={setSearch} onToggleFollow={toggleFollow} loading={loading} /> : <CommunityFeedPage view={view} posts={posts} userId={user.id} likedIds={likedIds} savedIds={savedIds} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} loading={loading} />}
        {loading && <p className="loading-note">Loading {VIEWS.find(item => item.id === view)?.label.toLowerCase()}…</p>}
      </main>
    </div>
  </div>
}
