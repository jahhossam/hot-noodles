import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { usePostComments, useAddPostComment, useDeletePostComment } from '../hooks/usePostComments'
import { Avatar } from './CommunityComponents'
import { memberProfileKey, useMemberProfile } from '../hooks/useMemberProfile'
import { communityKeys } from '../hooks/useCommunityData'
import { supabase } from '../lib/supabase'
import PhotoViewer from './PhotoViewer'
import { SocialPlatformIcon, socialProfileUrl } from './ProfileSettingsModal'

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

function filterAndSortMoments(items, { query, filter, sort, memberId, viewerId }) {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  return items
    .filter(moment => !normalizedQuery || (moment.caption || '').toLocaleLowerCase().includes(normalizedQuery))
    .filter(moment => {
      if (filter === 'all') return true
      const unlocked = memberId === viewerId || Boolean(moment.image_unlocked_at) ||
        moment.visibility === 'public' || Number(moment.boost_total) >= Number(moment.boost_threshold)
      return filter === 'unlocked' ? unlocked : !unlocked
    })
    .sort((a, b) => {
      if (sort === 'oldest') return new Date(a.published_at || a.created_at) - new Date(b.published_at || b.created_at)
      if (sort === 'boosted') return Number(b.boost_total || 0) - Number(a.boost_total || 0)
      return new Date(b.published_at || b.created_at) - new Date(a.published_at || a.created_at)
    })
}

function MemberMoment({ moment, ownerView, onOpenViewer, isPinned = false, onTogglePin, pinBusy = false, featuredPosition = null, onMoveFeatured, moveBusy = false, featuredCount = 0, onToggleVisibility, visibilityBusy = false, selected = false, onSelect, onSaveDetails, detailsBusy = false, onDeleteMoment, deleteBusy = false }) {
  const [imageUrl, setImageUrl] = useState('')
  const [thumbnailUrl, setThumbnailUrl] = useState('')
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const [fullImageFailed, setFullImageFailed] = useState(false)
  const [imageError, setImageError] = useState('')
  const [nearViewport, setNearViewport] = useState(false)
  const [editingDetails, setEditingDetails] = useState(false)
  const [draftCaption, setDraftCaption] = useState(moment.caption || '')
  const [draftTarget, setDraftTarget] = useState(String(moment.boost_threshold || ''))
  const [detailsError, setDetailsError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const cardRef = useRef(null)
  const unlocked = ownerView || Boolean(moment.image_unlocked_at) || moment.visibility === 'public' ||
    Number(moment.boost_total) >= Number(moment.boost_threshold)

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
      ? <button type="button" className="member-moment-media" onClick={() => onOpenViewer(moment, imageUrl)} aria-label="Open moment">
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
    <div className="member-moment-copy">
      {ownerView && onSelect && <label className="member-moment-select"><input type="checkbox" checked={selected} onChange={() => onSelect?.(moment.id)} /><span>Select moment</span></label>}
      <p>{moment.caption || 'Photo moment'}</p>
      <small>{new Date(moment.published_at || moment.created_at).toLocaleDateString()} · {Number(moment.boost_total || 0)} boosts · {unlocked ? 'Unlocked' : 'Locked'}</small>
      {ownerView && <details className="member-moment-menu">
        <summary aria-label="Post management menu">••• <span>Manage post</span></summary>
        <div className="member-moment-menu-panel">
          <button type="button" onClick={() => { setDraftCaption(moment.caption || ''); setDraftTarget(String(moment.boost_threshold || '')); setDetailsError(''); setEditingDetails(true) }}>Edit caption &amp; boost target</button>
          <button type="button" disabled={pinBusy} onClick={() => onTogglePin?.(moment.id, isPinned)}>{isPinned ? 'Remove from featured' : 'Feature on profile'}</button>
          {isPinned && featuredPosition != null && <>
            <button type="button" disabled={moveBusy || featuredPosition <= 1} onClick={() => onMoveFeatured?.(moment.id, -1)}>Move featured earlier</button>
            <button type="button" disabled={moveBusy || featuredPosition >= featuredCount} onClick={() => onMoveFeatured?.(moment.id, 1)}>Move featured later</button>
          </>}
          <button type="button" disabled={visibilityBusy} onClick={() => onToggleVisibility?.(moment)}>{moment.visibility === 'public' ? 'Make locked' : 'Make public'}</button>
          <button type="button" className="is-danger" onClick={() => setConfirmDelete(true)}>Delete post</button>
        </div>
      </details>}
      {ownerView && confirmDelete && <div className="member-moment-delete-confirm" role="alertdialog" aria-label="Confirm post deletion">
        <strong>Delete this post?</strong>
        <p>This permanently removes the post from Hot-noodles. This cannot be undone.</p>
        <div><button type="button" onClick={() => setConfirmDelete(false)} disabled={deleteBusy}>Cancel</button><button type="button" className="is-danger" onClick={async () => { try { await onDeleteMoment?.(moment); setConfirmDelete(false) } catch (error) { setDetailsError(error.message || 'Could not delete this post.') } }} disabled={deleteBusy}>{deleteBusy ? 'Deleting…' : 'Delete permanently'}</button></div>
        {detailsError && <p className="member-moment-inline-error" role="alert">{detailsError}</p>}
      </div>}
      {ownerView && editingDetails && <form className="member-moment-inline-editor" onSubmit={async event => {
        event.preventDefault()
        const caption = draftCaption.trim()
        const targetText = draftTarget.trim()
        if (caption.length > 1200) { setDetailsError('Captions can contain up to 1,200 characters.'); return }
        if (!/^\d+$/.test(targetText) || !Number.isSafeInteger(Number(targetText)) || Number(targetText) < 1 || Number(targetText) > 1000000) {
          setDetailsError('Enter a whole-number boost target between 1 and 1,000,000.')
          return
        }
        setDetailsError('')
        try {
          await onSaveDetails?.(moment, { caption, boost_threshold: Number(targetText) })
          setEditingDetails(false)
        } catch (saveError) {
          setDetailsError(saveError.message || 'Could not save moment details.')
        }
      }}>
        <label><span>Caption</span><textarea rows={3} maxLength={1200} value={draftCaption} onChange={event => setDraftCaption(event.target.value)} /><small>{draftCaption.length}/1,200</small></label>
        <label><span>Boosts to unlock</span><input type="number" min="1" max="1000000" step="1" value={draftTarget} onChange={event => setDraftTarget(event.target.value)} required /></label>
        {detailsError && <p className="member-moment-inline-error" role="alert">{detailsError}</p>}
        <div><button type="button" onClick={() => setEditingDetails(false)} disabled={detailsBusy}>Cancel</button><button type="submit" disabled={detailsBusy}>{detailsBusy ? 'Saving…' : 'Save changes'}</button></div>
      </form>}
    </div>
  </article>
}

function ProfileCollectionCard({ collection, ownerView, onOpen, onMove, moveBusy, index, total }) {
  const [coverUrl, setCoverUrl] = useState('')
  const [coverError, setCoverError] = useState(false)
  const coverRef = useRef(null)
  const cover = collection.coverMoment || collection.moments?.[0] || null
  const unlocked = ownerView || (cover && (cover.visibility === 'public' || Boolean(cover.image_unlocked_at) || Number(cover.boost_total) >= Number(cover.boost_threshold)))
  useEffect(() => {
    let cancelled = false
    if (!cover?.media_id || !unlocked || coverUrl || !coverRef.current) return undefined
    const node = coverRef.current
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      requestSignedMedia(cover.media_id)
        .then(url => { if (!cancelled) setCoverUrl(url) })
        .catch(() => { if (!cancelled) setCoverError(true) })
    }, { rootMargin: '240px 0px' })
    observer.observe(node)
    return () => { cancelled = true; observer.disconnect() }
  }, [cover?.media_id, unlocked, coverUrl])
  return <article ref={coverRef} className="profile-collection-card">
    <button type="button" className="profile-collection-cover" onClick={onOpen} aria-label={`Open collection ${collection.name}`}>
      {coverUrl ? <img src={coverUrl} alt="" loading="lazy" /> : <span>{coverError ? 'Cover unavailable' : collection.name.slice(0, 1).toUpperCase()}</span>}
    </button>
    <div className="profile-collection-card-copy">
      <button type="button" className="profile-collection-card-title" onClick={onOpen}>{collection.name}</button>
      <small>{collection.moments?.length || 0} / 50 moments</small>
      {collection.description && <p>{collection.description}</p>}
      {ownerView && <div className="profile-collection-order">
        <button type="button" disabled={moveBusy || index <= 0} onClick={() => onMove?.(-1)} aria-label={`Move ${collection.name} earlier`}>↑</button>
        <button type="button" disabled={moveBusy || index >= total - 1} onClick={() => onMove?.(1)} aria-label={`Move ${collection.name} later`}>↓</button>
      </div>}
    </div>
  </article>
}

