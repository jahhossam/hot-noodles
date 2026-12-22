import { useEffect, useRef } from 'react'
import { Avatar, EmptyState, PostCard } from '../components/CommunityComponents'

export default function DiscoverPage({
  people, posts, followingIds, search, onSearchChange, onToggleFollow, onOpenProfile,
  userId, likedIds, savedIds, onToggleLike, onToggleSave, onBoost, onCommentCountChange,
  onEditCaption, onEditBoostTarget, onDeletePost, loading, hasNextPage, loadingMore, onLoadMore,
}) {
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

  const searching = Boolean(search.trim())

  return <section className="discover-section">
    <input className="search-input" value={search} onChange={event => onSearchChange(event.target.value)} placeholder="Search members or moments…" aria-label="Search members or moments" />
    <section className="discover-results-group">
      <div className="discover-results-heading">
        <h3>{searching ? 'Members' : 'Find members'}</h3>
        <span>{people.length} {people.length === 1 ? 'member' : 'members'}</span>
      </div>
      {people.map(person => {
        const name = person.display_name || person.username || 'Member'
        const following = followingIds.has(person.id)
        return <article className="person-card" key={person.id}>
          <button type="button" className="person-profile-trigger" onClick={() => onOpenProfile?.(person.id)} aria-label={`Open ${name}'s profile`}>
            <Avatar url={person.avatar_url} name={name} />
            <span className="person-info"><strong>{name}</strong><span>{person.username ? `@${person.username}` : 'Hot-noodles member'}</span></span>
          </button>
          {person.bio && <p className="person-bio">{person.bio}</p>}
          <button className={following ? 'button button-light' : 'button button-primary'} onClick={() => onToggleFollow(person.id)}>{following ? 'Following' : 'Follow'}</button>
        </article>
      })}
      {!loading && people.length === 0 && (!searching || posts.length > 0) && <p className="discover-no-results">{searching ? 'No matching members.' : 'No members to show yet.'}</p>}
    </section>

    {searching && <section className="discover-results-group discover-post-results">
      <div className="discover-results-heading">
        <h3>Moments</h3>
        <span>{posts.length} {posts.length === 1 ? 'moment' : 'moments'}</span>
      </div>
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
      {!loading && posts.length === 0 && people.length > 0 && <p className="discover-no-results">No moments match that search.</p>}
    </section>}

    {!loading && searching && people.length === 0 && posts.length === 0 && <EmptyState title="No results found.">Try a different name, username or caption keyword.</EmptyState>}
    {hasNextPage && <div ref={loadMoreRef} className="load-more-trigger">{loadingMore ? 'Loading more results…' : 'Scroll to load more'}</div>}
  </section>
}
