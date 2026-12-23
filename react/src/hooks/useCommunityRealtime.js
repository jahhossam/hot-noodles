import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { communityKeys } from './useCommunityData'
import { supabase } from '../lib/supabase'

function updatePostInCommunityCache(queryClient, userId, postId, updater) {
  queryClient.setQueriesData({ queryKey: communityKeys.all(userId) }, previous => {
    if (!previous) return previous
    const updatePage = page => ({
      ...page,
      posts: (page.posts || []).map(post => post.id === postId ? updater(post) : post),
    })
    return previous.pages
      ? { ...previous, pages: previous.pages.map(updatePage) }
      : updatePage(previous)
  })
}

export function useCommunityRealtime(user) {
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!user?.id) return undefined

    const channel = supabase.channel(`hot-noodles-react-live-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'likes' }, payload => {
        const postId = payload.new?.post_id || payload.old?.post_id
        if (!postId) return

        // The acting user's own action is already reflected by useCommunityActions.
        // Ignoring its echo prevents applying the same count change twice.
        const actorId = payload.new?.user_id || payload.old?.user_id
        if (actorId === user.id) return

        const delta = payload.eventType === 'INSERT' ? 1 : payload.eventType === 'DELETE' ? -1 : 0
        if (!delta) return

        updatePostInCommunityCache(queryClient, user.id, postId, post => ({
          ...post,
          like_count: Math.max(0, (Number(post.like_count) || 0) + delta),
        }))
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'posts' }, payload => {
        const row = payload.new
        const postId = row?.id
        if (!postId) return

        // Only copy fields supplied by the realtime row. Derived view fields remain
        // untouched rather than issuing a second query for every post update.
        const updatedFields = {}
        for (const field of [
          'media_id',
          'owner_id',
          'boost_total',
          'boost_threshold',
          'image_unlocked_at',
          'owner_boosts_received',
        ]) {
          if (Object.prototype.hasOwnProperty.call(row, field)) {
            updatedFields[field] = row[field]
          }
        }
        if (!Object.keys(updatedFields).length) return

        updatePostInCommunityCache(queryClient, user.id, postId, post => ({
          ...post,
          ...updatedFields,
        }))
      })
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [user?.id, queryClient])
}
