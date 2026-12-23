import { useInfiniteQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

const PAGE_SIZE = 30

export const communityKeys = {
  all: userId => ['community', userId],
  view: (userId, view, searchTerm = '') => ['community', userId, view, ...(view === 'discover' ? [searchTerm] : [])],
}

async function loadCommunityView(user, view, searchTerm = '', page = 0) {
  const from = page * PAGE_SIZE
  const to = from + PAGE_SIZE - 1

  if (view === 'discover') {
    // Keep user text out of PostgREST filter syntax and treat LIKE wildcards literally.
    const term = searchTerm.trim().replace(/[(),."'\\]/g, ' ').replace(/\s+/g, ' ').replace(/[%_]/g, '\\$&')
    const pattern = '%' + term + '%'
    let peopleRequest = supabase.from('profiles').select('id,username,display_name,bio,avatar_url,created_at,is_private')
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
    let followingIds = []
    let likedIds = []
    let savedIds = []
    if (page === 0) {
      const [{ data: links, error: linksError }, { data: likes, error: likesError }, { data: marks, error: marksError }] = await Promise.all([
        supabase.from('follows').select('followed_id').eq('follower_id', user.id),
        supabase.from('likes').select('post_id').eq('user_id', user.id),
        supabase.from('bookmarks').select('post_id').eq('user_id', user.id),
      ])
      if (linksError) throw linksError
      if (likesError) throw likesError
      if (marksError) throw marksError
      followingIds = (links || []).map(link => link.followed_id)
      likedIds = (likes || []).map(row => row.post_id)
      savedIds = (marks || []).map(row => row.post_id)
    }
    const people = peopleResult.data || []
    const posts = postsResult.data || []
    return {
      people, posts, followingIds, likedIds, savedIds,
      hasMore: people.length === PAGE_SIZE || posts.length === PAGE_SIZE,
    }
  }

  let posts = []
  if (view === 'saved') {
    const { data: marks, error } = await supabase.from('bookmarks').select('post_id,created_at')
      .eq('user_id', user.id).order('created_at', { ascending: false }).range(from, to)
    if (error) throw error
    const ids = (marks || []).map(mark => mark.post_id)
    if (ids.length) {
      const { data, error: feedError } = await supabase.from('post_feed').select('*').in('id', ids)
      if (feedError) throw feedError
      const byId = new Map((data || []).map(post => [post.id, post]))
      posts = ids.map(id => byId.get(id)).filter(Boolean)
    }
  } else if (view === 'following') {
    const { data: links, error } = await supabase.from('follows').select('followed_id').eq('follower_id', user.id)
    if (error) throw error
    const ids = (links || []).map(link => link.followed_id)
    if (ids.length) {
      const { data, error: feedError } = await supabase.from('post_feed').select('*')
        .in('owner_id', ids).order('published_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
      if (feedError) throw feedError
      posts = data || []
    }
  } else {
    const { data, error } = await supabase.from('post_feed').select('*')
      .order('published_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
    if (error) throw error
    posts = data || []
  }

  let likedIds = []
  let savedIds = []
  if (page === 0) {
    const [{ data: likes, error: likesError }, { data: marks, error: marksError }] = await Promise.all([
      supabase.from('likes').select('post_id').eq('user_id', user.id),
      supabase.from('bookmarks').select('post_id').eq('user_id', user.id),
    ])
    if (likesError) throw likesError
    if (marksError) throw marksError
    likedIds = (likes || []).map(row => row.post_id)
    savedIds = (marks || []).map(row => row.post_id)
  }
  return { posts, people: [], followingIds: [], likedIds, savedIds, hasMore: posts.length === PAGE_SIZE }
}

export function useCommunityData(user, view, searchTerm = '') {
  return useInfiniteQuery({
    queryKey: communityKeys.view(user?.id || 'anonymous', view, searchTerm),
    queryFn: ({ pageParam = 0 }) => loadCommunityView(user, view, searchTerm, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => lastPage.hasMore ? allPages.length : undefined,
    enabled: Boolean(user),
    staleTime: 20_000,
  })
}
