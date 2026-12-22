import { Avatar } from './CommunityComponents'

export const VIEWS = [
  { id: 'feed', label: 'Your feed', icon: '⌂' },
  { id: 'following', label: 'Following', icon: '♡' },
  { id: 'saved', label: 'Saved moments', icon: '▣' },
  { id: 'discover', label: 'Discover', icon: '⌕' },
]

export function AppHeader({ profile, displayName, onSignOut, onCreatePost, onEditProfile }) {
  return <header className="topbar">
    <div className="brand">hot-noodles <span>🍜</span></div>
    <div className="top-actions">
      <button className="button button-light edit-profile-button" onClick={onEditProfile}>Edit profile</button>
      <button className="button button-primary create-post-button" onClick={onCreatePost}>＋ Create moment</button>
      <span className="top-name">{displayName}</span>
      <Avatar url={profile?.avatar_url} name={displayName} />
      <button className="button button-quiet" onClick={onSignOut}>Sign out</button>
    </div>
  </header>
}

export function SidebarNavigation({ profile, displayName, view, onNavigate }) {
  return <aside className="sidebar">
    <div className="side-profile">
      <Avatar url={profile?.avatar_url} name={displayName} large />
      <strong>{displayName}</strong>
      <span>{profile?.username ? `@${profile.username}` : 'Hot-noodles member'}</span>
    </div>
    <nav className="nav-list" aria-label="Main navigation">
      {VIEWS.map(item => <button key={item.id} className={view === item.id ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate(item.id)}>
        <span className="nav-icon">{item.icon}</span>{item.label}
      </button>)}
    </nav>
    <p className="sidebar-note">A more personal place for your moments.</p>
  </aside>
}

export function CommunitySectionHeader({ view, loading, onRefresh }) {
  const current = VIEWS.find(item => item.id === view)
  const heading = view === 'discover' ? 'Find your people.' : view === 'following' ? 'Your circle.' : view === 'saved' ? 'Keep the moments.' : 'A little more personal.'
  const description = view === 'following'
    ? 'Moments from people you follow'
    : view === 'saved'
      ? 'Your bookmarked moments'
      : view === 'discover'
        ? 'Search and follow members'
        : 'Fresh moments from the community'

  return <>
    <section className="welcome">
      <span className="eyebrow">HOT-NOODLES COMMUNITY</span>
      <h1>{heading}</h1>
      <p>Share the moments that make life yours.</p>
    </section>
    <div className="section-heading">
      <div><h2>{current?.label}</h2><p>{description}</p></div>
      <button className="button button-light" onClick={onRefresh} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
    </div>
  </>
}

export function ErrorBanner({ message, onDismiss }) {
  if (!message) return null
  return <div className="error-banner" role="alert">{message}<button onClick={onDismiss} aria-label="Dismiss">×</button></div>
}
