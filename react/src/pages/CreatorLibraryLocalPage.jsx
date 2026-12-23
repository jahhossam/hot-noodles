import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import './CreatorLibraryLocalPage.css'
import { supabase } from '../lib/supabase.js'

const SUPABASE_AUTH_MODE = import.meta.env.VITE_CREATOR_LIBRARY_SUPABASE_AUTH === 'true'
const DEMO_ACTOR = import.meta.env.VITE_CREATOR_LIBRARY_DEMO_ACTOR || 'member-1'

async function getIdentityHeaders() {
  if (!SUPABASE_AUTH_MODE) return { 'X-Demo-User': DEMO_ACTOR }
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session?.access_token) {
    throw new Error('Sign in to Hot-noodles before opening this private Creator Library.')
  }
  return { Authorization: 'Bearer ' + data.session.access_token }
}

async function apiRequest(path, { method = 'GET', body, signal } = {}) {
  const identityHeaders = await getIdentityHeaders()
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      ...identityHeaders,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(payload.error || 'The local Creator Library request failed.')
    error.status = response.status
    throw error
  }
  return payload
}

export default function CreatorLibraryLocalPage() {
  const { creatorId } = useParams()
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedItem, setSelectedItem] = useState(null)
  const [session, setSession] = useState(null)
  const [startingItemId, setStartingItemId] = useState('')
  const sessionRef = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    apiRequest('/api/creators/' + encodeURIComponent(creatorId) + '/library/catalogue', { signal: controller.signal })
      .then(result => setItems(Array.isArray(result.items) ? result.items : []))
      .catch(requestError => {
        if (requestError.name !== 'AbortError') {
          setError(requestError.status === 403
            ? 'An active membership for this creator is required to view the private catalogue.'
            : requestError.message)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [creatorId])

  useEffect(() => {
    sessionRef.current = session
  }, [session])

  const revokeSession = useCallback((sessionToRevoke) => {
    if (!sessionToRevoke?.sessionId) return
    void getIdentityHeaders().then(headers => fetch('/api/playback-sessions/' + encodeURIComponent(sessionToRevoke.sessionId), {
      method: 'DELETE',
      credentials: 'same-origin',
      keepalive: true,
      headers,
    })).catch(() => {})
  }, [])

  useEffect(() => () => revokeSession(sessionRef.current), [revokeSession])

  const startPlayback = async (item) => {
    setStartingItemId(item.assetId)
    setError('')
    if (sessionRef.current) {
      revokeSession(sessionRef.current)
      sessionRef.current = null
    }
    setSession(null)
    setSelectedItem(item)
    try {
      const nextSession = await apiRequest(
        '/api/creators/' + encodeURIComponent(creatorId) + '/library/' +
        encodeURIComponent(item.assetId) + '/playback-sessions',
        { method: 'POST' },
      )
      sessionRef.current = nextSession
      setSession(nextSession)
    } catch (requestError) {
      setSelectedItem(null)
      setError(requestError.status === 403
        ? 'Playback is unavailable. Your membership may have expired or been suspended.'
        : requestError.message)
    } finally {
      setStartingItemId('')
    }
  }

  const closePlayer = () => {
    if (sessionRef.current) revokeSession(sessionRef.current)
    sessionRef.current = null
    setSession(null)
    setSelectedItem(null)
  }

  return (
    <main className="hn-local-library">
      <header className="hn-local-library-header">
        <button className="hn-local-back" type="button" onClick={() => navigate('/feed')}>← Back to Hot-noodles</button>
        <span className="hn-local-dev-label">LOCAL TEST ONLY</span>
      </header>

      <section className="hn-local-library-content">
        <p className="hn-local-eyebrow">HOT-NOODLES / CREATOR SPACE</p>
        <h1>Creator Library</h1>
        <p className="hn-local-intro">Exclusive videos available to members with an active membership for this creator.</p>
        <div className="hn-local-session-note">
          <span className="hn-local-status-dot" />
          {SUPABASE_AUTH_MODE
            ? <>Supabase Auth token verification · isolated membership fixture only</>
            : <>Local mock identity: <strong>{DEMO_ACTOR}</strong> · No live account or payment connection</>}
        </div>

        {error && <div className="hn-local-error" role="alert">{error}</div>}
        {loading && <p className="hn-local-loading">Checking membership and loading private catalogue…</p>}
        {!loading && !error && items.length === 0 && (
          <div className="hn-local-empty">
            <span aria-hidden="true">▣</span>
            <h2>No published videos yet</h2>
            <p>When this creator publishes a video, it will appear here for active members.</p>
          </div>
        )}

        {!loading && items.length > 0 && (
          <div className="hn-local-video-list">
            {items.map(item => (
              <article className="hn-local-video-card" key={item.assetId}>
                <div className="hn-local-video-art" aria-hidden="true"><span>▶</span></div>
                <div className="hn-local-video-info">
                  <h2>{item.title}</h2>
                  <p>{item.description || 'Exclusive creator video'}</p>
                  <div className="hn-local-video-meta">
                    <span>{Math.floor(item.durationSeconds / 60)} min {item.durationSeconds % 60 ? item.durationSeconds % 60 + ' sec' : ''}</span>
                    <span>Private member video</span>
                    <span>Streaming only</span>
                  </div>
                </div>
                <button
                  className="hn-local-play-button"
                  type="button"
                  disabled={Boolean(startingItemId)}
                  onClick={() => startPlayback(item)}
                >
                  {startingItemId === item.assetId ? 'Preparing…' : 'Watch'}
                </button>
              </article>
            ))}
          </div>
        )}

        {selectedItem && session && (
          <section className="hn-local-player-panel" aria-label="Creator Library video player">
            <div className="hn-local-player-heading">
              <div><span>NOW PLAYING</span><h2>{selectedItem.title}</h2></div>
              <button type="button" className="hn-local-close-player" onClick={closePlayer}>Close player</button>
            </div>
            <video
              key={session.sessionId}
              className="hn-local-video"
              src={session.playbackPath}
              controls
              playsInline
              preload="metadata"
            />
            <p className="hn-local-player-caption">Playback uses a short-lived, path-scoped HttpOnly cookie. Each media and Range request is reauthorized by the local mock.</p>
          </section>
        )}
      </section>
    </main>
  )
}
