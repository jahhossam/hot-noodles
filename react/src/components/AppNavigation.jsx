import { Avatar } from './CommunityComponents'

export const VIEWS = [
  { id: 'feed', label: 'Your feed', icon: '⌂' },
  { id: 'following', label: 'Following', icon: '♡' },
  { id: 'saved', label: 'Saved moments', icon: '▣' },
  { id: 'discover', label: 'Discover', icon: '⌕' },
]

export function AppHeader({ profile, displayName, onSignOut }) {
  return <header className="topbar">
    <div className="brand">hot-noodles <span>🍜</span></div>
    <div className="top-actions">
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
