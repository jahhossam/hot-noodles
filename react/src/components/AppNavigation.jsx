import { useEffect, useRef, useState } from 'react'
import { Avatar } from './CommunityComponents'
import { useNotifications } from '../hooks/useNotifications'

export const VIEWS = [
  { id: 'feed', label: 'Home', icon: 'home' },
  { id: 'following', label: 'Following', icon: 'heart' },
  { id: 'saved', label: 'Saved', icon: 'bookmark' },
  { id: 'discover', label: 'Discover', icon: 'search' },
]

const ICON_PATHS = {
  home: ['M3 10.8 12 3l9 7.8', 'M5.5 9.5V21h13V9.5', 'M9.5 21v-6.5h5V21'],
  heart: ['M20.8 8.8c0 5.1-8.8 11-8.8 11s-8.8-5.9-8.8-11A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 8.8 2.3Z'],
  bookmark: ['M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z'],
  search: ['M10.8 18.2a7.4 7.4 0 1 0 0-14.8 7.4 7.4 0 0 0 0 14.8Z', 'm16.2 16.2 4.3 4.3'],
  library: ['M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5z', 'M4 5.5v12', 'M8 7h8', 'M8 11h8'],
  bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9', 'M10 21h4'],
  plus: ['M12 5v14', 'M5 12h14'],
  edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z'],
  logout: ['M10 17l5-5-5-5', 'M15 12H3', 'M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7'],
  settings: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.7 2.9-.2-.1a1.7 1.7 0 0 0-1.9.3l-.1.1h-3.4l-.1-.2a1.7 1.7 0 0 0-1.5-1 1.7 1.7 0 0 0-1.5 1l-.1.2H6l-.1-.2a1.7 1.7 0 0 0-1.9-.3l-.2.1-1.7-2.9.1-.1a1.7 1.7 0 0 0 .3-1.9l-.1-.2v-3.4l.2-.1a1.7 1.7 0 0 0 1-1.5 1.7 1.7 0 0 0-1-1.5l-.2-.1 1.7-2.9.2.1a1.7 1.7 0 0 0 1.9-.3l.1-.1h3.4l.1.2a1.7 1.7 0 0 0 1.5 1 1.7 1.7 0 0 0 1.5-1l.1-.2h3.4l.1.2a1.7 1.7 0 0 0 1.9.3l.2-.1 1.7 2.9-.1.1a1.7 1.7 0 0 0-.3 1.9l.1.2v3.4Z'],
  refresh: ['M20 7v5h-5', 'M4 17v-5h5', 'M5.6 9A7 7 0 0 1 18 6l2 6', 'M18.4 15A7 7 0 0 1 6 18l-2-6'],
}

function Icon({ name, size = 20, strokeWidth = 1.8 }) {
  const paths = ICON_PATHS[name] || []
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
    {paths.map((path, index) => <path d={path} key={index} />)}
  </svg>
}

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
  const panelRef = useRef(null)
  const bellRef = useRef(null)
  const { data, isLoading, markRead, markAllRead } = useNotifications(userId)
  const items = data?.items || []
  const unreadCount = data?.unreadCount || 0

  useEffect(() => {
    if (!open) return undefined
    function handlePointerDown(event) {
      if (!panelRef.current?.contains(event.target) && !bellRef.current?.contains(event.target)) setOpen(false)
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setOpen(false)
        bellRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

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
    <button ref={bellRef} className="notification-bell hn-icon-button" type="button" aria-controls="hn-notification-panel" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Icon name="bell" size={19} />
      {unreadCount > 0 && <span className="notification-count">{unreadCount > 99 ? '99+' : unreadCount}</span>}
    </button>
    {open && <section ref={panelRef} id="hn-notification-panel" className="notification-panel" aria-label="Notifications" aria-live="polite">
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
              {item.actor ? <Avatar url={item.actor.avatar_url} name={name} /> : <span className="notification-system-avatar">H</span>}
              <span className="notification-copy"><span>{notificationMessage(item)}</span><small>{new Date(item.created_at).toLocaleString()}</small></span>
              {!item.read_at && <span className="notification-unread-dot" aria-label="Unread" />}
            </button>
          })}
        </div>}
    </section>}
  </div>
}

