import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { communityKeys } from './useCommunityData'
import { supabase } from '../lib/supabase'

export function useCommunityRealtime(user) {
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!user?.id) return undefined

    const channel = supabase.channel(`hot-noodles-react-live-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'likes' }, async payload => {
        const postId = payload.new?.post_id || payload.old?.post_id
        if (!postId) return
        const { count, error } = await supabase.from('likes')
          .select('post_id', { count: 'exact', head: true }).eq('post_id', postId)
        if (error) return
        queryClient.setQueriesData({ queryKey: communityKeys.all(user.id) }, previous => {
          if (!previous) return previous
          const updatePage = page => ({ ...page, posts: (page.posts || []).map(post => post.id === postId ? { ...post, like_count: count || 0 } : post) })
          if (previous.pages) return { ...previous, pages: previous.pages.map(updatePage) }
          return updatePage(previous)
        })
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'posts' }, async payload => {
        const postId = payload.new?.id
        if (!postId) return
        const { data, error } = await supabase.from('post_feed')
          .select('id,media_id,owner_id,boost_total,boost_threshold,image_unlocked_at,owner_boosts_received')
          .eq('id', postId).maybeSingle()
        if (error || !data) return
        queryClient.setQueriesData({ queryKey: communityKeys.all(user.id) }, previous => {
          if (!previous) return previous
          const updatePage = page => ({ ...page, posts: (page.posts || []).map(post => post.id === postId ? { ...post, ...data } : post) })
          if (previous.pages) return { ...previous, pages: previous.pages.map(updatePage) }
          return updatePage(previous)
        })
      })
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [user?.id, queryClient])
}
