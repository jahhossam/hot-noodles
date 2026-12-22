import { Avatar, EmptyState } from '../components/CommunityComponents'

export default function DiscoverPage({ people, followingIds, search, onSearchChange, onToggleFollow, loading }) {
  const visiblePeople = people.filter(person =>
    `${person.display_name || ''} ${person.username || ''}`.toLowerCase().includes(search.toLowerCase())
  )

  return <section className="discover-section">
    <input className="search-input" value={search} onChange={event => onSearchChange(event.target.value)} placeholder="Search by name or username…" />
    {visiblePeople.map(person => {
      const name = person.display_name || person.username || 'Member'
      const following = followingIds.has(person.id)
      return <article className="person-card" key={person.id}>
        <Avatar url={person.avatar_url} name={name} />
        <div className="person-info"><strong>{name}</strong><span>{person.username ? `@${person.username}` : 'Hot-noodles member'}</span>{person.bio && <p>{person.bio}</p>}</div>
        <button className={following ? 'button button-light' : 'button button-primary'} onClick={() => onToggleFollow(person.id)}>{following ? 'Following' : 'Follow'}</button>
      </article>
    })}
    {!loading && visiblePeople.length === 0 && <EmptyState title={search ? 'No matching members.' : 'No members to show yet.'}>{search ? 'Try another name or username.' : 'New members will appear here.'}</EmptyState>}
  </section>
}
