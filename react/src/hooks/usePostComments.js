import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

export const commentKeys = {
  all: ['post-comments'],
  post: postId => ['post-comments', postId],
}

async function fetchComments(postId) {
  const { data: rows, count, error } = await supabase.from('comments')
    .select('id,user_id,body,created_at', { count: 'exact' })
    .eq('post_id', postId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(100)
  if (error) throw error
  const comments = rows || []
  const userIds = [...new Set(comments.map(comment => comment.user_id))]
  if (!userIds.length) return { items: [], totalCount: count || 0 }
  const { data: profiles, error: profilesError } = await supabase.from('profiles')
    .select('id,display_name,username,avatar_url').in('id', userIds)
  if (profilesError) throw profilesError
  const profileById = new Map((profiles || []).map(profile => [profile.id, profile]))
  return {
    // Keep the latest 100 comments, displayed oldest-to-newest within that window.
    items: comments.reverse().map(comment => ({ ...comment, profile: profileById.get(comment.user_id) || {} })),
    totalCount: count || 0,
  }
}

export function usePostComments(postId, enabled) {
  return useQuery({
    queryKey: commentKeys.post(postId),
    queryFn: () => fetchComments(postId),
    enabled: Boolean(postId) && enabled,
    staleTime: 15_000,
  })
}

export function useAddPostComment(postId, userId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async body => {
      const { error } = await supabase.from('comments').insert({ post_id: postId, user_id: userId, body })
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commentKeys.post(postId) }),
  })
}

export function useDeletePostComment(postId, userId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async commentId => {
      const { error } = await supabase.from('comments').delete()
        .eq('id', commentId).eq('user_id', userId)
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commentKeys.post(postId) }),
  })
}
