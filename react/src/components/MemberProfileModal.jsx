import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Avatar } from './CommunityComponents'
import { memberProfileKey, useMemberProfile } from '../hooks/useMemberProfile'
import { communityKeys } from '../hooks/useCommunityData'
import { supabase } from '../lib/supabase'
import PhotoViewer from './PhotoViewer'

async function requestSignedMedia(mediaId) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/media-url`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ media_id: mediaId }),
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error || 'Media is unavailable.')
  return { full: payload.signed_url, thumbnail: payload.thumbnail_url || null }
}

function MemberMoment({ moment, ownerView }) {
  const cardRef = useRef(null)
  const [nearViewport, setNearViewport] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const [thumbnailUrl, setThumbnailUrl] = useState('')
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const [fullImageFailed, setFullImageFailed] = useState(false)
  const [imageError, setImageError] = useState('')
  const [viewerOpen, setViewerOpen] = useState(false)
  const unlocked = ownerView || Boolean(moment.image_unlocked_at) || moment.visibility === 'public' ||
    Number(moment.boost_total) >= Number(moment.boost_threshold)

  // Start signed-URL work shortly before the gallery card enters view.
  // Browsers without IntersectionObserver retain the safe eager fallback.
  useEffect(() => {
    const node = cardRef.current
    if (!node || !unlocked || !moment.media_id) return undefined
    if (!('IntersectionObserver' in window)) {
      setNearViewport(true)
      return undefined
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setNearViewport(true)
        observer.disconnect()
      }
    }, { rootMargin: '500px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [moment.media_id, unlocked])

  useEffect(() => {
    let cancelled = false
    setImageUrl('')
    setThumbnailUrl('')
    setThumbnailFailed(false)
    setFullImageFailed(false)
    setImageError('')
    if (!nearViewport || !unlocked || !moment.media_id) return undefined
    requestSignedMedia(moment.media_id)
      .then(urls => {
        if (!cancelled) {
          setImageUrl(urls.full)
          setThumbnailUrl(urls.thumbnail)
        }
      })
      .catch(error => { if (!cancelled) setImageError(error.message || 'Media unavailable.') })
    return () => { cancelled = true }
  }, [moment.media_id, nearViewport, unlocked])

  return <article ref={cardRef} className="member-moment">
    {unlocked && imageUrl && !fullImageFailed
      ? <button type="button" className="member-moment-media" onClick={() => setViewerOpen(true)} aria-label="Open moment">
          <img
            src={thumbnailUrl && !thumbnailFailed ? thumbnailUrl : imageUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => {
              if (thumbnailUrl && !thumbnailFailed) setThumbnailFailed(true)
              else { setFullImageFailed(true); setImageError('Image unavailable.') }
            }}
          />
          <span className="member-moment-open-hint">View</span>
        </button>
      : <div className={`member-moment-cover ${unlocked ? 'is-loading' : 'is-locked'}`}>
          {unlocked
            ? imageError || fullImageFailed ? <span className="member-moment-error">Image unavailable</span> : <span className="member-moment-loading" />
            : <><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg><span>Locked moment</span></>}
        </div>}
    {viewerOpen && imageUrl && <PhotoViewer imageUrl={imageUrl} mediaId={moment.media_id} postId={moment.id} caption={moment.caption} onClose={() => setViewerOpen(false)} />}
    <div className="member-moment-copy">
      <p>{moment.caption || 'Photo moment'}</p>
      <small>{new Date(moment.published_at || moment.created_at).toLocaleDateString()} · {Number(moment.boost_total || 0)} boosts · {unlocked ? 'Unlocked' : 'Locked'}</small>
    </div>
  </article>
}

export default function MemberProfileModal({ memberId, viewerId, onClose }) {
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useMemberProfile(viewerId, memberId)
  const [actionError, setActionError] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)
  const [momentsError, setMomentsError] = useState('')
  const [moments, setMoments] = useState([])
  const [hasMoreMoments, setHasMoreMoments] = useState(false)

  useEffect(() => {
    setMoments(data?.moments || [])
    setHasMoreMoments(Boolean(data && data.momentCount > (data.moments || []).length))
  }, [data])

  async function loadMoreMoments() {
    if (!data || loadingMore || !hasMoreMoments) return
    setLoadingMore(true)
    setMomentsError('')
    try {
      const from = moments.length
      const to = from + 11
      const { data: next, error: nextError } = await supabase
        .from('post_feed')
        .select('id,media_id,caption,visibility,boost_total,boost_threshold,image_unlocked_at,published_at,created_at,owner_boosts_received')
        .eq('owner_id', memberId)
        .order('published_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
      if (nextError) throw nextError
      setMoments(current => [...current, ...(next || [])])
      setHasMoreMoments((next || []).length === 12 && from + (next || []).length < data.momentCount)
    } catch (loadError) {
      setMomentsError(loadError.message || 'Could not load more moments.')
    } finally {
      setLoadingMore(false)
    }
  }

  const followMutation = useMutation({
    mutationFn: async isFollowing => {
      const result = isFollowing
        ? await supabase.from('follows').delete().eq('follower_id', viewerId).eq('followed_id', memberId)
        : await supabase.from('follows').insert({ follower_id: viewerId, followed_id: memberId })
      if (result.error) throw result.error
    },
    onMutate: async isFollowing => {
      await queryClient.cancelQueries({ queryKey: memberProfileKey(viewerId, memberId) })
      const previous = queryClient.getQueryData(memberProfileKey(viewerId, memberId))
      queryClient.setQueryData(memberProfileKey(viewerId, memberId), current => current
        ? { ...current, isFollowing: !isFollowing, followerCount: Math.max(0, current.followerCount + (isFollowing ? -1 : 1)) }
        : current)
      return { previous }
    },
    onError: (mutationError, _value, context) => {
      if (context?.previous) queryClient.setQueryData(memberProfileKey(viewerId, memberId), context.previous)
      setActionError(mutationError.message || 'Could not update follow.')
    },
    onSuccess: () => {
      setActionError('')
      queryClient.invalidateQueries({ queryKey: communityKeys.view(viewerId, 'following') })
      queryClient.invalidateQueries({ queryKey: communityKeys.view(viewerId, 'discover') })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
  })

  return <section className="member-profile-page" aria-labelledby="member-profile-title">
      <button type="button" className="button button-light member-profile-back" onClick={onClose}>← Back to community</button>
      <div className="member-profile-page-card">
      <header className="member-profile-dialog-header">
        <div><span className="eyebrow">COMMUNITY PROFILE</span><h1 id="member-profile-title">Member profile</h1></div>
      </header>
      {isLoading && <p className="member-profile-message">Loading profile…</p>}
      {error && <p className="member-profile-message error-text">{error.message || 'Could not load this profile.'}</p>}
      {data && <>
        <div className="member-profile-hero">
          <div className="member-profile-head">
            <Avatar url={data.profile.avatar_url} name={data.profile.display_name || data.profile.username || 'Member'} large />
            <div className="member-profile-identity">
              <strong>{data.profile.display_name || data.profile.username || 'Member'}</strong>
              <span>{data.profile.username ? `@${data.profile.username}` : 'Hot-noodles member'}</span>
            </div>
          </div>
          {data.profile.bio && <p className="member-profile-bio">{data.profile.bio}</p>}
          {memberId !== viewerId && <button type="button" className={data.isFollowing ? 'button button-light member-follow-button' : 'button button-primary member-follow-button'} disabled={followMutation.isPending} onClick={() => followMutation.mutate(data.isFollowing)}>
            {followMutation.isPending ? 'Updating…' : data.isFollowing ? 'Following' : 'Follow'}
          </button>}
        </div>
        <div className="member-profile-stats">
          <div className="member-profile-stat"><strong>{data.momentCount.toLocaleString()}</strong><span>Moments</span></div>
          <div className="member-profile-stat"><strong>{data.followerCount.toLocaleString()}</strong><span>Followers</span></div>
          <div className="member-profile-stat"><strong>{data.followingCount.toLocaleString()}</strong><span>Following</span></div>
          <div className="member-profile-stat"><strong>{Number(data.totalBoosts || 0).toLocaleString()}</strong><span>Boosts received</span></div>
        </div>
        {actionError && <p className="member-profile-message error-text">{actionError}</p>}
        <div className="member-moments-section-heading">
          <div><span className="eyebrow">THE GALLERY</span><h3 className="member-moments-heading">Published moments</h3></div>
          <span className="member-moments-count">{data.momentCount.toLocaleString()} total</span>
        </div>
        <div className="member-moments">
          {moments.length
            ? moments.map(moment => <MemberMoment key={moment.id} moment={moment} ownerView={memberId === viewerId} />)
            : <p className="member-profile-message">No published moments yet.</p>}
        </div>
        {momentsError && <p className="member-profile-message error-text">{momentsError}</p>}
        {hasMoreMoments && <button type="button" className="button button-light member-load-more" onClick={loadMoreMoments} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more moments'}</button>}
      </>}
      </div>
    </section>
}
