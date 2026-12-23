import { useCallback, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { communityKeys } from './useCommunityData'
import { memberProfileKey } from './useMemberProfile'
import { supabase } from '../lib/supabase'

export function useCommunityActions({ user, view, likedIds, savedIds, followingIds, setError, enqueueMediaCleanup }) {
  const queryClient = useQueryClient()
  const boostAttemptKeys = useRef(new Map())
  const actionLocks = useRef(new Set())

  const updateCachedCommunity = useCallback((updater) => {
    if (!user) return
    queryClient.setQueriesData({ queryKey: communityKeys.all(user.id) }, previous =>
      previous?.pages ? { ...previous, pages: previous.pages.map((page, index) => updater(page, index)) } : previous ? updater(previous) : previous)
  }, [queryClient, user?.id])

  const reconcileCommunityAfterFailure = useCallback(async () => {
    if (!user) return
    await queryClient.invalidateQueries({
      queryKey: communityKeys.all(user.id),
      refetchType: 'all',
    })
  }, [queryClient, user?.id])

  const updateCachedPosts = useCallback((updater) => {
    updateCachedCommunity(previous => ({ ...previous, posts: updater(previous.posts || []) }))
  }, [updateCachedCommunity])

  const toggleLike = useCallback(async (postId) => {
    const lockKey = `like:${user.id}:${postId}`
    if (actionLocks.current.has(lockKey)) return
    actionLocks.current.add(lockKey)
    const wasLiked = likedIds.has(postId)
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
      await reconcileCommunityAfterFailure()
      setError(actionError.message || 'Could not update like.')
    } finally {
      actionLocks.current.delete(lockKey)
    }
  }, [likedIds, updateCachedCommunity, user?.id, reconcileCommunityAfterFailure, setError])

  const toggleSave = useCallback(async (postId) => {
    const lockKey = `save:${user.id}:${postId}`
    if (actionLocks.current.has(lockKey)) return
    actionLocks.current.add(lockKey)
    const wasSaved = savedIds.has(postId)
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
      await reconcileCommunityAfterFailure()
      setError(actionError.message || 'Could not update saved moments.')
    } finally {
      actionLocks.current.delete(lockKey)
    }
  }, [savedIds, view, updateCachedCommunity, user?.id, queryClient, reconcileCommunityAfterFailure, setError])

  const boostPost = useCallback(async (postId) => {
    // Reuse the same request ID after an ambiguous network failure. The server
    // may have committed the boost even when the client never received its reply.
    const attemptKey = `${user.id}:${postId}`
    const storageKey = `hn:boost-attempt:${attemptKey}`
    let idempotencyKey = boostAttemptKeys.current.get(attemptKey)
    if (!idempotencyKey) {
      try { idempotencyKey = localStorage.getItem(storageKey) || '' } catch { /* use the in-memory fallback */ }
    }
    if (!idempotencyKey) idempotencyKey = crypto.randomUUID()
    boostAttemptKeys.current.set(attemptKey, idempotencyKey)
    try { localStorage.setItem(storageKey, idempotencyKey) } catch { /* retain the key for this app session */ }

    try {
      const { data, error: boostError } = await supabase.rpc('boost_post', {
        p_post_id: postId,
        p_idempotency_key: idempotencyKey,
      })
      if (boostError) throw boostError
      updateCachedPosts(previous => previous.map(post => post.id === postId
        ? { ...post, boost_total: data.boost_total, boost_threshold: data.boost_threshold,
            image_unlocked_at: data.image_unlocked_at, owner_boosts_received: data.owner_boosts_received }
        : post))
      boostAttemptKeys.current.delete(attemptKey)
      try { localStorage.removeItem(storageKey) } catch { /* harmless; the next success will reconcile it */ }
    } catch (actionError) {
      // Do not clear the key: retrying must recover the original transaction,
      // not accidentally create a second contribution.
      setError(actionError.message || 'Could not boost this moment.')
    }
  }, [updateCachedPosts, setError, user?.id])

  const toggleFollow = useCallback(async (memberId) => {
    const lockKey = `follow:${user.id}:${memberId}`
    if (actionLocks.current.has(lockKey)) return
    actionLocks.current.add(lockKey)
    const wasFollowing = followingIds.has(memberId)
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
      await reconcileCommunityAfterFailure()
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(user.id, memberId) })
      setError(followError.message || 'Could not update follow.')
    } finally {
      actionLocks.current.delete(lockKey)
    }
  }, [followingIds, updateCachedCommunity, user?.id, queryClient, reconcileCommunityAfterFailure, setError])

  const editCaption = useCallback(async (postId, caption) => {
    const { data, error } = await supabase.from('posts').update({ caption: caption.trim() })
      .eq('id', postId).eq('owner_id', user.id).select('id,caption').maybeSingle()
    if (error) throw error
    if (!data) throw new Error('Post not found or you do not own it.')
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, caption: data.caption } : post))
  }, [user?.id, updateCachedPosts])

  const editBoostTarget = useCallback(async (postId, target) => {
    const { data, error } = await supabase.from('posts').update({ boost_threshold: target })
      .eq('id', postId).eq('owner_id', user.id)
      .select('id,boost_threshold,boost_total,image_unlocked_at').maybeSingle()
    if (error) throw error
    if (!data) throw new Error('Post not found or you do not own it.')
    updateCachedPosts(previous => previous.map(post => post.id === postId
      ? { ...post, boost_threshold: Number(data.boost_threshold), boost_total: Number(data.boost_total), image_unlocked_at: data.image_unlocked_at }
      : post))
  }, [user?.id, updateCachedPosts])

  const deletePost = useCallback(async (postId, mediaId) => {
    const lockKey = `delete-post:${user.id}:${postId}`
    if (actionLocks.current.has(lockKey)) return
    actionLocks.current.add(lockKey)
    try {
      updateCachedCommunity(previous => ({ ...previous, posts: (previous.posts || []).filter(post => post.id !== postId) }))
      try {
        const { data: deleted, error: deleteError } = await supabase.from('posts').delete()
          .eq('id', postId).eq('owner_id', user.id).select('id').maybeSingle()
        if (deleteError) throw deleteError
        if (!deleted) throw new Error('Post not found or you do not own it.')
      } catch (deleteError) {
        await reconcileCommunityAfterFailure()
        throw deleteError
      }
      await queryClient.invalidateQueries({ queryKey: communityKeys.all(user.id) })

      if (mediaId && !enqueueMediaCleanup(mediaId)) {
        setError('Post deleted, but this browser could not save the media cleanup retry. The media file was retained safely.')
      }
    } finally {
      actionLocks.current.delete(lockKey)
    }
  }, [user?.id, updateCachedCommunity, queryClient, reconcileCommunityAfterFailure, enqueueMediaCleanup, setError])

  const updateCommentCount = useCallback((postId, count) => {
    updateCachedPosts(previous => previous.map(post => post.id === postId ? { ...post, comment_count: count } : post))
  }, [updateCachedPosts])

  return { toggleLike, toggleSave, boostPost, toggleFollow, editCaption, editBoostTarget, deletePost, updateCommentCount }
}
