import { useState } from 'react'
import { Avatar } from './CommunityComponents'
import { useNotifications } from '../hooks/useNotifications'

export const VIEWS = [
  { id: 'feed', label: 'Your feed', icon: '⌂' },
  { id: 'following', label: 'Following', icon: '♡' },
  { id: 'saved', label: 'Saved moments', icon: '▣' },
  { id: 'discover', label: 'Discover', icon: '⌕' },
]

function notificationMessage(item) {
  const actor = item.actor?.display_name || item.actor?.username || 'Someone'
  if (item.type === 'follow') return <><strong>{actor}</strong> followed you.</>
  if (item.type === 'like') return <><strong>{actor}</strong> liked your moment.</>
  if (item.type === 'comment') return <><strong>{actor}</strong> commented on your moment.</>
  if (item.type === 'post_unlocked') return <>Your moment has been unlocked for everyone.</>
  return 'You have a new notification.'
}

function NotificationCenter({ userId, onOpenProfile }) {
  const [open, setOpen] = useState(false)
  const [actionError, setActionError] = useState('')
  const { data, isLoading, markRead, markAllRead } = useNotifications(userId)
  const items = data?.items || []
  const unreadCount = data?.unreadCount || 0

  async function openNotification(item) {
    setActionError('')
    try {
      if (!item.read_at) await markRead(item.id)
      setOpen(false)
      if (item.actor?.id) onOpenProfile(item.actor.id)
    } catch (error) {
      setActionError(error.message || 'Could not update this notification.')
    }
  }

  async function readEverything() {
    setActionError('')
    try { await markAllRead() }
    catch (error) { setActionError(error.message || 'Could not mark notifications as read.') }
  }

  return <div className="notification-center">
    <button className="notification-bell" type="button" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span aria-hidden="true">♧</span>
      {unreadCount > 0 && <span className="notification-count">{unreadCount > 99 ? '99+' : unreadCount}</span>}
    </button>
    {open && <section className="notification-panel" aria-label="Notifications">
      <header className="notification-panel-header">
        <div><strong>Notifications</strong><span>{unreadCount ? `${unreadCount} unread` : 'You’re all caught up'}</span></div>
        {unreadCount > 0 && <button type="button" onClick={readEverything}>Mark all read</button>}
      </header>
      {actionError && <p className="notification-error">{actionError}</p>}
      {isLoading ? <p className="notification-empty">Loading notifications…</p> : items.length === 0
        ? <p className="notification-empty">No notifications yet. Activity on your moments will show up here.</p>
        : <div className="notification-list">
          {items.map(item => {
            const name = item.actor?.display_name || item.actor?.username || 'Hot-noodles'
            return <button type="button" key={item.id} className={item.read_at ? 'notification-item' : 'notification-item unread'} onClick={() => openNotification(item)}>
              {item.actor ? <Avatar url={item.actor.avatar_url} name={name} /> : <span className="notification-system-avatar">🍜</span>}
              <span className="notification-copy"><span>{notificationMessage(item)}</span><small>{new Date(item.created_at).toLocaleString()}</small></span>
              {!item.read_at && <span className="notification-unread-dot" aria-label="Unread" />}
            </button>
          })}
        </div>}
    </section>}
  </div>
}

export function AppHeader({ profile, displayName, userId, onSignOut, onCreatePost, onEditProfile, onOpenProfile }) {
  return <header className="topbar">
    <div className="brand">hot-noodles <span>🍜</span></div>
    <div className="top-actions">
      <NotificationCenter userId={userId} onOpenProfile={onOpenProfile} />
      <button className="button button-light edit-profile-button" onClick={onEditProfile}>Edit profile</button>
      <button className="button button-primary create-post-button" onClick={onCreatePost}>＋ Create moment</button>
      <span className="top-name">{displayName}</span>
      <button className="header-profile-button" type="button" onClick={() => onOpenProfile(userId)} aria-label="Open your profile"><Avatar url={profile?.avatar_url} name={displayName} /></button>
      <button className="button button-quiet" onClick={onSignOut}>Sign out</button>
    </div>
  </header>
}

export function SidebarNavigation({ profile, displayName, view, onNavigate, onOpenProfile }) {
  return <aside className="sidebar">
    <button className="side-profile" type="button" onClick={onOpenProfile} aria-label="Open your profile">
      <Avatar url={profile?.avatar_url} name={displayName} large />
      <strong>{displayName}</strong>
      <span>{profile?.username ? `@${profile.username}` : 'Hot-noodles member'}</span>
    </button>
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
        ? 'Search members and moments'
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
