import { useCallback } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

const PAGE_SIZE = 30
const FOLLOWING_PAGE_SIZE = 500

export const communityKeys = {
  all: userId => ['community', userId],
  view: (userId, view, searchTerm = '') => ['community', userId, view, ...(view === 'discover' ? [searchTerm] : [])],
}

async function loadPostInteractions(userId, posts, savedPageIds = null) {
  const postIds = posts.map(post => post.id)
  if (!postIds.length) return { likedIds: [], savedIds: savedPageIds || [] }

  const requests = [
    supabase.from('likes').select('post_id').eq('user_id', userId).in('post_id', postIds),
  ]
  if (savedPageIds === null) {
    requests.push(
      supabase.from('bookmarks').select('post_id').eq('user_id', userId).in('post_id', postIds),
    )
  }

  const results = await Promise.all(requests)
  const likesResult = results[0]
  if (likesResult.error) throw likesResult.error
  const bookmarksResult = results[1]
  if (bookmarksResult?.error) throw bookmarksResult.error

  return {
    likedIds: (likesResult.data || []).map(row => row.post_id),
    savedIds: savedPageIds || (bookmarksResult?.data || []).map(row => row.post_id),
  }
}

async function loadFollowingIds(userId) {
  const followedIds = []
  let from = 0

  while (true) {
    const to = from + FOLLOWING_PAGE_SIZE - 1
    const { data, error } = await supabase.from('follows')
      .select('followed_id')
      .eq('follower_id', userId)
      .order('followed_id', { ascending: true })
      .range(from, to)

    if (error) throw error

    const page = data || []
    followedIds.push(...page.map(link => link.followed_id))
    if (page.length < FOLLOWING_PAGE_SIZE) break
    from += FOLLOWING_PAGE_SIZE
  }

  return followedIds
}

async function loadCommunityView(user, view, searchTerm = '', page = 0, cachedFollowingIds = []) {
  const from = page * PAGE_SIZE
  const to = from + PAGE_SIZE - 1

  if (view === 'discover') {
    // Keep user text out of PostgREST filter syntax and treat LIKE wildcards literally.
    const term = searchTerm.trim().replace(/[(),."'\\]/g, ' ').replace(/\s+/g, ' ').replace(/[%_]/g, '\\$&')
    const pattern = '%' + term + '%'
    let peopleRequest = supabase.from('profiles').select('id,username,display_name,bio,avatar_url,created_at')
      .neq('id', user.id).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
    let postsRequest = null
    if (term) {
      peopleRequest = peopleRequest.or('username.ilike.' + pattern + ',display_name.ilike.' + pattern)
      postsRequest = supabase.from('post_feed').select('*').ilike('caption', pattern)
        .order('published_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
    }
    const [peopleResult, postsResult] = await Promise.all([
      peopleRequest,
      postsRequest || Promise.resolve({ data: [], error: null }),
    ])
    if (peopleResult.error) throw peopleResult.error
    if (postsResult.error) throw postsResult.error

    const people = peopleResult.data || []
    const posts = postsResult.data || []
    const [interactions, followingIds] = await Promise.all([
      loadPostInteractions(user.id, posts),
      page === 0 ? loadFollowingIds(user.id) : Promise.resolve(cachedFollowingIds),
    ])
    return {
      people,
      posts,
      followingIds,
      ...interactions,
      hasMore: people.length === PAGE_SIZE || posts.length === PAGE_SIZE,
    }
  }

  let posts = []
  let savedPageIds = null
  if (view === 'saved') {
    const { data: marks, error } = await supabase.from('bookmarks').select('post_id,created_at')
      .eq('user_id', user.id).order('created_at', { ascending: false }).order('post_id', { ascending: true }).range(from, to)
    if (error) throw error
    const ids = (marks || []).map(mark => mark.post_id)
    savedPageIds = ids
    if (ids.length) {
      const { data, error: feedError } = await supabase.from('post_feed').select('*').in('id', ids)
      if (feedError) throw feedError
      const byId = new Map((data || []).map(post => [post.id, post]))
      posts = ids.map(id => byId.get(id)).filter(Boolean)
    }
  } else if (view === 'following') {
    const ids = page === 0 ? await loadFollowingIds(user.id) : cachedFollowingIds
    if (ids.length) {
      const { data, error: feedError } = await supabase.from('post_feed').select('*')
        .in('owner_id', ids).order('published_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
      if (feedError) throw feedError
      posts = data || []
    }
    const interactions = await loadPostInteractions(user.id, posts)
    return {
      posts,
      people: [],
      followingIds: ids,
      ...interactions,
      hasMore: posts.length === PAGE_SIZE,
    }
  } else {
    const { data, error } = await supabase.from('post_feed').select('*')
      .order('published_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
    if (error) throw error
    posts = data || []
  }

  const interactions = await loadPostInteractions(user.id, posts, savedPageIds)
  return {
    posts,
    people: [],
    followingIds: [],
    ...interactions,
    hasMore: view === 'saved'
      ? (savedPageIds?.length || 0) === PAGE_SIZE
      : posts.length === PAGE_SIZE,
  }
}

export function useCommunityData(user, view, searchTerm = '') {
  const queryClient = useQueryClient()
  const queryKey = communityKeys.view(user?.id || 'anonymous', view, searchTerm)
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam = 0 }) => {
      const cachedFollowingIds = pageParam > 0
        ? queryClient.getQueryData(queryKey)?.pages?.[0]?.followingIds || []
        : []
      return loadCommunityView(user, view, searchTerm, pageParam, cachedFollowingIds)
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => lastPage.hasMore ? allPages.length : undefined,
    enabled: Boolean(user),
    staleTime: 20_000,
    retry: 1,
    retryDelay: attempt => Math.min(1000 * (2 ** attempt), 5000),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const refreshFirstPage = useCallback(async () => {
    if (!user) return
    const current = queryClient.getQueryData(queryKey)
    const cachedFollowingIds = current?.pages?.[0]?.followingIds || []
    const freshPage = await loadCommunityView(user, view, searchTerm, 0, cachedFollowingIds)
    queryClient.setQueryData(queryKey, previous => {
      if (!previous?.pages?.length) return previous
      const cachedFirstPage = previous.pages[0]
      const mergeById = (freshItems = [], cachedItems = []) => {
        const freshIds = new Set(freshItems.map(item => item.id))
        return [...freshItems, ...cachedItems.filter(item => !freshIds.has(item.id))]
      }
      const freshPostIds = new Set((freshPage.posts || []).map(post => post.id))
      const keepOlderInteractions = ids => (ids || []).filter(id => !freshPostIds.has(id))
      const refreshedFirstPage = {
        ...cachedFirstPage,
        ...freshPage,
        posts: mergeById(freshPage.posts, cachedFirstPage.posts),
        people: mergeById(freshPage.people, cachedFirstPage.people),
        likedIds: [...new Set([...(freshPage.likedIds || []), ...keepOlderInteractions(cachedFirstPage.likedIds)])],
        savedIds: [...new Set([...(freshPage.savedIds || []), ...keepOlderInteractions(cachedFirstPage.savedIds)])],
      }
      return {
        ...previous,
        pages: [refreshedFirstPage, ...previous.pages.slice(1)],
        pageParams: previous.pageParams,
      }
    })
  }, [queryClient, queryKey, user, view, searchTerm])

  return { ...query, refreshFirstPage }
}
