import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useCommunityData } from './hooks/useCommunityData'
import { useCommunityActions } from './hooks/useCommunityActions'
import { useMediaCleanupQueue } from './hooks/useMediaCleanupQueue'
import { useCommunityRealtime } from './hooks/useCommunityRealtime'
import { useAuth } from './contexts/AuthContext'
import AuthPage from './pages/AuthPage'
import PasswordRecoveryPage from './pages/PasswordRecoveryPage'
import { AppHeader, SidebarNavigation, MobileNavigation, CommunitySectionHeader, ErrorBanner, VIEWS } from './components/AppNavigation'
import DiscoverPage from './pages/DiscoverPage'
import CommunityFeedPage from './pages/CommunityFeedPage'
import MemberProfileModal from './components/MemberProfileModal'
import PostComposerModal from './components/PostComposerModal'
import ProfileSettingsModal from './components/ProfileSettingsModal'
import SettingsPage from './pages/SettingsPage'
import ViewOnceRail from './components/ViewOnceRail'
import ViewOnceViewer from './components/ViewOnceViewer'
import ViewOnceManager from './components/ViewOnceManager'
import ModerationPage from './pages/ModerationPage'\nimport CreatorLibraryPage from './pages/CreatorLibraryPage'

export default function App() {
  const { user, profile, authReady, recoveryMode, clearRecoveryMode, signOut } = useAuth()
  useCommunityRealtime(user)
  const { enqueueMediaCleanup } = useMediaCleanupQueue(user?.id)
  const location = useLocation()
  const navigate = useNavigate()
  const routeParts = location.pathname.split('/').filter(Boolean)
  const routeView = routeParts[0] || 'feed'
  const profileRouteId = routeView === 'profile' ? routeParts[1] : null
  const profileOriginPath = profileRouteId ? location.state?.from || '/feed' : null
  const originView = profileOriginPath ? profileOriginPath.split('/').filter(Boolean)[0] : routeView
  const isSettingsRoute = routeView === 'settings'
  const isModerationRoute = routeView === 'moderation'\n  const isLibraryRoute = routeView === 'library'\n  const libraryCreatorId = isLibraryRoute ? routeParts[1] || user?.id : null
  const view = VIEWS.some(item => item.id === originView) ? originView : 'feed'
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const touchStart = useRef(null)
  const [swipeDirection, setSwipeDirection] = useState('')
  const [freshnessNotice, setFreshnessNotice] = useState(false)
  const [viewOnceViewer, setViewOnceViewer] = useState(null)
  const [viewOnceManager, setViewOnceManager] = useState(null)
  const [viewOnceRefreshKey, setViewOnceRefreshKey] = useState(0)
  const handleViewOnceError = useCallback(message => setError(message), [])
  const refreshViewOnce = useCallback(() => setViewOnceRefreshKey(value => value + 1), [])
  const closeViewOnceViewer = useCallback(() => setViewOnceViewer(null), [])
  const lastFreshnessCheck = useRef(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const {
    data: communityData,
    isLoading: loading,
    error: queryError,
    refreshFirstPage,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useCommunityData(isSettingsRoute || isModerationRoute || isLibraryRoute ? null : user, view, debouncedSearch)

  const handleLoadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage()
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError])

  const handleRefreshCommunity = useCallback(async () => {
    if (isSettingsRoute) return
    try {
      await refreshFirstPage()
      setFreshnessNotice(false)
      lastFreshnessCheck.current = Date.now()
    } catch (refreshError) {
      setError(refreshError.message || 'Could not refresh the latest posts.')
    }
  }, [refreshFirstPage, isSettingsRoute])

  useEffect(() => {
    if (!user || isSettingsRoute) return undefined
    function handleVisibilityChange() {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastFreshnessCheck.current < 60_000) return
      lastFreshnessCheck.current = Date.now()
      const main = document.querySelector('.hn-main-content')
      const nearTop = window.scrollY < 2 && (!main || main.scrollTop < 2)
      if (nearTop) void handleRefreshCommunity()
      else setFreshnessNotice(true)
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [user, isSettingsRoute, handleRefreshCommunity])

  const handleRetryLoadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage({ cancelRefetch: false })
  }, [fetchNextPage, hasNextPage, isFetchingNextPage])

  const pages = communityData?.pages || []
  const posts = useMemo(() => Array.from(new Map(pages.flatMap(page => page.posts || []).map(post => [post.id, post])).values()), [pages])
  const people = useMemo(() => Array.from(new Map(pages.flatMap(page => page.people || []).map(person => [person.id, person])).values()), [pages])
  const likedIds = useMemo(() => new Set(pages.flatMap(page => page.likedIds || [])), [pages])
  const savedIds = useMemo(() => new Set(pages.flatMap(page => page.savedIds || [])), [pages])
  const followingIds = useMemo(() => new Set(pages.flatMap(page => page.followingIds || [])), [pages])
  const [composerOpen, setComposerOpen] = useState(false)
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false)
  const [error, setError] = useState('')
  const { toggleLike, toggleSave, boostPost, toggleFollow, editCaption, editBoostTarget, deletePost, updateCommentCount } = useCommunityActions({
    user, view, likedIds, savedIds, followingIds, setError, enqueueMediaCleanup,
  })

  useEffect(() => {
    if (!profileRouteId) return undefined
    function handleProfileEscape(event) {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"], .notification-panel')) return
      event.preventDefault()
      navigate(location.state?.from || `/${view}`, { replace: true })
    }
    document.addEventListener('keydown', handleProfileEscape)
    return () => document.removeEventListener('keydown', handleProfileEscape)
  }, [profileRouteId, location.state, view, navigate])

  useEffect(() => {
    if (!VIEWS.some(item => item.id === routeView) && routeView !== 'settings' && routeView !== 'moderation' && routeView !== 'library' && !(routeView === 'profile' && profileRouteId)) {
      navigate('/feed', { replace: true })
    }
  }, [routeView, profileRouteId, navigate])

  function handlePageTouchStart(event) {
    const activeRoute = window.location.hash.slice(1).split('/').filter(Boolean)[0] || 'feed'
    if (event.touches.length !== 1 || window.matchMedia('(min-width: 701px)').matches || activeRoute === 'profile' || document.querySelector('[role="dialog"], .notification-panel')) return
    const target = event.target
    if (target.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="dialog"], [data-no-page-swipe], .post-media, .comments-panel, .post-owner-menu, .photo-viewer, .notification-center, .notification-panel, .hn-mobile-nav, img')) return
    const touch = event.touches[0]
    touchStart.current = { x: touch.clientX, y: touch.clientY, time: Date.now() }
  }

  function handlePageTouchEnd(event) {
    if (!touchStart.current) return
    const start = touchStart.current
    touchStart.current = null
    if (event.changedTouches.length !== 1 || event.defaultPrevented) return
    const endTarget = event.target
    if (endTarget.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="dialog"], [data-no-page-swipe], .post-media, .comments-panel, .post-owner-menu, .photo-viewer, .notification-center, .notification-panel, .hn-mobile-nav, img')) return
    const activeRoute = window.location.hash.slice(1).split('/').filter(Boolean)[0] || 'feed'
    if (window.matchMedia('(min-width: 701px)').matches || activeRoute === 'profile' || document.querySelector('[role="dialog"], .notification-panel')) return
    const touch = event.changedTouches[0]
    const deltaX = touch.clientX - start.x
    const deltaY = touch.clientY - start.y
    if (Math.abs(deltaX) < 72 || Math.abs(deltaX) < Math.abs(deltaY) * 1.35 || Date.now() - start.time > 800) return
    const currentIndex = VIEWS.findIndex(item => item.id === activeRoute)
    const nextIndex = Math.max(0, Math.min(VIEWS.length - 1, currentIndex + (deltaX < 0 ? 1 : -1)))
    if (nextIndex === currentIndex) return
    setSwipeDirection(deltaX < 0 ? 'next' : 'previous')
    navigate(`/${VIEWS[nextIndex].id}`)
  }

  useEffect(() => {
    if (!swipeDirection) return
    const timer = window.setTimeout(() => setSwipeDirection(''), 220)
    return () => window.clearTimeout(timer)
  }, [view, swipeDirection])

  useEffect(() => {
    if (queryError) setError(queryError.message || 'Could not load this section.')
    else setError('')
  }, [queryError])

  function handleNavigate(viewId) {
    const path = `/${viewId}`
    if (location.pathname !== path) navigate(path)
  }

  const handleOpenProfile = useCallback((id) => {
    const profilePath = `/profile/${id}`
    if (location.pathname === profilePath) return
    const from = location.pathname.startsWith('/profile/')
      ? location.state?.from || '/feed'
      : location.pathname
    navigate(profilePath, { state: { from } })
  }, [location.pathname, location.state, navigate])

  async function handleSignOut() {
    try {
      await signOut()
      setComposerOpen(false)
      setProfileSettingsOpen(false)
      setViewOnceViewer(null)
      setViewOnceManager(null)
      setSearch('')
      setDebouncedSearch('')
      navigate('/feed', { replace: true })
    } catch (signOutError) {
      setError(signOutError.message || 'Could not sign out.')
    }
  }

  if (recoveryMode) return <PasswordRecoveryPage onComplete={clearRecoveryMode} />
  if (!authReady) return <div className="boot-screen"><div className="brand">hot-noodles <span>🍜</span></div><p>Connecting…</p></div>
  if (!user) return <AuthPage />

  const displayName = profile?.display_name || profile?.username || 'Member'

  return <div className="hn-app-shell">
    <AppHeader profile={profile} displayName={displayName} userId={user.id} onSignOut={handleSignOut} onNavigateHome={() => handleNavigate('feed')} onCreatePost={() => setComposerOpen(true)} onEditProfile={() => setProfileSettingsOpen(true)} onOpenProfile={handleOpenProfile} onOpenSettings={() => handleNavigate('settings')} />
    {!isSettingsRoute && !isModerationRoute && !isLibraryRoute && !profileRouteId && <ViewOnceRail
      userId={user.id}
      profile={profile}
      refreshKey={viewOnceRefreshKey}
      onOpenViewer={setViewOnceViewer}
      onOpenManager={setViewOnceManager}
      onError={handleViewOnceError}
    />}
    <div className="hn-app-frame">
      <SidebarNavigation profile={profile} displayName={displayName} view={isSettingsRoute ? 'settings' : isLibraryRoute ? 'library' : view} onNavigate={handleNavigate} onOpenProfile={() => handleOpenProfile(user.id)} />
      <main className={`hn-main-content hn-swipe-page hn-swipe-${swipeDirection}`} onTouchStart={handlePageTouchStart} onTouchEnd={handlePageTouchEnd} onTouchCancel={() => { touchStart.current = null }}>
        {profileRouteId
          ? <MemberProfileModal memberId={profileRouteId} viewerId={user.id} onOpenProfile={handleOpenProfile} onClose={() => navigate(location.state?.from || `/${view}`, { replace: true })} />
          : isSettingsRoute
            ? <SettingsPage profile={profile} displayName={displayName} onEditProfile={() => setProfileSettingsOpen(true)} onSignOut={handleSignOut} />
            : isModerationRoute
              ? <ModerationPage />
              : isLibraryRoute
                ? <CreatorLibraryPage creatorId={libraryCreatorId} viewerId={user.id} />
                : <>
                {freshnessNotice && <div className="hn-freshness-notice"><span>New activity may be available.</span><button type="button" onClick={handleRefreshCommunity}>Refresh feed</button></div>}
                <CommunitySectionHeader view={view} loading={loading} onRefresh={handleRefreshCommunity} />
                <ErrorBanner message={error} onDismiss={() => setError('')} />
                {view === 'discover'
                  ? <DiscoverPage people={people} posts={posts} followingIds={followingIds} search={search} onSearchChange={setSearch} onToggleFollow={toggleFollow} onOpenProfile={handleOpenProfile} userId={user.id} likedIds={likedIds} savedIds={savedIds} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} onEditCaption={editCaption} onEditBoostTarget={editBoostTarget} onDeletePost={deletePost} loading={loading} hasNextPage={hasNextPage} loadingMore={isFetchingNextPage} loadMoreError={isFetchNextPageError} onLoadMore={handleLoadMore} onRetryLoadMore={handleRetryLoadMore} />
                  : <CommunityFeedPage view={view} posts={posts} userId={user.id} likedIds={likedIds} savedIds={savedIds} onToggleLike={toggleLike} onToggleSave={toggleSave} onBoost={boostPost} onCommentCountChange={updateCommentCount} onOpenProfile={handleOpenProfile} onEditCaption={editCaption} onEditBoostTarget={editBoostTarget} onDeletePost={deletePost} loading={loading} hasNextPage={hasNextPage} loadingMore={isFetchingNextPage} onLoadMore={handleLoadMore} onRetryLoadMore={handleRetryLoadMore} />}
                {loading && <p className="loading-note">Loading {VIEWS.find(item => item.id === view)?.label.toLowerCase()}…</p>}
              </>}
      </main>
      <MobileNavigation view={isSettingsRoute ? 'settings' : isLibraryRoute ? 'library' : view} onNavigate={handleNavigate} onCreatePost={() => setComposerOpen(true)} />
    </div>
    {composerOpen && <PostComposerModal userId={user.id} onClose={() => setComposerOpen(false)} />}
    {profileSettingsOpen && <ProfileSettingsModal onClose={() => setProfileSettingsOpen(false)} />}
    {viewOnceViewer && <ViewOnceViewer status={viewOnceViewer} onClose={closeViewOnceViewer} onRefresh={refreshViewOnce} />}
    {viewOnceManager && <ViewOnceManager status={viewOnceManager} onClose={() => setViewOnceManager(null)} onRefresh={refreshViewOnce} />}
  </div>
}