function MobileAccountMenu({ profile, displayName, onOpenProfile, onEditProfile, onOpenSettings, onSignOut }) {
  const menuRef = useRef(null)
  const triggerRef = useRef(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    function handlePointerDown(event) {
      if (!menuRef.current?.contains(event.target)) setOpen(false)
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  function runAction(action) {
    setOpen(false)
    action?.()
  }

  return <div className="hn-mobile-account-menu" ref={menuRef}>
    <button
      ref={triggerRef}
      className="hn-mobile-account-trigger"
      type="button"
      aria-label={`Open account menu for ${displayName}`}
      aria-haspopup="true"
      aria-expanded={open}
      aria-controls="hn-mobile-account-panel"
      onClick={() => setOpen(value => !value)}
    >
      <Avatar url={profile?.avatar_url} name={displayName} />
    </button>
    {open && <div id="hn-mobile-account-panel" className="hn-account-menu-panel" aria-label="Account options">
      <div className="hn-account-menu-identity">
        <strong>{displayName}</strong>
        {profile?.username && <span>@{profile.username}</span>}
      </div>
      <button type="button" onClick={() => runAction(onOpenProfile)}>Your profile</button>
      <button type="button" onClick={() => runAction(onEditProfile)}>Edit profile</button>
      <button type="button" onClick={() => runAction(onOpenSettings)}><Icon name="settings" size={16} /> Settings</button>
      <button type="button" className="is-danger" onClick={() => runAction(onSignOut)}>Sign out</button>
    </div>}
  </div>
}

export function AppHeader({ profile, displayName, userId, onSignOut, onNavigateHome, onCreatePost, onEditProfile, onOpenProfile, onOpenSettings }) {
  return <header className="hn-header">
    <div className="hn-header-inner">
      <button className="hn-brand" type="button" aria-label="Hot-noodles home" onClick={onNavigateHome}>
        <span className="hn-brand-mark">h</span>
        <span>hot-noodles</span>
      </button>
      <div className="hn-header-actions">
        <button className="hn-create-button" type="button" onClick={onCreatePost}><Icon name="plus" size={18} /> <span>Create moment</span></button>
        <NotificationCenter userId={userId} onOpenProfile={onOpenProfile} />
        <span className="hn-header-divider" aria-hidden="true" />
        <button className="hn-account-button" type="button" onClick={() => onOpenProfile(userId)} aria-label={`Open ${displayName}'s profile`}>
          <Avatar url={profile?.avatar_url} name={displayName} />
          <span>{displayName}</span>
        </button>
        <button className="hn-icon-button hn-edit-profile" type="button" onClick={onEditProfile} aria-label="Edit profile" title="Edit profile"><Icon name="edit" size={18} /></button>
        <button className="hn-icon-button hn-signout" type="button" onClick={onSignOut} aria-label="Sign out" title="Sign out"><Icon name="logout" size={18} /></button>
        <MobileAccountMenu profile={profile} displayName={displayName} onOpenProfile={() => onOpenProfile(userId)} onEditProfile={onEditProfile} onOpenSettings={onOpenSettings} onSignOut={onSignOut} />
      </div>
    </div>
  </header>
}

export function SidebarNavigation({ profile, displayName, view, onNavigate, onOpenProfile }) {
  return <aside className="hn-sidebar">
    <button className="hn-sidebar-profile" type="button" onClick={onOpenProfile} aria-label="Open your profile">
      <Avatar url={profile?.avatar_url} name={displayName} large />
      <span className="hn-sidebar-profile-copy"><strong>{displayName}</strong><small>{profile?.username ? `@${profile.username}` : 'Hot-noodles member'}</small></span>
      <span className="hn-profile-arrow">↗</span>
    </button>
    <nav className="hn-sidebar-nav" aria-label="Main navigation">
      <span className="hn-nav-label">YOUR SPACE</span>
      {[...VIEWS, { id: 'library', label: 'Creator Library', icon: 'library' }, { id: 'settings', label: 'Settings', icon: 'settings' }].map(item => <button key={item.id} type="button" className={view === item.id ? 'hn-nav-item active' : 'hn-nav-item'} aria-current={view === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}>
        <Icon name={item.icon} size={19} /><span>{item.label}</span>
      </button>)}
    </nav>
    <div className="hn-sidebar-footer"><span className="hn-footer-mark">h</span><span>A more personal place for your moments.</span></div>
  </aside>
}

export function MobileNavigation({ view, onNavigate, onCreatePost }) {
  const items = [
    { id: 'feed', label: 'Home', icon: 'home' },
    { id: 'following', label: 'Following', icon: 'heart' },
    { id: 'create', label: 'Create', icon: 'plus' },
    { id: 'saved', label: 'Saved', icon: 'bookmark' },
    { id: 'discover', label: 'Discover', icon: 'search' },
    { id: 'library', label: 'Library', icon: 'library' },
  ]

  return <nav className="hn-mobile-nav" aria-label="Mobile navigation">
    {items.map(item => item.id === 'create'
      ? <button key={item.id} type="button" className="hn-mobile-create" onClick={onCreatePost} aria-label="Create a moment"><Icon name="plus" size={23} /></button>
      : <button key={item.id} type="button" className={view === item.id ? 'hn-mobile-nav-item active' : 'hn-mobile-nav-item'} aria-current={view === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}>
          <Icon name={item.icon} size={21} /><span>{item.label}</span>
        </button>)}
  </nav>
}

export function CommunitySectionHeader({ view, loading, onRefresh }) {
  const current = VIEWS.find(item => item.id === view)
  const heading = view === 'discover' ? 'Discover' : view === 'following' ? 'Following' : view === 'saved' ? 'Saved moments' : 'Your feed'
  const description = view === 'following'
    ? 'Moments from people you follow'
    : view === 'saved'
      ? 'The moments you’ve kept close'
      : view === 'discover'
        ? 'Find people and moments to explore'
        : 'Fresh moments from the community'

  return <div className="hn-page-heading">
    <div className="hn-page-heading-copy">
      <span className="hn-page-kicker">HOT-NOODLES</span>
      <h1>{heading}</h1>
      <p>{description}</p>
    </div>
    <button className="hn-refresh-button" type="button" onClick={onRefresh} disabled={loading} aria-label="Refresh feed">
      <Icon name="refresh" size={17} /><span>{loading ? 'Refreshing' : 'Refresh'}</span>
    </button>
  </div>
}

export function ErrorBanner({ message, onDismiss }) {
  if (!message) return null
  return <div className="error-banner" role="alert">{message}<button type="button" onClick={onDismiss} aria-label="Dismiss">×</button></div>
}
