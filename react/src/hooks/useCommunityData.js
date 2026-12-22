import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

export const communityKeys = {
  all: userId => ['community', userId],
  view: (userId, view, searchTerm = '') => ['community', userId, view, ...(view === 'discover' ? [searchTerm] : [])],
}

async function loadCommunityView(user, view, searchTerm = '') {
  if (view === 'discover') {
    let peopleRequest = supabase.from('profiles').select('id,username,display_name,bio,avatar_url')
      .neq('id', user.id).order('created_at', { ascending: false }).limit(60)
    const term = searchTerm.trim()
    if (term) peopleRequest = peopleRequest.or(`username.ilike.%${term}%,display_name.ilike.%${term}%`)
    const [{ data: people, error: peopleError }, { data: links, error: linksError }] = await Promise.all([
      peopleRequest,
      supabase.from('follows').select('followed_id').eq('follower_id', user.id),
    ])
    if (peopleError) throw peopleError
    if (linksError) throw linksError
    return {
      people: people || [],
      followingIds: (links || []).map(link => link.followed_id),
      posts: [], likedIds: [], savedIds: [],
    }
  }

  let posts = []
  if (view === 'saved') {
    const { data: marks, error } = await supabase.from('bookmarks')
      .select('post_id,created_at').eq('user_id', user.id).order('created_at', { ascending: false })
    if (error) throw error
    const ids = (marks || []).map(mark => mark.post_id)
    if (ids.length) {
      const { data, error: feedError } = await supabase.from('post_feed').select('*').in('id', ids)
      if (feedError) throw feedError
      const byId = new Map((data || []).map(post => [post.id, post]))
      posts = ids.map(id => byId.get(id)).filter(Boolean)
    }
  } else if (view === 'following') {
    const { data: links, error } = await supabase.from('follows')
      .select('followed_id').eq('follower_id', user.id)
    if (error) throw error
    const ids = (links || []).map(link => link.followed_id)
    if (ids.length) {
      const { data, error: feedError } = await supabase.from('post_feed').select('*')
        .in('owner_id', ids).order('published_at', { ascending: false }).limit(30)
      if (feedError) throw feedError
      posts = data || []
    }
  } else {
    const { data, error } = await supabase.from('post_feed').select('*')
      .order('published_at', { ascending: false }).limit(30)
    if (error) throw error
    posts = data || []
  }

  const [{ data: likes, error: likesError }, { data: marks, error: marksError }] = await Promise.all([
    supabase.from('likes').select('post_id').eq('user_id', user.id),
    supabase.from('bookmarks').select('post_id').eq('user_id', user.id),
  ])
  if (likesError) throw likesError
  if (marksError) throw marksError
  return {
    posts,
    people: [],
    followingIds: [],
    likedIds: (likes || []).map(row => row.post_id),
    savedIds: (marks || []).map(row => row.post_id),
  }
}

export function useCommunityData(user, view, searchTerm = '') {
  return useQuery({
    queryKey: communityKeys.view(user?.id || 'anonymous', view, searchTerm),
    queryFn: () => loadCommunityView(user, view, searchTerm),
    enabled: Boolean(user),
    staleTime: 20_000,
  })
}
