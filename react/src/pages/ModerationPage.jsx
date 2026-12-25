import { useCallback, useEffect, useRef, useState } from 'react'
import { viewOnceApi } from '../lib/viewOnceApi'

function formatDate(value) {
  if (!value) return 'Submission date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Submission date unavailable' : date.toLocaleString()
}

function shortId(value) {
  return value ? value.slice(0, 8) : 'Unknown'
}

export default function ModerationPage() {
  const [items, setItems] = useState([])
  const [selected, setSelected] = useState(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [loading, setLoading] = useState(true)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [decisionBusy, setDecisionBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const currentUrl = useRef('')

  const loadQueue = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await viewOnceApi.moderationQueue()
      setItems(Array.isArray(result?.items) ? result.items : [])
    } catch (loadError) {
      setError(loadError.message || 'The moderation queue could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadQueue()
  }, [loadQueue])

  useEffect(() => () => {
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current)
  }, [])

  async function openSubmission(item) {
    if (previewLoading || decisionBusy) return
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current)
    currentUrl.current = ''
    setPreviewUrl('')
    setSelected(item)
    setNote('')
    setNotice('')
    setError('')
    setPreviewLoading(true)
    try {
      const url = await viewOnceApi.moderationPreview(item.sessionId)
      currentUrl.current = url
      setPreviewUrl(url)
    } catch (previewError) {
      setError(previewError.message || 'The private video preview could not be opened.')
    } finally {
      setPreviewLoading(false)
    }
  }

  function closePreview() {
    if (decisionBusy) return
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current)
    currentUrl.current = ''
    setPreviewUrl('')
    setSelected(null)
    setNote('')
    setError('')
    setNotice('')
  }

  async function submitDecision(decision) {
    if (!selected || !previewUrl || previewLoading || decisionBusy) return
    const confirmed = window.confirm(
      decision === 'approved'
        ? 'Approve this video for the next validation stage?'
        : 'Reject this video submission?',
    )
    if (!confirmed) return
    setDecisionBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await viewOnceApi.moderationDecision(selected.sessionId, decision, note.trim())
      setNotice(result.moderationStatus === 'approved'
        ? 'Approved. The clip remains unpublished until the separate validation and publication stages are complete.'
        : 'Submission rejected.')
      if (currentUrl.current) URL.revokeObjectURL(currentUrl.current)
      currentUrl.current = ''
      setPreviewUrl('')
      setSelected(null)
      setItems(previous => previous.filter(item => item.sessionId !== selected.sessionId))
      setNote('')
    } catch (decisionError) {
      setError(decisionError.message || 'The moderation decision could not be saved.')
    } finally {
      setDecisionBusy(false)
    }
  }

  return <section className="hn-moderation-page">
    <header className="hn-moderation-header">
      <div>
        <span className="hn-moderation-kicker">TRUST & SAFETY</span>
        <h1>Video review</h1>
        <p>Review private View Once submissions before they can enter the validation process.</p>
      </div>
      <button type="button" className="hn-moderation-refresh" onClick={loadQueue} disabled={loading || decisionBusy}>Refresh queue</button>
    </header>

    {notice && <div className="hn-moderation-notice" role="status">{notice}</div>}
    {error && <div className="hn-moderation-error" role="alert">{error}</div>}

    <div className="hn-moderation-summary">
      <strong>{items.length}</strong>
      <span>{items.length === 1 ? 'submission waiting' : 'submissions waiting'}</span>
      <small>Only active, authorized moderators can access this queue.</small>
    </div>

    {loading
      ? <div className="hn-moderation-empty">Loading review queue…</div>
      : items.length === 0
        ? <div className="hn-moderation-empty"><strong>All clear</strong><span>There are no eligible videos waiting for review.</span></div>
        : <div className="hn-moderation-list">
            {items.map(item => <article className="hn-moderation-card" key={item.sessionId}>
              <div className="hn-moderation-card-mark">▶</div>
              <div className="hn-moderation-card-info">
                <strong>Video submission</strong>
                <span>Member {shortId(item.ownerId)}</span>
                <small>{formatDate(item.submittedAt)}</small>
              </div>
              <div className="hn-moderation-card-meta">
                <span>{(item.durationMs / 1000).toFixed(1)} sec</span>
                <span>{(item.processedSize / (1024 * 1024)).toFixed(1)} MB</span>
              </div>
              <button type="button" onClick={() => openSubmission(item)} disabled={previewLoading || decisionBusy}>Review video</button>
            </article>)}
          </div>}

    {selected && <div className="hn-moderation-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) closePreview() }}>
      <section className="hn-moderation-dialog" role="dialog" aria-modal="true" aria-labelledby="hn-moderation-dialog-title">
        <header>
          <div>
            <span className="hn-moderation-kicker">PRIVATE SUBMISSION</span>
            <h2 id="hn-moderation-dialog-title">Review video</h2>
            <p>Member {shortId(selected.ownerId)} · {formatDate(selected.submittedAt)}</p>
          </div>
          <button type="button" className="hn-moderation-close" onClick={closePreview} disabled={decisionBusy} aria-label="Close review">×</button>
        </header>
        <div className="hn-moderation-player">
          {previewLoading
            ? <div className="hn-moderation-player-state">Opening secure preview…</div>
            : previewUrl
              ? <video src={previewUrl} controls playsInline preload="metadata" />
              : <div className="hn-moderation-player-state">The preview is unavailable. Close and retry.</div>}
        </div>
        <div className="hn-moderation-review-meta">
          <span>{(selected.durationMs / 1000).toFixed(1)} seconds</span>
          <span>{(selected.processedSize / (1024 * 1024)).toFixed(1)} MB processed video</span>
        </div>
        <label className="hn-moderation-note">
          Review note <span>(optional, up to 1,000 characters)</span>
          <textarea value={note} onChange={event => setNote(event.target.value)} maxLength={1000} rows={3} placeholder="Record a concise reason for this decision…" disabled={decisionBusy} />
        </label>
        <p className="hn-moderation-disclaimer">Approval does not publish the clip. It only records the independent moderation decision; technical validation and publication remain separate safeguards.</p>
        <footer>
          <button type="button" className="hn-moderation-reject" onClick={() => submitDecision('rejected')} disabled={!previewUrl || previewLoading || decisionBusy}>Reject</button>
          <button type="button" className="hn-moderation-approve" onClick={() => submitDecision('approved')} disabled={!previewUrl || previewLoading || decisionBusy}>Approve for validation</button>
        </footer>
      </section>
    </div>}
  </section>
}
