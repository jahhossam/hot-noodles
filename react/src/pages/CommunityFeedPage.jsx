import { PostCard, EmptyState } from '../components/CommunityComponents'

export default function CommunityFeedPage({ view, posts, userId, likedIds, savedIds, onToggleLike, onToggleSave, onBoost, onCommentCountChange, onOpenProfile, onEditCaption, onEditBoostTarget, onDeletePost, loading }) {
  const emptyTitle = view === 'saved' ? 'Nothing saved yet.' : view === 'following' ? 'Your network starts here.' : 'Your feed starts here.'
  const emptyCopy = view === 'saved'
    ? 'Saved moments will appear here.'
    : view === 'following'
      ? 'Follow members to see their moments here.'
      : 'When members share moments, they will appear here.'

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
  </section>
}
