import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { communityKeys } from './useCommunityData'
import { memberProfileKey } from './useMemberProfile'
import { supabase } from '../lib/supabase'

export function useCommunityActions({ user, view, likedIds, savedIds, followingIds, setError }) {
  const queryClient = useQueryClient()

  const updateCachedCommunity = useCallback((updater) => {
    if (!user) return
    queryClient.setQueriesData({ queryKey: communityKeys.all(user.id) }, previous =>
      previous?.pages ? { ...previous, pages: previous.pages.map((page, index) => updater(page, index)) } : previous ? updater(previous) : previous)
  }, [queryClient, user?.id])

  function snapshotCommunity() {
    return queryClient.getQueriesData({ queryKey: communityKeys.all(user.id) })
  }

  function restoreCommunity(snapshot) {
    for (const [key, data] of snapshot) queryClient.setQueryData(key, data)
  }

  const updateCachedPosts = useCallback((updater) => {
    updateCachedCommunity(previous => ({ ...previous, posts: updater(previous.posts || []) }))
  }, [updateCachedCommunity])

  async function toggleLike(postId) {
    const wasLiked = likedIds.has(postId)
    const snapshot = snapshotCommunity()
    updateCachedCommunity(previous => ({
      ...previous,
      likedIds: (previous.posts || []).some(post => post.id === postId)
        ? (wasLiked ? (previous.likedIds || []).filter(id => id !== postId) : [...(previous.likedIds || []).filter(id => id !== postId), postId])
        : (previous.likedIds || []),
      posts: (previous.posts || []).map(post => post.id === postId
        ? { ...post, like_count: Math.max(0, (Number(post.like_count) || 0) + (wasLiked ? -1 : 1)) }
        : post),
    }))
    try {
      const result = wasLiked
        ? await supabase.from('likes').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('likes').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
    } catch (actionError) {
      restoreCommunity(snapshot)
      setError(actionError.message || 'Could not update like.')
    }
  }

  async function toggleSave(postId) {
    const wasSaved = savedIds.has(postId)
    const snapshot = snapshotCommunity()
    updateCachedCommunity(previous => ({
      ...previous,
      savedIds: (previous.posts || []).some(post => post.id === postId)
        ? (wasSaved ? (previous.savedIds || []).filter(id => id !== postId) : [...(previous.savedIds || []).filter(id => id !== postId), postId])
        : (previous.savedIds || []),
    }))
    if (wasSaved && view === 'saved') {
      queryClient.setQueryData(communityKeys.view(user.id, 'saved'), previous => {
        const removeFromPage = page => ({ ...page, posts: (page.posts || []).filter(post => post.id !== postId) })
        return previous?.pages
          ? { ...previous, pages: previous.pages.map(removeFromPage) }
          : previous ? removeFromPage(previous) : previous
      })
    }
    try {
      const result = wasSaved
        ? await supabase.from('bookmarks').delete().eq('post_id', postId).eq('user_id', user.id)
        : await supabase.from('bookmarks').insert({ post_id: postId, user_id: user.id })
      if (result.error) throw result.error
      await queryClient.invalidateQueries({ queryKey: communityKeys.view(user.id, 'saved') })
    } catch (actionError) {
      restoreCommunity(snapshot)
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
    const snapshot = snapshotCommunity()
    updateCachedCommunity((previous, pageIndex) => ({
      ...previous,
      followingIds: pageIndex === 0
        ? (wasFollowing ? (previous.followingIds || []).filter(id => id !== memberId) : [...(previous.followingIds || []).filter(id => id !== memberId), memberId])
        : (previous.followingIds || []),
    }))
    try {
      if (wasFollowing) {
        const { error: removeError } = await supabase.from('follows').delete().eq('follower_id', user.id).eq('followed_id', memberId)
        if (removeError) throw removeError
      } else {
        const { error: addError } = await supabase.from('follows').insert({ follower_id: user.id, followed_id: memberId })
        if (addError) throw addError
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: communityKeys.view(user.id, 'following') }),
        queryClient.invalidateQueries({ queryKey: memberProfileKey(user.id, memberId) }),
      ])
    } catch (followError) {
      restoreCommunity(snapshot)
      setError(followError.message || 'Could not update follow.')
    }
  }

  async function editCaption(postId, caption) {
    const { data, error } = await supabase.from('posts').update({ caption: caption.trim() })
      .eq('id', postId).eq('owner_id', user.id).select('id,caption').maybeSingle()
    if (error) throw error
    if (!data) throw new Error('Post not found or you do not own it.')
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, caption: data.caption } : post))
  }

  async function editBoostTarget(postId, target) {
    const { data, error } = await supabase.from('posts').update({ boost_threshold: target })
      .eq('id', postId).eq('owner_id', user.id)
      .select('id,boost_threshold,boost_total,image_unlocked_at').maybeSingle()
    if (error) throw error
    if (!data) throw new Error('Post not found or you do not own it.')
    updateCachedPosts(previous => previous.map(post => post.id === postId
      ? { ...post, boost_threshold: Number(data.boost_threshold), boost_total: Number(data.boost_total), image_unlocked_at: data.image_unlocked_at }
      : post))
  }

  async function deletePost(postId, mediaId) {
    const { data: media, error: mediaError } = await supabase.from('media_objects')
      .select('id,bucket_name,object_key,storage_provider,owner_id')
      .eq('id', mediaId).eq('owner_id', user.id).maybeSingle()
    if (mediaError) throw mediaError
    if (!media) throw new Error('Could not verify ownership of this post’s media.')
    const { count: referenceCount, error: referenceError } = await supabase.from('posts')
      .select('id', { count: 'exact', head: true }).eq('media_id', mediaId)
    if (referenceError) throw referenceError
    const snapshot = snapshotCommunity()
    updateCachedCommunity(previous => ({ ...previous, posts: (previous.posts || []).filter(post => post.id !== postId) }))
    try {
      const { data: deleted, error: deleteError } = await supabase.from('posts').delete()
        .eq('id', postId).eq('owner_id', user.id).select('id').maybeSingle()
      if (deleteError) throw deleteError
      if (!deleted) throw new Error('Post not found or you do not own it.')
    } catch (deleteError) {
      restoreCommunity(snapshot)
      throw deleteError
    }
    await queryClient.invalidateQueries({ queryKey: communityKeys.all(user.id) })
    if (referenceCount === 1 && media.storage_provider === 'supabase') {
      const { error: storageError } = await supabase.storage.from(media.bucket_name).remove([media.object_key])
      if (storageError) {
        setError('Post deleted, but its unused media file still needs storage cleanup.')
        return
      }
      const { error: recordError } = await supabase.from('media_objects').delete()
        .eq('id', mediaId).eq('owner_id', user.id)
      if (recordError) setError('Post deleted, but its media record still needs cleanup.')
    } else if (referenceCount === 1) {
      setError('Post deleted. Its external media provider still needs cleanup.')
    }
  }

  const updateCommentCount = useCallback((postId, count) => {
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, comment_count: count } : post))
  }, [updateCachedPosts])

  return { toggleLike, toggleSave, boostPost, toggleFollow, editCaption, editBoostTarget, deletePost, updateCommentCount }
}
