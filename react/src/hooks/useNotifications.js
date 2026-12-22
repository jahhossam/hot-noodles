import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

export const notificationKeys = {
  all: userId => ['notifications', userId],
}

async function loadNotifications(userId) {
  const [itemsResult, unreadResult] = await Promise.all([
    supabase.from('notifications')
      .select('id,type,post_id,created_at,read_at,actor:profiles!notifications_actor_id_fkey(id,username,display_name,avatar_url),post:posts!notifications_post_id_fkey(id,caption)')
      .eq('recipient_id', userId)
      .order('created_at', { ascending: false })
      .limit(30),
    supabase.from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_id', userId)
      .is('read_at', null),
  ])

  if (itemsResult.error) throw itemsResult.error
  if (unreadResult.error) throw unreadResult.error

  return { items: itemsResult.data || [], unreadCount: unreadResult.count || 0 }
}

export function useNotifications(userId) {
  const queryClient = useQueryClient()
  const queryKey = notificationKeys.all(userId)

  const query = useQuery({
    queryKey,
    queryFn: () => loadNotifications(userId),
    enabled: Boolean(userId),
    staleTime: 10_000,
  })

  useEffect(() => {
    if (!userId) return undefined

    const channel = supabase.channel(`notifications-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'notifications',
        filter: `recipient_id=eq.${userId}`,
      }, () => {
        queryClient.invalidateQueries({ queryKey })
      })
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [userId, queryClient])

  async function markRead(notificationId) {
    const { error } = await supabase.from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('recipient_id', userId)
      .is('read_at', null)
    if (error) throw error
    await queryClient.invalidateQueries({ queryKey })
  }

  async function markAllRead() {
    const { error } = await supabase.from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('recipient_id', userId)
      .is('read_at', null)
    if (error) throw error
    await queryClient.invalidateQueries({ queryKey })
  }

  return { ...query, markRead, markAllRead }
}
