import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

export const memberProfileKey = (viewerId, memberId) => ['member-profile', viewerId, memberId]

async function loadMemberProfile(viewerId, memberId) {
  const results = await Promise.all([
    supabase.from('profiles').select('id,username,display_name,bio,avatar_url,created_at').eq('id', memberId).maybeSingle(),
    supabase.from('posts').select('id', { count: 'exact', head: true }).eq('owner_id', memberId).eq('status', 'published'),
    supabase.from('follows').select('follower_id', { count: 'exact', head: true }).eq('followed_id', memberId),
    supabase.from('follows').select('followed_id', { count: 'exact', head: true }).eq('follower_id', memberId),
    supabase.from('profile_boost_totals').select('total_boosts').eq('owner_id', memberId).maybeSingle(),
    supabase.from('post_feed').select('id,media_id,caption,visibility,boost_total,boost_threshold,image_unlocked_at,published_at,created_at,owner_boosts_received').eq('owner_id', memberId).order('published_at', { ascending: false }).order('id', { ascending: false }).limit(12),
    supabase.from('follows').select('followed_id').eq('follower_id', viewerId).eq('followed_id', memberId).maybeSingle(),
  ])
  for (const result of results) if (result.error) throw result.error
  if (!results[0].data) throw new Error('This profile is unavailable.')
  return {
    profile: results[0].data,
    momentCount: results[1].count || 0,
    followerCount: results[2].count || 0,
    followingCount: results[3].count || 0,
    totalBoosts: Number(results[4].data?.total_boosts || 0),
    moments: results[5].data || [],
    isFollowing: Boolean(results[6].data),
  }
}

export function useMemberProfile(viewerId, memberId) {
  return useQuery({
    queryKey: memberProfileKey(viewerId, memberId),
    queryFn: () => loadMemberProfile(viewerId, memberId),
    enabled: Boolean(viewerId && memberId),
    retry: (failureCount, error) => error?.code !== 'PGRST116' && error?.message !== 'This profile is unavailable.' && failureCount < 2,
    staleTime: 15_000,
  })
}
