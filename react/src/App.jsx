import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useCommunityData } from './hooks/useCommunityData'
import { useCommunityActions } from './hooks/useCommunityActions'
import { useCommunityRealtime } from './hooks/useCommunityRealtime'
import { useAuth } from './contexts/AuthContext'
import { supabase } from './lib/supabase'
import AuthPage from './pages/AuthPage'
import { AppHeader, SidebarNavigation, CommunitySectionHeader, ErrorBanner, VIEWS } from './components/AppNavigation'
import DiscoverPage from './pages/DiscoverPage'
import CommunityFeedPage from './pages/CommunityFeedPage'
import MemberProfileModal from './components/MemberProfileModal'
import PostComposerModal from './components/PostComposerModal'
import ProfileSettingsModal from './components/ProfileSettingsModal'

export default function App() {
  const { user, profile, authReady, signOut } = useAuth()
  useCommunityRealtime(user)
  const location = useLocation()
  const navigate = useNavigate()
  const routeView = location.pathname.slice(1).split('/')[0] || 'feed'
  const [view, setView] = useState(routeView)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const { data: communityData, isLoading: loading, error: queryError, refetch: loadView, fetchNextPage, hasNextPage, isFetchingNextPage } = useCommunityData(user, view, debouncedSearch)
  const pages = communityData?.pages || []
  const posts = pages.flatMap(page => page.posts || [])
  const people = pages.flatMap(page => page.people || [])
  const likedIds = new Set(pages.flatMap(page => page.likedIds || []))
  const savedIds = new Set(pages.flatMap(page => page.savedIds || []))
  const followingIds = new Set(pages.flatMap(page => page.followingIds || []))
  const [selectedProfileId, setSelectedProfileId] = useState(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false)
  const [error, setError] = useState('')
  const { toggleLike, toggleSave, boostPost, toggleFollow, editCaption, editBoostTarget, deletePost, updateCommentCount } = useCommunityActions({ user, view, likedIds, savedIds, followingIds, setError })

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

  if (!authReady) return <div className="boot-screen"><div className="brand">hot-noodles <span>🍜</span></div><p>Connecting…</p></div>
  if (!user) return <AuthPage />

  const displayName = profile?.display_name || profile?.username || 'Member'

  return <div className="app">
    <AppHeader profile={profile} displayName={displayName} userId={user.id} onSignOut={handleSignOut} onCreatePost={() => setComposerOpen(true)} onEditProfile={() => setProfileSettingsOpen(true)} onOpenProfile={setSelectedProfileId} />
    <div className="app-layout">
      <SidebarNavigation profile={profile} displayName={displayName} view={view} onNavigate={id => navigate(`/${id}`)} />
      <main className="main-content">
        <CommunitySectionHeader view={view} loading={loading} onRefresh={() => loadView()} />
        <ErrorBanner message={error} onDismiss={() => setError('')} />
        {view === 'discover' ? <DiscoverPage people={people} followingIds={followingIds} search={search} onSearchChange={setSearch} onToggleFollow={toggleFollow} onOpenProfile={setSelectedProfileId} loading={loading} hasNextPage={hasNextPage} loadingMore={isFetchingNextPage} onLoadMore={() => fetchNextPage()} /> : <CommunityFeedPage view={view} posts={posts} userId={user.id} likedIds={likedIds} savedIds={savedIds} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} onOpenProfile={setSelectedProfileId} onEditCaption={editCaption} onEditBoostTarget={editBoostTarget} onDeletePost={deletePost} loading={loading} hasNextPage={hasNextPage} loadingMore={isFetchingNextPage} onLoadMore={() => fetchNextPage()} />}
        {loading && <p className="loading-note">Loading {VIEWS.find(item => item.id === view)?.label.toLowerCase()}…</p>}
      </main>
    </div>
    {selectedProfileId && <MemberProfileModal memberId={selectedProfileId} viewerId={user.id} onClose={() => setSelectedProfileId(null)} />}
    {composerOpen && <PostComposerModal userId={user.id} onClose={() => setComposerOpen(false)} />}
    {profileSettingsOpen && <ProfileSettingsModal onClose={() => setProfileSettingsOpen(false)} />}
  </div>
}
