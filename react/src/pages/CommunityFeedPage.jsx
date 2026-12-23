import { useEffect, useRef } from 'react'
import { PostCard, EmptyState } from '../components/CommunityComponents'

export default function CommunityFeedPage({ view, posts, userId, likedIds, savedIds, onToggleLike, onToggleSave, onBoost, onCommentCountChange, onOpenProfile, onEditCaption, onEditBoostTarget, onDeletePost, loading, hasNextPage, loadingMore, loadMoreError, onLoadMore, onRetryLoadMore }) {
  const emptyTitle = view === 'saved' ? 'Nothing saved yet.' : view === 'following' ? 'Your network starts here.' : 'Your feed starts here.'
  const emptyCopy = view === 'saved'
    ? 'Saved moments will appear here.'
    : view === 'following'
      ? 'Follow members to see their moments here.'
      : 'When members share moments, they will appear here.'

  const loadMoreRef = useRef(null)
  useEffect(() => {
    const node = loadMoreRef.current
    if (!node || !hasNextPage || loadingMore || loadMoreError) return undefined
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onLoadMore?.()
    }, { rootMargin: '500px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasNextPage, loadingMore, loadMoreError, onLoadMore])

  return <section className="post-list">
    {loading && posts.length === 0 && <div className="hn-feed-skeletons" aria-label="Loading moments" aria-busy="true">
      {[0, 1].map(item => <article className="hn-post-skeleton" key={item}>
        <div className="hn-skeleton-author"><span /><div><i /><i /></div></div>
        <div className="hn-skeleton-media" />
        <div className="hn-skeleton-line" /><div className="hn-skeleton-line short" />
        <div className="hn-skeleton-actions"><i /><i /><i /></div>
      </article>)}
    </div>}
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
    {hasNextPage && <div ref={loadMoreRef} className="load-more-trigger" aria-live="polite">{loadingMore ? 'Loading more moments…' : loadMoreError ? <><span>Could not load more moments.</span> <button type="button" className="button button-light" onClick={onRetryLoadMore}>Retry</button></> : 'Scroll to load more'}</div>}
  </section>
}
