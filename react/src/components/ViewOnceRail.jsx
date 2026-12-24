import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { isViewOnceEnabled, viewOnceApi } from '../lib/viewOnceApi'
import { Avatar } from './CommunityComponents'

export default function ViewOnceRail({ userId, profile, refreshKey = 0, onOpenViewer, onOpenManager, onError }) {
  const [statuses, setStatuses] = useState([])
  const [profiles, setProfiles] = useState({})
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async (signal) => {
    if (!isViewOnceEnabled || !userId) return
    setLoading(true)
    try {
      const result = await viewOnceApi.rail({ signal })
      const nextStatuses = Array.isArray(result?.statuses) ? result.statuses : []
      setStatuses(nextStatuses)

      const ownerIds = [...new Set(nextStatuses.map(item => item.ownerId).filter(id => id && id !== userId))]
      if (ownerIds.length) {
        const { data, error } = await supabase.from('profiles')
          .select('id,username,display_name,avatar_url')
          .in('id', ownerIds)
        if (error) throw error
        setProfiles(Object.fromEntries((data || []).map(item => [item.id, item])))
      } else {
        setProfiles({})
      }
    } catch (error) {
      if (error.name !== 'AbortError') onError?.(error.message || 'Could not load View Once statuses.')
    } finally {
      setLoading(false)
    }
  }, [userId, onError])

  useEffect(() => {
    if (!isViewOnceEnabled || !userId) return undefined
    const controller = new AbortController()
    void refresh(controller.signal)
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 30_000)
    const handleVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', handleVisible)
    return () => {
      controller.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', handleVisible)
    }
  }, [refresh, userId, refreshKey])

  const ownStatus = statuses.find(item => item.ownerId === userId) || null
  const orderedStatuses = useMemo(() => {
    const others = statuses.filter(item => item.ownerId !== userId)
    return [{ statusId: ownStatus?.statusId || null, ownerId: userId, clips: ownStatus?.clips || [], availableClipCount: ownStatus?.availableClipCount || 0 }, ...others]
  }, [statuses, ownStatus, userId])

  if (!isViewOnceEnabled || !userId) return null

  return <aside className="hn-view-once-rail" data-no-page-swipe aria-label="View Once statuses">
    <div className="hn-view-once-rail-list" aria-label="People's statuses">
      {orderedStatuses.map(status => {
        const isOwn = status.ownerId === userId
        const person = isOwn ? profile : profiles[status.ownerId]
        const displayName = person?.display_name || person?.username || (isOwn ? 'Your status' : 'Member')
        const count = Number(status.availableClipCount) || 0
        return <button
          type="button"
          className={`hn-view-once-cube ${isOwn ? 'is-own' : ''} ${count > 0 ? 'has-clips' : 'is-empty'}`}
          key={status.statusId || 'own-empty'}
          title={isOwn ? 'Add or manage your View Once clips' : displayName + ' — ' + count + ' unseen clips'}
          aria-label={isOwn ? 'Your status. Add or manage clips.' : displayName + ', ' + count + ' unseen clips'}
          onClick={() => isOwn ? onOpenManager?.({ ...status, profile: person }) : onOpenViewer?.({ ...status, profile: person })}
        >
          <span className="hn-view-once-cube-frame">
            <Avatar url={person?.avatar_url} name={displayName} />
            {isOwn && <span className="hn-view-once-add" aria-hidden="true">+</span>}
          </span>
          {count > 0 && <span className="hn-view-once-count">{count}</span>}
          <span className="hn-view-once-name">{isOwn ? 'You' : displayName}</span>
        </button>
      })}
      {loading && statuses.length === 0 && <span className="hn-view-once-loading" aria-label="Loading statuses" />}
    </div>
  </aside>
}
