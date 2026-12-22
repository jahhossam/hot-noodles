import { useEffect, useRef } from 'react'
import { PostCard, EmptyState } from '../components/CommunityComponents'

export default function CommunityFeedPage({ view, posts, userId, likedIds, savedIds, onToggleLike, onToggleSave, onBoost, onCommentCountChange, onOpenProfile, onEditCaption, onEditBoostTarget, onDeletePost, loading, hasNextPage, loadingMore, onLoadMore }) {
  const emptyTitle = view === 'saved' ? 'Nothing saved yet.' : view === 'following' ? 'Your network starts here.' : 'Your feed starts here.'
  const emptyCopy = view === 'saved'
    ? 'Saved moments will appear here.'
    : view === 'following'
      ? 'Follow members to see their moments here.'
      : 'When members share moments, they will appear here.'

  const loadMoreRef = useRef(null)
  useEffect(() => {
    const node = loadMoreRef.current
    if (!node || !hasNextPage || loadingMore) return undefined
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onLoadMore?.()
    }, { rootMargin: '500px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasNextPage, loadingMore, onLoadMore])

  return <section className="post-list">
    {posts.map(post => <PostCard
      key={post.id}
      post={post}
      currentUserId={userId}
      liked={likedIds.has(post.id)}
      saved={savedIds.has(post.id)}
      onToggleLike={onToggleLike}
      onToggleSave={onToggleSave}
      onBoost={onBoost}
      onCommentCountChange={onCommentCountChange}
      onOpenProfile={onOpenProfile}
      onEditCaption={onEditCaption}
      onEditBoostTarget={onEditBoostTarget}
      onDeletePost={onDeletePost}
    />)}
    {!loading && posts.length === 0 && <EmptyState title={emptyTitle}>{emptyCopy}</EmptyState>}
    {hasNextPage && <div ref={loadMoreRef} className="load-more-trigger">{loadingMore ? 'Loading more moments…' : 'Scroll to load more'}</div>}
  </section>
}