export default function MemberProfileModal({ memberId, viewerId, onClose, onOpenProfile }) {
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useMemberProfile(viewerId, memberId)
  const [actionError, setActionError] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)
  const [momentsError, setMomentsError] = useState('')
  const [moments, setMoments] = useState([])
  const [gallerySearch, setGallerySearch] = useState('')
  const [galleryFilter, setGalleryFilter] = useState('all')
  const [gallerySort, setGallerySort] = useState('newest')
  const [selectedMomentIds, setSelectedMomentIds] = useState([])
  const [hasMoreMoments, setHasMoreMoments] = useState(false)
  const [activeSection, setActiveSection] = useState('posts')
  const [selectedCollectionId, setSelectedCollectionId] = useState('')
  const [collectionTargetId, setCollectionTargetId] = useState('')
  const [collectionName, setCollectionName] = useState('')
  const [collectionDescription, setCollectionDescription] = useState('')
  const [editingCollectionId, setEditingCollectionId] = useState('')
  const [collectionError, setCollectionError] = useState('')
  const [collectionFormOpen, setCollectionFormOpen] = useState(false)
  const [shareMessage, setShareMessage] = useState('')
  const [audienceList, setAudienceList] = useState('')
  const [audienceSearch, setAudienceSearch] = useState('')
  const [selectedMoment, setSelectedMoment] = useState(null)
  const [viewerLoading, setViewerLoading] = useState(false)
  const [viewerError, setViewerError] = useState('')
  const [viewerComment, setViewerComment] = useState('')
  const [viewerActionMessage, setViewerActionMessage] = useState('')
  const activePostId = selectedMoment?.moment?.id || null
  const commentsQuery = usePostComments(activePostId, Boolean(activePostId))
  const addViewerComment = useAddPostComment(activePostId, viewerId)
  const deleteViewerComment = useDeletePostComment(activePostId, viewerId)
  const likedQuery = useQuery({
    queryKey: ['profile-viewer-like', viewerId, activePostId],
    enabled: Boolean(activePostId),
    queryFn: async () => {
      const { data: row, error: likeError } = await supabase.from('likes').select('post_id')
        .eq('post_id', activePostId).eq('user_id', viewerId).maybeSingle()
      if (likeError) throw likeError
      return Boolean(row)
    },
    staleTime: 10_000,
  })
  const likesCountQuery = useQuery({
    queryKey: ['profile-viewer-like-count', activePostId],
    enabled: Boolean(activePostId),
    queryFn: async () => {
      const { count, error: countError } = await supabase.from('likes').select('id', { count: 'exact', head: true }).eq('post_id', activePostId)
      if (countError) throw countError
      return count || 0
    },
    staleTime: 10_000,
  })
  const likeMutation = useMutation({
    mutationFn: async () => {
      if (!activePostId) return
      if (likedQuery.data) {
        const { error: removeError } = await supabase.from('likes').delete()
          .eq('post_id', activePostId).eq('user_id', viewerId)
        if (removeError) throw removeError
      } else {
        const { error: addError } = await supabase.from('likes').insert({ post_id: activePostId, user_id: viewerId })
        if (addError) throw addError
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['profile-viewer-like', viewerId, activePostId] })
      await queryClient.invalidateQueries({ queryKey: ['profile-viewer-like-count', activePostId] })
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
      setViewerActionMessage(likedQuery.data ? 'Like removed.' : 'You liked this moment.')
    },
    onError: error => setViewerActionMessage(error.message || 'Could not update like.'),
  })
  const boostMutation = useMutation({
    mutationFn: async () => {
      if (!activePostId) return null
      const { data: result, error: boostError } = await supabase.rpc('boost_post', {
        p_post_id: activePostId,
        p_idempotency_key: crypto.randomUUID(),
      })
      if (boostError) throw boostError
      return result
    },
    onSuccess: async result => {
      if (result && selectedMoment) {
        setMoments(current => current.map(item => item.id === activePostId
          ? { ...item, boost_total: result.boost_total, boost_threshold: result.boost_threshold, image_unlocked_at: result.image_unlocked_at, owner_boosts_received: result.owner_boosts_received }
          : item))
        setSelectedMoment(current => current ? { ...current, moment: { ...current.moment, boost_total: result.boost_total, boost_threshold: result.boost_threshold, image_unlocked_at: result.image_unlocked_at, owner_boosts_received: result.owner_boosts_received } } : current)
      }
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
      setViewerActionMessage('Boost recorded.')
    },
    onError: error => setViewerActionMessage(error.message || 'Could not boost this moment.'),
  })
  async function submitViewerComment(event) {
    event.preventDefault()
    const body = viewerComment.trim()
    if (!body || addViewerComment.isPending) return
    try {
      await addViewerComment.mutateAsync(body)
      setViewerComment('')
      setViewerActionMessage('Comment posted.')
    } catch (error) {
      setViewerActionMessage(error.message || 'Could not post comment.')
    }
  }


  const audienceQuery = useInfiniteQuery({
    queryKey: ['profile-audience', memberId, audienceList],
    enabled: Boolean(audienceList && data?.hasPrivateAccess),
    initialPageParam: 0,
    queryFn: async ({ pageParam = 0 }) => {
      const pageSize = 50
      const column = audienceList === 'followers' ? 'follower_id' : 'followed_id'
      const matchColumn = audienceList === 'followers' ? 'followed_id' : 'follower_id'
      const { data: links, error: linksError } = await supabase.from('follows')
        .select(column).eq(matchColumn, memberId)
        .order('created_at', { ascending: false }).order(column, { ascending: false })
        .range(pageParam * pageSize, pageParam * pageSize + pageSize - 1)
      if (linksError) throw linksError
      const ids = [...new Set((links || []).map(item => item[column]).filter(Boolean))]
      if (!ids.length) return { people: [], hasMore: false }
      const { data: profiles, error: profilesError } = await supabase.from('profiles')
        .select('id,username,display_name,avatar_url,bio,is_private').in('id', ids)
      if (profilesError) throw profilesError
      const byId = new Map((profiles || []).map(profile => [profile.id, profile]))
      return {
        people: ids.map(id => byId.get(id)).filter(Boolean),
        hasMore: (links || []).length === pageSize,
      }
    },
    getNextPageParam: (lastPage, pages) => lastPage.hasMore ? pages.length : undefined,
    staleTime: 15_000,
  })
  const audiencePeople = useMemo(() => audienceQuery.data?.pages.flatMap(page => page.people) || [], [audienceQuery.data])
  const visibleAudiencePeople = useMemo(() => {
    const term = audienceSearch.trim().toLocaleLowerCase()
    if (!term) return audiencePeople
    return audiencePeople.filter(person =>
      [person.display_name, person.username, person.bio].some(value => (value || '').toLocaleLowerCase().includes(term))
    )
  }, [audiencePeople, audienceSearch])

  const visibleMoments = useMemo(() => filterAndSortMoments(moments, {
    query: gallerySearch,
    filter: galleryFilter,
    sort: gallerySort,
    memberId,
    viewerId,
  }), [moments, gallerySearch, galleryFilter, gallerySort, memberId, viewerId])

  useEffect(() => {
    setMoments(data?.moments || [])
    setHasMoreMoments(Boolean(data && data.momentCount > (data.moments || []).length))
  }, [data])

  async function shareProfile() {
    const shareUrl = window.location.href
    const shareTitle = `${data?.profile?.display_name || data?.profile?.username || 'Hot-noodles member'} on Hot-noodles`
    try {
      if (navigator.share) {
        await navigator.share({ title: shareTitle, text: 'View this profile on Hot-noodles.', url: shareUrl })
        setShareMessage('Profile shared.')
        return
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl)
        setShareMessage('Profile link copied.')
        return
      }
      setShareMessage('Copy this profile link from your browser address bar.')
    } catch (shareError) {
      if (shareError?.name !== 'AbortError') setShareMessage('Could not share this profile. Copy the address from your browser.')
    }
  }

  async function loadMoreMoments() {
    if (!data || loadingMore || !hasMoreMoments || !data.hasPrivateAccess) return []
    setLoadingMore(true)
    setMomentsError('')
    try {
      const from = moments.length
      const { data: next, error: nextError } = await supabase
        .from('post_feed')
        .select('id,media_id,caption,visibility,boost_total,boost_threshold,image_unlocked_at,published_at,created_at,owner_boosts_received')
        .eq('owner_id', memberId)
        .order('published_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + 11)
      if (nextError) throw nextError
      const uniqueNext = (next || []).filter(item => !moments.some(existing => existing.id === item.id))
      setMoments(current => [...current, ...uniqueNext])
      setHasMoreMoments(from + (next || []).length < data.momentCount)
      return uniqueNext
    } catch (loadError) {
      setMomentsError(loadError.message || 'Could not load more moments.')
      return []
    } finally {
      setLoadingMore(false)
    }
  }


  function openMomentViewer(moment, imageUrl) {
    setViewerError('')
    setSelectedMoment({ moment, imageUrl })
  }

  async function moveMomentViewer(direction) {
    if (!selectedMoment || viewerLoading) return
    const currentId = selectedMoment.moment.id
    let orderedMoments = visibleMoments
    let currentIndex = orderedMoments.findIndex(item => item.id === currentId)
    let nextMoment = orderedMoments[currentIndex + direction]
    if (!nextMoment && direction > 0 && hasMoreMoments && !loadingMore) {
      const added = await loadMoreMoments()
      orderedMoments = filterAndSortMoments([...moments, ...added], {
        query: gallerySearch,
        filter: galleryFilter,
        sort: gallerySort,
        memberId,
        viewerId,
      })
      currentIndex = orderedMoments.findIndex(item => item.id === currentId)
      nextMoment = orderedMoments[currentIndex + direction]
    }
    if (!nextMoment) return
    const unlocked = memberId === viewerId || Boolean(nextMoment.image_unlocked_at) ||
      nextMoment.visibility === 'public' || Number(nextMoment.boost_total) >= Number(nextMoment.boost_threshold)
    if (!unlocked) {
      setViewerError('This moment is locked.')
      return
    }
    setViewerLoading(true)
    setViewerError('')
    try {
      const imageUrl = await requestSignedMedia(nextMoment.media_id)
      setSelectedMoment({ moment: nextMoment, imageUrl })
    } catch (error) {
      setViewerError(error.message || 'Could not open this moment.')
    } finally {
      setViewerLoading(false)
    }
  }

  const bulkVisibilityMutation = useMutation({
    mutationFn: async ({ postIds, visibility }) => {
      const { data: updatedCount, error: updateError } = await supabase.rpc('set_profile_posts_visibility', {
        p_post_ids: postIds,
        p_visibility: visibility,
      })
      if (updateError) throw updateError
      if (Number(updatedCount) !== postIds.length) throw new Error('The selected moments changed. Refresh and try again.')
      return visibility
    },
    onSuccess: async visibility => {
      setSelectedMomentIds([])
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
        queryClient.invalidateQueries({ queryKey: communityKeys.all(viewerId) }),
      ])
      setMoments(current => current.map(moment => selectedMomentIds.includes(moment.id) ? { ...moment, visibility } : moment))
      setMomentsError('')
    },
    onError: error => setMomentsError(error.message || 'Could not update selected moments.'),
  })

  const bulkUnfeatureMutation = useMutation({
    mutationFn: async postIds => {
      const { data: removed, error: removeError } = await supabase.rpc('unpin_profile_posts', { p_post_ids: postIds })
      if (removeError) throw removeError
      if (Number(removed) !== postIds.length) throw new Error('Some showcase selections changed. Refresh and review your profile.')
    },
    onSuccess: async () => {
      setSelectedMomentIds([])
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
      setMomentsError('')
    },
    onError: error => setMomentsError(error.message || 'Could not remove selected showcase moments.'),
  })

  function toggleMomentSelection(postId) {
    setSelectedMomentIds(current => current.includes(postId) ? current.filter(id => id !== postId) : [...current, postId])
  }

  function clearMomentSelection() {
    setSelectedMomentIds([])
  }

  function runBulkVisibility(visibility) {
    if (!selectedMomentIds.length || bulkVisibilityMutation.isPending || bulkUnfeatureMutation.isPending) return
    bulkVisibilityMutation.mutate({ postIds: [...selectedMomentIds], visibility })
  }

  function runBulkUnfeature() {
    if (!selectedMomentIds.length || bulkVisibilityMutation.isPending || bulkUnfeatureMutation.isPending) return
    const featuredIds = selectedMomentIds.filter(id => data?.featuredPostIds?.includes(id))
    if (!featuredIds.length) return
    bulkUnfeatureMutation.mutate(featuredIds)
  }

  const pinMutation = useMutation({
    mutationFn: async ({ postId, pinned }) => {
      const { error: pinError } = await supabase.rpc(pinned ? 'unpin_profile_post' : 'pin_profile_post', { p_post_id: postId })
      if (pinError) throw pinError
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
      setMomentsError('')
    },
    onError: error => setMomentsError(error.message || 'Could not update your profile showcase.'),
  })

  function toggleFeaturedPost(postId, pinned) {
    if (pinMutation.isPending) return
    pinMutation.mutate({ postId, pinned })
  }

  const reorderFeaturedMutation = useMutation({
    mutationFn: async postIds => {
      const { error: reorderError } = await supabase.rpc('reorder_profile_featured_posts', { p_post_ids: postIds })
      if (reorderError) throw reorderError
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
      setMomentsError('')
    },
    onError: error => setMomentsError(error.message || 'Could not reorder your featured moments.'),
  })

  const createCollectionMutation = useMutation({
    mutationFn: async ({ name, description }) => {
      const { data: id, error: createError } = await supabase.rpc('create_profile_collection', {
        p_name: name, p_description: description,
      })
      if (createError) throw createError
      return id
    },
    onSuccess: async () => {
      setCollectionName('')
      setCollectionDescription('')
      setCollectionFormOpen(false)
      setCollectionError('')
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
    },
    onError: error => setCollectionError(error.message || 'Could not create collection.'),
  })

  const updateCollectionMutation = useMutation({
    mutationFn: async ({ id, name, description }) => {
      const { data: updated, error: updateError } = await supabase.rpc('update_profile_collection', {
        p_collection_id: id, p_name: name, p_description: description,
      })
      if (updateError) throw updateError
      if (!updated) throw new Error('Collection not found or no longer editable.')
    },
    onSuccess: async () => {
      setEditingCollectionId('')
      setCollectionError('')
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
    },
    onError: error => setCollectionError(error.message || 'Could not update collection.'),
  })

  const deleteCollectionMutation = useMutation({
    mutationFn: async id => {
      const { data: removed, error: removeError } = await supabase.rpc('delete_profile_collection', { p_collection_id: id })
      if (removeError) throw removeError
      if (!removed) throw new Error('Collection not found.')
      return id
    },
    onSuccess: async id => {
      if (selectedCollectionId === id) setSelectedCollectionId('')
      if (collectionTargetId === id) setCollectionTargetId('')
      setCollectionError('')
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
    },
    onError: error => setCollectionError(error.message || 'Could not delete collection.'),
  })

  const addCollectionPostsMutation = useMutation({
    mutationFn: async ({ collectionId, postIds }) => {
      const { data: added, error: addError } = await supabase.rpc('add_profile_collection_posts', {
        p_collection_id: collectionId, p_post_ids: postIds,
      })
      if (addError) throw addError
      return Number(added || 0)
    },
    onSuccess: async added => {
      setSelectedMomentIds([])
      setCollectionError('')
      setMomentsError(added ? `${added} moment${added === 1 ? '' : 's'} added to collection.` : 'Those moments are already in this collection.')
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
    },
    onError: error => setMomentsError(error.message || 'Could not add selected moments.'),
  })

  const removeCollectionPostMutation = useMutation({
    mutationFn: async ({ collectionId, postId }) => {
      const { data: removed, error: removeError } = await supabase.rpc('remove_profile_collection_post', {
        p_collection_id: collectionId, p_post_id: postId,
      })
      if (removeError) throw removeError
      if (!removed) throw new Error('Moment is no longer in this collection.')
    },
    onSuccess: async () => {
      setCollectionError('')
      await queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) })
    },
    onError: error => setCollectionError(error.message || 'Could not remove moment from collection.'),
  })

  const setCollectionCoverMutation = useMutation({
    mutationFn: async ({ collectionId, postId }) => {
      const { error: coverError } = await supabase.rpc('set_profile_collection_cover', {
        p_collection_id: collectionId, p_post_id: postId,
      })
      if (coverError) throw coverError
    },
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
    onError: error => setCollectionError(error.message || 'Could not set collection cover.'),
  })

  const reorderCollectionsMutation = useMutation({
    mutationFn: async ids => {
      const { data: reordered, error: reorderError } = await supabase.rpc('reorder_profile_collections', { p_collection_ids: ids })
      if (reorderError) throw reorderError
      if (Number(reordered) !== ids.length) throw new Error('Collections changed. Refresh and try again.')
    },
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
    onError: error => setCollectionError(error.message || 'Could not reorder collections.'),
  })

  const reorderCollectionPostsMutation = useMutation({
    mutationFn: async ({ collectionId, postIds }) => {
      const { data: reordered, error: reorderError } = await supabase.rpc('reorder_profile_collection_posts', {
        p_collection_id: collectionId, p_post_ids: postIds,
      })
      if (reorderError) throw reorderError
      if (Number(reordered) !== postIds.length) throw new Error('Collection contents changed. Refresh and try again.')
    },
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
    onError: error => setCollectionError(error.message || 'Could not reorder collection moments.'),
  })

  const collections = data?.collections || []
  const selectedCollection = collections.find(collection => collection.id === selectedCollectionId) || null

  function moveCollection(collectionId, direction) {
    if (reorderCollectionsMutation.isPending) return
    const ordered = [...collections]
    const index = ordered.findIndex(collection => collection.id === collectionId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ordered.length) return
    ;[ordered[index], ordered[target]] = [ordered[target], ordered[index]]
    reorderCollectionsMutation.mutate(ordered.map(collection => collection.id))
  }

  function moveCollectionPost(postId, direction) {
    if (!selectedCollection || reorderCollectionPostsMutation.isPending) return
    const ordered = [...selectedCollection.moments]
    const index = ordered.findIndex(moment => moment.id === postId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ordered.length) return
    ;[ordered[index], ordered[target]] = [ordered[target], ordered[index]]
    reorderCollectionPostsMutation.mutate({ collectionId: selectedCollection.id, postIds: ordered.map(moment => moment.id) })
  }

  function addSelectedMomentsToCollection() {
    if (!collectionTargetId || !selectedMomentIds.length || addCollectionPostsMutation.isPending) return
    addCollectionPostsMutation.mutate({ collectionId: collectionTargetId, postIds: [...selectedMomentIds] })
  }

  const detailsMutation = useMutation({
    mutationFn: async ({ moment, details }) => {
      const { data: updated, error: updateError } = await supabase.from('posts')
        .update({ caption: details.caption, boost_threshold: details.boost_threshold })
        .eq('id', moment.id)
        .eq('owner_id', viewerId)
        .eq('status', 'published')
        .select('id,caption,boost_threshold,boost_total,image_unlocked_at')
        .maybeSingle()
      if (updateError) throw updateError
      if (!updated) throw new Error('This moment could not be updated. Refresh and try again.')
      return { id: moment.id, ...updated }
    },
    onSuccess: async updated => {
      setMoments(current => current.map(moment => moment.id === updated.id ? { ...moment, ...updated } : moment))
      setSelectedMoment(current => current?.moment?.id === updated.id
        ? { ...current, moment: { ...current.moment, ...updated } }
        : current)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
        queryClient.invalidateQueries({ queryKey: communityKeys.all(viewerId) }),
      ])
      setMomentsError('')
    },
    onError: error => setMomentsError(error.message || 'Could not save moment details.'),
  })

  function saveMomentDetails(moment, details) {
    return detailsMutation.mutateAsync({ moment, details })
  }

  const deleteMomentMutation = useMutation({
    mutationFn: async moment => {
      if (!moment.media_id) throw new Error('Media reference is missing; this post cannot be safely deleted here.')
      const { data: media, error: mediaError } = await supabase.from('media_objects')
        .select('id,bucket_name,object_key,storage_provider,owner_id')
        .eq('id', moment.media_id).eq('owner_id', viewerId).maybeSingle()
      if (mediaError) throw mediaError
      if (!media) throw new Error('Could not verify ownership of this post’s media.')
      const { count: referenceCount, error: referenceError } = await supabase.from('posts')
        .select('id', { count: 'exact', head: true }).eq('media_id', moment.media_id)
      if (referenceError) throw referenceError
      const { data: deleted, error: deleteError } = await supabase.from('posts').delete()
        .eq('id', moment.id).eq('owner_id', viewerId).select('id').maybeSingle()
      if (deleteError) throw deleteError
      if (!deleted) throw new Error('Post not found or you do not own it.')
      if (referenceCount === 1 && media.storage_provider === 'supabase') {
        const { error: storageError } = await supabase.storage.from(media.bucket_name).remove([media.object_key])
        if (storageError) return { postId: moment.id, warning: 'Post deleted, but its unused media file still needs storage cleanup.' }
        const { error: recordError } = await supabase.from('media_objects').delete().eq('id', media.id).eq('owner_id', viewerId)
        if (recordError) return { postId: moment.id, warning: 'Post deleted, but its media record still needs cleanup.' }
      } else if (referenceCount === 1) {
        return { postId: moment.id, warning: 'Post deleted. Its external media provider still needs cleanup.' }
      }
      return { postId: moment.id }
    },
    onSuccess: async result => {
      setMoments(current => current.filter(moment => moment.id !== result.postId))
      setSelectedMoment(current => current?.moment?.id === result.postId ? null : current)
      setSelectedMomentIds(current => current.filter(id => id !== result.postId))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
        queryClient.invalidateQueries({ queryKey: communityKeys.all(viewerId) }),
      ])
      setMomentsError(result.warning || '')
    },
    onError: error => setMomentsError(error.message || 'Could not delete this post.'),
  })

  function deleteMoment(moment) {
    return deleteMomentMutation.mutateAsync(moment)
  }

  const visibilityMutation = useMutation({
    mutationFn: async moment => {
      const nextVisibility = moment.visibility === 'public' ? 'locked' : 'public'
      if (nextVisibility === 'locked' && !(Number(moment.boost_threshold) > 0)) {
        throw new Error('This moment needs a boost target before it can be locked. Edit its boost target first.')
      }
      const { data: updated, error: updateError } = await supabase
        .from('posts')
        .update({ visibility: nextVisibility })
        .eq('id', moment.id)
        .eq('owner_id', viewerId)
        .eq('status', 'published')
        .select('id,visibility')
        .maybeSingle()
      if (updateError) throw updateError
      if (!updated) throw new Error('This moment could not be updated. Refresh and try again.')
      return { postId: moment.id, visibility: updated.visibility }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
        queryClient.invalidateQueries({ queryKey: communityKeys.all(viewerId) }),
      ])
      setMomentsError('')
    },
    onError: error => setMomentsError(error.message || 'Could not change moment visibility.'),
  })

  function toggleMomentVisibility(moment) {
    if (visibilityMutation.isPending) return
    visibilityMutation.mutate(moment)
  }

  function moveFeaturedPost(postId, direction) {
    if (reorderFeaturedMutation.isPending || pinMutation.isPending) return
    const ordered = [...(data?.featuredMoments || [])]
    const index = ordered.findIndex(moment => moment.id === postId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ordered.length) return
    ;[ordered[index], ordered[target]] = [ordered[target], ordered[index]]
    reorderFeaturedMutation.mutate(ordered.map(moment => moment.id))
  }

  const followMutation = useMutation({
    mutationFn: async () => {
      if (data.isFollowing && memberId !== viewerId) {
        const { error: removeError } = await supabase.from('follows').delete()
          .eq('follower_id', viewerId).eq('followed_id', memberId)
        if (removeError) throw removeError
        return
      }
      if (data.profile.is_private) {
        const rpcName = data.pendingFollowRequestId ? 'cancel_follow_request' : 'request_follow'
        const args = data.pendingFollowRequestId
          ? { p_request_id: data.pendingFollowRequestId }
          : { p_target_id: memberId }
        const { error: requestError } = await supabase.rpc(rpcName, args)
        if (requestError) throw requestError
        return
      }
      const { error: addError } = await supabase.from('follows').insert({ follower_id: viewerId, followed_id: memberId })
      if (addError) throw addError
    },
    onError: mutationError => setActionError(mutationError.message || 'Could not update follow.'),
    onSuccess: async () => {
      setActionError('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memberProfileKey(viewerId, memberId) }),
        queryClient.invalidateQueries({ queryKey: communityKeys.view(viewerId, 'following') }),
        queryClient.invalidateQueries({ queryKey: communityKeys.view(viewerId, 'discover') }),
      ])
    },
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
        {data.bannerUrl && <div className="member-profile-banner">
          <img src={data.bannerUrl} alt="" loading="lazy" style={{ objectPosition: `${data.profile.banner_position_x ?? 50}% ${data.profile.banner_position_y ?? 50}%` }} />
        </div>}
        <div className="member-profile-hero">
          <div className="member-profile-head">
            <Avatar url={data.profile.avatar_url} name={data.profile.display_name || data.profile.username || 'Member'} large />
            <div className="member-profile-identity">
              <strong>{data.profile.display_name || data.profile.username || 'Member'}</strong>
              <span>{data.profile.username ? `@${data.profile.username}` : 'Hot-noodles member'}</span>
            </div>
          </div>
          {data.profile.bio && <p className="member-profile-bio">{data.profile.bio}</p>}
          {data.bioHighlights?.length > 0 && <ul className="member-profile-bio-highlights" aria-label="Profile highlights">
            {data.bioHighlights.map(item => <li key={item.id}>{item.text}</li>)}
          </ul>}
          {data.socialLinks?.length > 0 && <nav className="member-profile-social-links" aria-label="Social media links">
            {data.socialLinks.map(link => {
              const href = socialProfileUrl(link.service_key, link.handle)
              if (!href) return null
              const labels = { instagram: 'Instagram', tiktok: 'TikTok', whatsapp: 'WhatsApp', telegram: 'Telegram', youtube: 'YouTube', x: 'X', facebook: 'Facebook', linkedin: 'LinkedIn' }
              return <a key={link.service_key} href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${labels[link.service_key] || 'social'} profile`} title={labels[link.service_key] || 'Social profile'}>
                <SocialPlatformIcon service={link.service_key} size={21} />
              </a>
            })}
          </nav>}
          <div className="member-profile-actions">
            {memberId !== viewerId && <button type="button" className={data.isFollowing ? 'button button-light member-follow-button' : 'button button-primary member-follow-button'} disabled={followMutation.isPending} onClick={() => followMutation.mutate()}>
              {followMutation.isPending ? 'Updating…' : data.isFollowing ? 'Following · Unfollow' : data.profile.is_private ? data.pendingFollowRequestId ? 'Requested · Cancel' : 'Request to follow' : 'Follow'}
            </button>}
            <button type="button" className="button button-light member-share-button" onClick={shareProfile}>↗ Share profile</button>
          </div>
          {shareMessage && <p className="member-profile-share-feedback" role="status">{shareMessage}</p>}
        </div>
        {actionError && <p className="member-profile-message error-text">{actionError}</p>}
        {data.hasPrivateAccess ? <>
        <nav className="member-profile-tabs" aria-label="Profile sections">
          <button type="button" className={activeSection === 'posts' ? 'is-active' : ''} aria-current={activeSection === 'posts' ? 'page' : undefined} onClick={() => { setSelectedCollectionId(''); setActiveSection('posts') }}>Posts</button>
          <button type="button" className={activeSection === 'collections' ? 'is-active' : ''} aria-current={activeSection === 'collections' ? 'page' : undefined} onClick={() => setActiveSection('collections')}>Collections</button>
          <button type="button" className={activeSection === 'about' ? 'is-active' : ''} aria-current={activeSection === 'about' ? 'page' : undefined} onClick={() => setActiveSection('about')}>About</button>
        </nav>
        {activeSection === 'posts' ? <>
        <div className="member-profile-stats">
          <div className="member-profile-stat"><strong>{data.momentCount.toLocaleString()}</strong><span>Moments</span></div>
          <button type="button" className="member-profile-stat member-profile-stat-button" onClick={() => { setAudienceSearch(''); setAudienceList('followers') }} aria-label={`View ${data.followerCount} followers`}><strong>{data.followerCount.toLocaleString()}</strong><span>Followers</span></button>
          <button type="button" className="member-profile-stat member-profile-stat-button" onClick={() => { setAudienceSearch(''); setAudienceList('following') }} aria-label={`View ${data.followingCount} following`}><strong>{data.followingCount.toLocaleString()}</strong><span>Following</span></button>
          <div className="member-profile-stat"><strong>{Number(data.totalBoosts || 0).toLocaleString()}</strong><span>Boosts received</span></div>
        </div>
        {data.featuredMoments?.length > 0 && <section className="member-featured-showcase" aria-labelledby="member-featured-title">
          <div className="member-featured-heading">
            <div><span className="eyebrow">PROFILE SHOWCASE</span><h3 id="member-featured-title">Featured moments</h3></div>
            <span>{data.featuredMoments.length}/3</span>
          </div>
          <div className="member-moments member-featured-grid">
            {data.featuredMoments.map((moment, index) => <MemberMoment key={moment.id} moment={moment} ownerView={memberId === viewerId} isPinned onTogglePin={toggleFeaturedPost} pinBusy={pinMutation.isPending} featuredPosition={index + 1} featuredCount={data.featuredMoments.length} onMoveFeatured={moveFeaturedPost} moveBusy={reorderFeaturedMutation.isPending || pinMutation.isPending} onToggleVisibility={toggleMomentVisibility} visibilityBusy={visibilityMutation.isPending} onSaveDetails={saveMomentDetails} detailsBusy={detailsMutation.isPending} onDeleteMoment={deleteMoment} deleteBusy={deleteMomentMutation.isPending} onOpenViewer={openMomentViewer} />)}
          </div>
        </section>}
        <div className="member-moments-section-heading">
          <div><span className="eyebrow">THE GALLERY</span><h3 className="member-moments-heading">Published moments</h3></div>
          <span className="member-moments-count">{data.momentCount.toLocaleString()} total</span>
        </div>
        {memberId === viewerId && <section className="member-bulk-toolbar" aria-label="Bulk gallery management">
          <div className="member-bulk-toolbar-heading">
            <strong>Manage multiple moments</strong>
            <span>{selectedMomentIds.length} selected</span>
          </div>
          <div className="member-bulk-toolbar-actions">
            <button type="button" className="button button-light" onClick={() => setSelectedMomentIds(visibleMoments.map(moment => moment.id))} disabled={!visibleMoments.length}>Select visible</button>
            <button type="button" className="button button-light" onClick={clearMomentSelection} disabled={!selectedMomentIds.length}>Clear selection</button>
            <button type="button" className="button button-light" onClick={() => runBulkVisibility('public')} disabled={!selectedMomentIds.length || bulkVisibilityMutation.isPending || bulkUnfeatureMutation.isPending}>Make public</button>
            <button type="button" className="button button-light" onClick={() => runBulkVisibility('locked')} disabled={!selectedMomentIds.length || bulkVisibilityMutation.isPending || bulkUnfeatureMutation.isPending}>Make locked</button>
            <button type="button" className="button button-light" onClick={runBulkUnfeature} disabled={!selectedMomentIds.some(id => data.featuredPostIds?.includes(id)) || bulkVisibilityMutation.isPending || bulkUnfeatureMutation.isPending}>Remove from showcase</button>
            {collections.length > 0 && <label className="profile-collection-bulk-add"><span>Add selected to</span><select value={collectionTargetId} onChange={event => setCollectionTargetId(event.target.value)} aria-label="Choose a collection"><option value="">Choose collection…</option>{collections.map(collection => <option key={collection.id} value={collection.id}>{collection.name}</option>)}</select><button type="button" className="button button-light" onClick={addSelectedMomentsToCollection} disabled={!collectionTargetId || !selectedMomentIds.length || addCollectionPostsMutation.isPending}>{addCollectionPostsMutation.isPending ? 'Adding…' : 'Add selected'}</button></label>}
          </div>
          {(bulkVisibilityMutation.isPending || bulkUnfeatureMutation.isPending) && <small role="status">Updating selected moments…</small>}
          <small>Bulk actions affect selected published posts only. Removing from showcase never deletes a post.</small>
        </section>}
        <div className="member-gallery-tools" aria-label="Search and organise gallery">
          <label className="member-gallery-search">
            <span className="sr-only">Search captions in loaded moments</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></svg>
            <input type="search" value={gallerySearch} onChange={event => setGallerySearch(event.target.value)} placeholder="Search captions…" />
            {gallerySearch && <button type="button" onClick={() => setGallerySearch('')} aria-label="Clear gallery search">×</button>}
          </label>
          <div className="member-gallery-control-row">
            <div className="member-gallery-filters" role="group" aria-label="Filter moments">
              {['all', 'unlocked', 'locked'].map(filter => <button key={filter} type="button" className={galleryFilter === filter ? 'is-active' : ''} aria-pressed={galleryFilter === filter} onClick={() => setGalleryFilter(filter)}>{filter === 'all' ? 'All' : filter === 'unlocked' ? 'Unlocked' : 'Locked'}</button>)}
            </div>
            <label className="member-gallery-sort">Sort
              <select value={gallerySort} onChange={event => setGallerySort(event.target.value)} aria-label="Sort gallery moments">
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="boosted">Most boosted</option>
              </select>
            </label>
          </div>
          <p className="member-gallery-scope">Showing {visibleMoments.length} of {moments.length} loaded moments{hasMoreMoments ? ' · load more to search the rest' : ''}</p>
        </div>
        <div className="member-moments">
          {visibleMoments.length
            ? visibleMoments.map(moment => <MemberMoment key={moment.id} moment={moment} ownerView={memberId === viewerId} isPinned={Boolean(data.featuredPostIds?.includes(moment.id))} onTogglePin={toggleFeaturedPost} pinBusy={pinMutation.isPending} onToggleVisibility={toggleMomentVisibility} visibilityBusy={visibilityMutation.isPending} selected={selectedMomentIds.includes(moment.id)} onSelect={toggleMomentSelection} onSaveDetails={saveMomentDetails} detailsBusy={detailsMutation.isPending} onDeleteMoment={deleteMoment} deleteBusy={deleteMomentMutation.isPending} onOpenViewer={openMomentViewer} />)
            : <p className="member-profile-message">{moments.length ? 'No moments match these search and filter settings.' : 'No published moments yet.'}</p>}
        </div>
        {momentsError && <p className="member-profile-message error-text">{momentsError}</p>}
        {hasMoreMoments && <button type="button" className="button button-light member-load-more" onClick={loadMoreMoments} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more moments'}</button>}
        </> : activeSection === 'collections' ? <section className="member-collections-section" aria-label="Profile collections">
          <div className="member-collections-heading">
            <div><span className="eyebrow">CURATED GALLERIES</span><h3>{selectedCollection ? selectedCollection.name : 'Collections'}</h3></div>
            {memberId === viewerId && !selectedCollection && <button type="button" className="button button-primary" onClick={() => { setCollectionFormOpen(value => !value); setCollectionError('') }} disabled={collections.length >= 12 && !collectionFormOpen}>{collectionFormOpen ? 'Close' : collections.length >= 12 ? '12 collections reached' : '+ New collection'}</button>}
          </div>
          {memberId === viewerId && collectionFormOpen && !selectedCollection && <form className="profile-collection-form" onSubmit={event => { event.preventDefault(); createCollectionMutation.mutate({ name: collectionName, description: collectionDescription }) }}>
            <label>Collection name<input value={collectionName} onChange={event => setCollectionName(event.target.value)} maxLength={40} placeholder="e.g. Travel, Portraits, Behind the scenes" required /></label>
            <label>Description <span>(optional)</span><textarea value={collectionDescription} onChange={event => setCollectionDescription(event.target.value)} maxLength={160} rows={2} placeholder="A short note about this collection" /></label>
            <small>{collectionName.trim().length}/40 · {collectionDescription.length}/160</small>
            {collectionError && <p className="member-profile-message error-text" role="alert">{collectionError}</p>}
            <div><button type="button" className="button button-light" onClick={() => { setCollectionFormOpen(false); setCollectionName(''); setCollectionDescription('') }}>Cancel</button><button type="submit" className="button button-primary" disabled={!collectionName.trim() || createCollectionMutation.isPending}>{createCollectionMutation.isPending ? 'Creating…' : 'Create collection'}</button></div>
          </form>}
          {selectedCollection ? <>
            <div className="profile-collection-detail-heading">
              <button type="button" className="button button-light" onClick={() => { setSelectedCollectionId(''); setEditingCollectionId(''); setCollectionError('') }}>← All collections</button>
              <span>{selectedCollection.moments.length} / 50 moments</span>
            </div>
            {editingCollectionId === selectedCollection.id
              ? <form className="profile-collection-form" onSubmit={event => { event.preventDefault(); updateCollectionMutation.mutate({ id: selectedCollection.id, name: collectionName, description: collectionDescription }) }}>
                  <label>Collection name<input value={collectionName} onChange={event => setCollectionName(event.target.value)} maxLength={40} required /></label>
                  <label>Description <span>(optional)</span><textarea value={collectionDescription} onChange={event => setCollectionDescription(event.target.value)} maxLength={160} rows={2} /></label>
                  {collectionError && <p className="member-profile-message error-text" role="alert">{collectionError}</p>}
                  <div><button type="button" className="button button-light" onClick={() => setEditingCollectionId('')}>Cancel</button><button type="submit" className="button button-primary" disabled={updateCollectionMutation.isPending}>{updateCollectionMutation.isPending ? 'Saving…' : 'Save collection'}</button></div>
                </form>
              : <div className="profile-collection-detail-actions">
                  {selectedCollection.description && <p>{selectedCollection.description}</p>}
                  {memberId === viewerId && <>
                    <button type="button" className="button button-light" onClick={() => { setCollectionName(selectedCollection.name); setCollectionDescription(selectedCollection.description || ''); setEditingCollectionId(selectedCollection.id); setCollectionError('') }}>Edit details</button>
                    <button type="button" className="button button-light is-danger" onClick={() => { if (window.confirm(`Delete “${selectedCollection.name}”? Its posts will remain in your gallery.`)) deleteCollectionMutation.mutate(selectedCollection.id) }} disabled={deleteCollectionMutation.isPending}>Delete collection</button>
                  </>}
                </div>}
            {collectionError && editingCollectionId !== selectedCollection.id && <p className="member-profile-message error-text" role="alert">{collectionError}</p>}
            <div className="member-moments profile-collection-moments">
              {selectedCollection.moments.length ? selectedCollection.moments.map((moment, index) => <div className="profile-collection-moment" key={moment.id}>
                <MemberMoment moment={moment} ownerView={memberId === viewerId} isPinned={Boolean(data.featuredPostIds?.includes(moment.id))} onTogglePin={toggleFeaturedPost} pinBusy={pinMutation.isPending} onToggleVisibility={toggleMomentVisibility} visibilityBusy={visibilityMutation.isPending} onSaveDetails={saveMomentDetails} detailsBusy={detailsMutation.isPending} onDeleteMoment={deleteMoment} deleteBusy={deleteMomentMutation.isPending} onOpenViewer={openMomentViewer} />
                {memberId === viewerId && <div className="profile-collection-moment-actions">
                  <button type="button" onClick={() => setCollectionCoverMutation.mutate({ collectionId: selectedCollection.id, postId: moment.id })} disabled={setCollectionCoverMutation.isPending || selectedCollection.cover_post_id === moment.id}>{selectedCollection.cover_post_id === moment.id ? '✓ Cover image' : 'Set as cover'}</button>
                  <button type="button" onClick={() => moveCollectionPost(moment.id, -1)} disabled={reorderCollectionPostsMutation.isPending || index === 0}>↑</button>
                  <button type="button" onClick={() => moveCollectionPost(moment.id, 1)} disabled={reorderCollectionPostsMutation.isPending || index === selectedCollection.moments.length - 1}>↓</button>
                  <button type="button" className="is-danger" onClick={() => removeCollectionPostMutation.mutate({ collectionId: selectedCollection.id, postId: moment.id })} disabled={removeCollectionPostMutation.isPending}>Remove</button>
                </div>}
              </div>) : <p className="member-profile-message">This collection is empty. Select moments in Posts and add them here.</p>}
            </div>
          </> : <>
            {collections.length
              ? <div className="profile-collections-grid">
                  {collections.map((collection, index) => <ProfileCollectionCard key={collection.id} collection={collection} ownerView={memberId === viewerId} onOpen={() => setSelectedCollectionId(collection.id)} onMove={direction => moveCollection(collection.id, direction)} moveBusy={reorderCollectionsMutation.isPending} index={index} total={collections.length} />)}
                </div>
              : <p className="member-profile-message">{memberId === viewerId ? 'Create your first collection to organise your published moments.' : 'No collections have been added yet.'}</p>}
          </>}
          {collectionError && !selectedCollection && <p className="member-profile-message error-text" role="alert">{collectionError}</p>}
        </section> : <section className="member-profile-about" aria-label="About this member">
          <div><span>Display name</span><strong>{data.profile.display_name || 'Not provided'}</strong></div>
          <div><span>Username</span><strong>{data.profile.username ? `@${data.profile.username}` : 'Not set'}</strong></div>
          <div><span>About</span><strong className="member-profile-about-bio">{data.profile.bio || 'This member has not added a bio yet.'}</strong></div>
          <div><span>Website</span><strong>{data.profile.website_url ? <a href={data.profile.website_url} target="_blank" rel="noopener noreferrer">{data.profile.website_url.replace(/^https?:\/\//i, '').replace(/\/$/, '')}</a> : 'Not added'}</strong></div>
          <div><span>Member since</span><strong>{data.profile.created_at ? new Date(data.profile.created_at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'Hot-noodles member'}</strong></div>
          <div><span>Account visibility</span><strong>{data.profile.is_private ? 'Private account' : 'Public account'}</strong></div>
        </section>}
        </> : <section className="member-private-notice" aria-label="Private account">
          <span className="member-private-lock" aria-hidden="true">◈</span>
          <strong>This account is private</strong>
          <p>Follow requests need approval before this account’s moments and audience details become visible.</p>
        </section>}

      </>}
      </div>
        {audienceList && <div className="member-audience-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setAudienceList('') }}>
          <section className="member-audience-panel" role="dialog" aria-modal="true" aria-labelledby="member-audience-title">
            <header><h2 id="member-audience-title">{audienceList === 'followers' ? 'Followers' : 'Following'}</h2><button type="button" onClick={() => setAudienceList('')} aria-label="Close list">×</button></header>
            {audienceQuery.isLoading ? <p className="member-profile-message">Loading people…</p>
              : audienceQuery.isError ? <p className="member-profile-message error-text">{audienceQuery.error.message || 'Could not load this list.'}</p>
              : <div className="member-audience-content">
                <label className="member-audience-search">
                  <span className="sr-only">Search {audienceList}</span>
                  <input type="search" value={audienceSearch} onChange={event => setAudienceSearch(event.target.value)} placeholder={`Search ${audienceList}…`} />
                  {audienceSearch && <button type="button" onClick={() => setAudienceSearch('')} aria-label="Clear search">×</button>}
                </label>
                {visibleAudiencePeople.length ? <div className="member-audience-list">
                  {visibleAudiencePeople.map(person => {
                    const name = person.display_name || person.username || 'Member'
                    return <button type="button" className="member-audience-person" key={person.id} onClick={() => { setAudienceList(''); onOpenProfile?.(person.id) }}>
                      <Avatar url={person.avatar_url} name={name} />
                      <span><strong>{name}</strong><small>{person.username ? `@${person.username}` : 'Hot-noodles member'}</small></span>
                      <span className="member-audience-chevron">›</span>
                    </button>
                  })}
                </div> : <p className="member-profile-message">{audiencePeople.length ? 'No accounts match your search.' : `No ${audienceList} yet.`}</p>}
                {audienceQuery.hasNextPage && <button type="button" className="button button-light member-audience-load-more" onClick={() => audienceQuery.fetchNextPage()} disabled={audienceQuery.isFetchingNextPage}>{audienceQuery.isFetchingNextPage ? 'Loading…' : 'Load more'}</button>}
              </div>}
          </section>
        </div>}
      {selectedMoment && <PhotoViewer imageUrl={selectedMoment.imageUrl} mediaId={selectedMoment.moment.media_id} postId={selectedMoment.moment.id} caption={selectedMoment.moment.caption} currentIndex={visibleMoments.findIndex(item => item.id === selectedMoment.moment.id)} totalCount={visibleMoments.length} onPrevious={() => moveMomentViewer(-1)} onNext={() => moveMomentViewer(1)} navigationDisabled={viewerLoading} navigationError={viewerError} onClose={() => { setSelectedMoment(null); setViewerError(''); setViewerActionMessage('') }} footer={<div className="photo-viewer-social">
          <div className="photo-viewer-actions">
            <button type="button" className={likedQuery.data ? 'is-liked' : ''} onClick={() => likeMutation.mutate()} disabled={likedQuery.isLoading || likeMutation.isPending} aria-pressed={Boolean(likedQuery.data)}>♥ {likedQuery.data ? 'Liked' : 'Like'}</button>
            <span>{Number(likesCountQuery.data || 0).toLocaleString()} likes</span>
            <button type="button" onClick={() => boostMutation.mutate()} disabled={boostMutation.isPending}>⚡ {boostMutation.isPending ? 'Boosting…' : 'Boost'}</button>
            <span>{Number(selectedMoment.moment.boost_total || 0).toLocaleString()} boosts</span>
          </div>
          <section className="photo-viewer-comments" aria-label="Comments">
            <h3>Comments {commentsQuery.data ? `(${commentsQuery.data.length})` : ''}</h3>
            {commentsQuery.isLoading ? <p>Loading comments…</p> : commentsQuery.isError ? <p>{commentsQuery.error.message || 'Could not load comments.'}</p> : commentsQuery.data?.length ? commentsQuery.data.map(comment => <article key={comment.id} className="photo-viewer-comment">
              <span><strong>{comment.profile?.display_name || comment.profile?.username || 'Member'}</strong><small>{comment.body}</small></span>
              {comment.user_id === viewerId && <button type="button" onClick={() => deleteViewerComment.mutate(comment.id)} disabled={deleteViewerComment.isPending}>Delete</button>}
            </article>) : <p>No comments yet. Start the conversation.</p>}
            <form onSubmit={submitViewerComment}>
              <input value={viewerComment} onChange={event => setViewerComment(event.target.value)} maxLength={1000} placeholder="Write a comment…" aria-label="Write a comment" />
              <button type="submit" disabled={!viewerComment.trim() || addViewerComment.isPending}>{addViewerComment.isPending ? 'Sending…' : 'Post'}</button>
            </form>
          </section>
          {viewerActionMessage && <p className="photo-viewer-error" role="status">{viewerActionMessage}</p>}
        </div>} />}
    </section>
}
