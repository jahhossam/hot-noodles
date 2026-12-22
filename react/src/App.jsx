import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useCommunityData } from './hooks/useCommunityData'
import { useCommunityActions } from './hooks/useCommunityActions'
import { useCommunityRealtime } from './hooks/useCommunityRealtime'
import { useAuth } from './contexts/AuthContext'
import { supabase } from './lib/supabase'
import AuthPage from './pages/AuthPage'
import { AppHeader, SidebarNavigation, MobileNavigation, CommunitySectionHeader, ErrorBanner, VIEWS } from './components/AppNavigation'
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
  const routeParts = location.pathname.split('/').filter(Boolean)
  const routeView = routeParts[0] || 'feed'
  const profileRouteId = routeView === 'profile' ? routeParts[1] : null
  const [view, setView] = useState(VIEWS.some(item => item.id === routeView) ? routeView : 'feed')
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
  const [composerOpen, setComposerOpen] = useState(false)
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false)
  const [error, setError] = useState('')
  const { toggleLike, toggleSave, boostPost, toggleFollow, editCaption, editBoostTarget, deletePost, updateCommentCount } = useCommunityActions({ user, view, likedIds, savedIds, followingIds, setError })

  useEffect(() => {
    if (VIEWS.some(item => item.id === routeView)) {
      setView(routeView)
    } else if (routeView === 'profile' && profileRouteId) {
      setView('feed')
    } else {
      navigate('/feed', { replace: true })
    }
  }, [routeView, profileRouteId, navigate])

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

  return <div className="hn-app-shell">
    <AppHeader profile={profile} displayName={displayName} userId={user.id} onSignOut={handleSignOut} onCreatePost={() => setComposerOpen(true)} onEditProfile={() => setProfileSettingsOpen(true)} onOpenProfile={id => navigate(`/profile/${id}`)} />
    <div className="hn-app-frame">
      <SidebarNavigation profile={profile} displayName={displayName} view={view} onNavigate={id => navigate(`/${id}`)} onOpenProfile={() => navigate(`/profile/${user.id}`)} />
      <main className="hn-main-content">
        {profileRouteId ? <MemberProfileModal memberId={profileRouteId} viewerId={user.id} onClose={() => navigate('/feed')} /> : <>
        <CommunitySectionHeader view={view} loading={loading} onRefresh={() => loadView()} />
        <ErrorBanner message={error} onDismiss={() => setError('')} />
        {view === 'discover' ? <DiscoverPage people={people} posts={posts} followingIds={followingIds} search={search} onSearchChange={setSearch} onToggleFollow={toggleFollow} onOpenProfile={id => navigate(`/profile/${id}`)} userId={user.id} likedIds={likedIds} savedIds={savedIds} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} onEditCaption={editCaption} onEditBoostTarget={editBoostTarget} onDeletePost={deletePost} loading={loading} hasNextPage={hasNextPage} loadingMore={isFetchingNextPage} onLoadMore={() => fetchNextPage()} /> : <CommunityFeedPage view={view} posts={posts} userId={user.id} likedIds={likedIds} savedIds={savedIds} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} onOpenProfile={id => navigate(`/profile/${id}`)} onEditCaption={editCaption} onEditBoostTarget={editBoostTarget} onDeletePost={deletePost} loading={loading} hasNextPage={hasNextPage} loadingMore={isFetchingNextPage} onLoadMore={() => fetchNextPage()} />}
        {loading && <p className="loading-note">Loading {VIEWS.find(item => item.id === view)?.label.toLowerCase()}…</p>}
        </>}
      </main>
      <MobileNavigation view={view} onNavigate={id => navigate(`/${id}`)} onCreatePost={() => setComposerOpen(true)} />
    </div>
    {composerOpen && <PostComposerModal userId={user.id} onClose={() => setComposerOpen(false)} />}
    {profileSettingsOpen && <ProfileSettingsModal onClose={() => setProfileSettingsOpen(false)} />}
  </div>
}
