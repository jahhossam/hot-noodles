import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

export const memberProfileKey = (viewerId, memberId) => ['member-profile', viewerId, memberId]

async function loadMemberProfile(viewerId, memberId) {
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id,username,display_name,bio,avatar_url,website_url,created_at,is_private,banner_path,banner_position_x,banner_position_y')
    .eq('id', memberId)
    .maybeSingle()
  if (profileError) throw profileError
  if (!profile) throw new Error('This profile is unavailable.')

  const ownProfile = viewerId === memberId
  const [follow, request, momentsResult, momentCountResult, followersResult, followingResult, boostsResult, badgesResult, featuredResult] = await Promise.all([
    ownProfile ? Promise.resolve({ data: null, error: null }) : supabase.from('follows').select('followed_id').eq('follower_id', viewerId).eq('followed_id', memberId).maybeSingle(),
    ownProfile ? Promise.resolve({ data: null, error: null }) : supabase.from('follow_requests').select('id,status').eq('requester_id', viewerId).eq('recipient_id', memberId).eq('status', 'pending').maybeSingle(),
    supabase.from('post_feed').select('id,media_id,caption,visibility,boost_total,boost_threshold,image_unlocked_at,published_at,created_at,owner_boosts_received').eq('owner_id', memberId).order('published_at', { ascending: false }).order('id', { ascending: false }).limit(12),
    supabase.from('posts').select('id', { count: 'exact', head: true }).eq('owner_id', memberId).eq('status', 'published'),
    supabase.from('follows').select('follower_id', { count: 'exact', head: true }).eq('followed_id', memberId),
    supabase.from('follows').select('followed_id', { count: 'exact', head: true }).eq('follower_id', memberId),
    supabase.from('profile_boost_totals').select('total_boosts').eq('owner_id', memberId).maybeSingle(),
    supabase.from('profile_badges').select('id,badge_key,issued_at').eq('profile_id', memberId).is('revoked_at', null).order('issued_at', { ascending: true }),
    supabase.from('profile_featured_posts').select('post_id,position').eq('profile_id', memberId).order('position', { ascending: true }),
  ])
  for (const result of [follow, request, momentsResult, momentCountResult, followersResult, followingResult, boostsResult, badgesResult, featuredResult]) {
    if (result.error) throw result.error
  }
  const isFollowing = ownProfile || Boolean(follow.data)
  const hasPrivateAccess = ownProfile || !profile.is_private || isFollowing
  let bannerUrl = null
  if (hasPrivateAccess && profile.banner_path) {
    const { data: signedBanner } = await supabase.storage.from('profile-banners')
      .createSignedUrl(profile.banner_path, 1800)
    bannerUrl = signedBanner?.signedUrl || null
  }
  const collectionsQuery = hasPrivateAccess
    ? await supabase.from('profile_collections')
      .select('id,profile_id,name,description,cover_post_id,position,created_at')
      .eq('profile_id', memberId).order('position', { ascending: true })
    : { data: [], error: null }
  if (collectionsQuery.error) throw collectionsQuery.error
  const collectionRows = collectionsQuery.data || []
  let collections = []
  if (collectionRows.length) {
    const { data: collectionLinks, error: collectionLinksError } = await supabase
      .from('profile_collection_posts')
      .select('collection_id,post_id,position')
      .in('collection_id', collectionRows.map(collection => collection.id))
      .order('position', { ascending: true })
    if (collectionLinksError) throw collectionLinksError
    const postIds = [...new Set((collectionLinks || []).map(link => link.post_id))]
    let collectionMoments = []
    if (postIds.length) {
      const { data: posts, error: postsError } = await supabase.from('post_feed')
        .select('id,media_id,caption,visibility,boost_total,boost_threshold,image_unlocked_at,published_at,created_at,owner_boosts_received')
        .in('id', postIds)
      if (postsError) throw postsError
      collectionMoments = posts || []
    }
    const postsById = new Map(collectionMoments.map(moment => [moment.id, moment]))
    collections = collectionRows.map(collection => ({
      ...collection,
      moments: (collectionLinks || [])
        .filter(link => link.collection_id === collection.id)
        .sort((a, b) => a.position - b.position)
        .map(link => postsById.get(link.post_id) ? { ...postsById.get(link.post_id), collection_position: link.position } : null)
        .filter(Boolean),
      coverMoment: postsById.get(collection.cover_post_id) || null,
    }))
  }
  const socialLinksQuery = hasPrivateAccess
    ? await supabase.from('profile_social_links')
      .select('service_key,handle,position')
      .eq('profile_id', memberId).order('position', { ascending: true })
    : { data: [], error: null }
  if (socialLinksQuery.error) throw socialLinksQuery.error
  const socialLinks = socialLinksQuery.data || []
  const bioHighlightsQuery = hasPrivateAccess
    ? await supabase.from('profile_bio_highlights')
      .select('id,text,position')
      .eq('profile_id', memberId).order('position', { ascending: true })
    : { data: [], error: null }
  if (bioHighlightsQuery.error) throw bioHighlightsQuery.error
  const bioHighlights = bioHighlightsQuery.data || []
  const featuredRows = hasPrivateAccess ? featuredResult.data || [] : []
  let featuredMoments = []
  if (featuredRows.length) {
    const { data: featuredData, error: featuredError } = await supabase.from('post_feed').select('id,media_id,caption,visibility,boost_total,boost_threshold,image_unlocked_at,published_at,created_at,owner_boosts_received').in('id', featuredRows.map(row => row.post_id))
    if (featuredError) throw featuredError
    const featuredById = new Map((featuredData || []).map(moment => [moment.id, moment]))
    featuredMoments = featuredRows.map(row => featuredById.get(row.post_id) ? { ...featuredById.get(row.post_id), featured_position: row.position } : null).filter(Boolean)
  }
  return {
    profile,
    bannerUrl,
    badges: badgesResult.data || [],
    featuredMoments,
    collections,
    socialLinks,
    bioHighlights,
    featuredPostIds: featuredMoments.map(moment => moment.id),
    hasPrivateAccess,
    momentCount: hasPrivateAccess ? momentCountResult.count || 0 : 0,
    followerCount: hasPrivateAccess ? followersResult.count || 0 : 0,
    followingCount: hasPrivateAccess ? followingResult.count || 0 : 0,
    totalBoosts: hasPrivateAccess ? Number(boostsResult.data?.total_boosts || 0) : 0,
    moments: hasPrivateAccess ? momentsResult.data || [] : [],
    isFollowing,
    pendingFollowRequestId: request.data?.id || null,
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
