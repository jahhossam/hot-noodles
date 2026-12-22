import { useQueryClient } from '@tanstack/react-query'
import { communityKeys } from './useCommunityData'
import { supabase } from '../lib/supabase'

export function useCommunityActions({ user, view, likedIds, savedIds, followingIds, setError }) {
  const queryClient = useQueryClient()

  function updateCachedCommunity(updater) {
    if (!user) return
    queryClient.setQueriesData({ queryKey: communityKeys.all(user.id) }, previous =>
      previous ? updater(previous) : previous)
  }

  function updateCachedPosts(updater) {
    updateCachedCommunity(previous => ({ ...previous, posts: updater(previous.posts || []) }))
  }

  async function toggleLike(postId) {
    const wasLiked = likedIds.has(postId)
    try {
      const result = wasLiked
        ? await supabase.from('likes').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('likes').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
      updateCachedCommunity(previous => ({
        ...previous,
        likedIds: wasLiked ? previous.likedIds.filter(id => id !== postId) : [...previous.likedIds, postId],
        posts: previous.posts.map(post => post.id === postId
          ? { ...post, like_count: Math.max(0, (Number(post.like_count) || 0) + (wasLiked ? -1 : 1)) }
          : post),
      }))
    } catch (actionError) {
      setError(actionError.message || 'Could not update like.')
    }
  }

  async function toggleSave(postId) {
    const wasSaved = savedIds.has(postId)
    try {
      const result = wasSaved
        ? await supabase.from('bookmarks').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('bookmarks').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
      updateCachedCommunity(previous => ({
        ...previous,
        savedIds: wasSaved ? previous.savedIds.filter(id => id !== postId) : [...previous.savedIds, postId],
        posts: wasSaved && view === 'saved' ? previous.posts.filter(post => post.id !== postId) : previous.posts,
      }))
      await queryClient.invalidateQueries({ queryKey: communityKeys.view(user.id, 'saved') })
    } catch (actionError) {
      setError(actionError.message || 'Could not update saved moments.')
    }
  }

  async function boostPost(postId) {
    try {
      const { data, error: boostError } = await supabase.rpc('boost_post', {
        p_post_id: postId,
        p_idempotency_key: crypto.randomUUID(),
      })
      if (boostError) throw boostError
      updateCachedPosts(previous => previous.map(post => post.id === postId
        ? { ...post, boost_total: data.boost_total, boost_threshold: data.boost_threshold,
            image_unlocked_at: data.image_unlocked_at, owner_boosts_received: data.owner_boosts_received }
        : post))
    } catch (actionError) {
      setError(actionError.message || 'Could not boost this moment.')
    }
  }

  async function toggleFollow(memberId) {
    const wasFollowing = followingIds.has(memberId)
    try {
      if (wasFollowing) {
        const { error: removeError } = await supabase.from('follows').delete().eq('follower_id', user.id).eq('followed_id', memberId)
        if (removeError) throw removeError
      } else {
        const { error: addError } = await supabase.from('follows').insert({ follower_id: user.id, followed_id: memberId })
        if (addError) throw addError
      }
      updateCachedCommunity(previous => ({
        ...previous,
        followingIds: wasFollowing ? previous.followingIds.filter(id => id !== memberId) : [...previous.followingIds, memberId],
      }))
      await queryClient.invalidateQueries({ queryKey: communityKeys.view(user.id, 'following') })
    } catch (followError) {
      setError(followError.message || 'Could not update follow.')
    }
  }

  function updateCommentCount(postId, count) {
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, comment_count: count } : post))
  }

  return { toggleLike, toggleSave, boostPost, toggleFollow, updateCommentCount }
}
