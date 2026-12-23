import { useEffect, useMemo, useState } from 'react'
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'

function readDeadline(userId) {
  try {
    const value = Number(window.localStorage.getItem(`hn:account-delete-after:${userId}`))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

function formatRemaining(milliseconds) {
  const total = Math.max(0, Math.ceil(milliseconds / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':')
}

async function invokeDeletion() {
  const { data, error } = await supabase.functions.invoke('account-delete', {
    body: { confirmation: 'DELETE' },
  })

  if (!error) return data || {}

  let details = null
  if (error instanceof FunctionsHttpError) {
    try { details = await error.context.json() } catch { /* keep the SDK error */ }
  }

  const failure = new Error(details?.error || error.message || 'Account deletion could not be completed.')
  failure.details = details
  throw failure
}

export default function AccountDeletionPanel() {
  const { user, signOut } = useAuth()
  const [expanded, setExpanded] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [deadline, setDeadline] = useState(() => readDeadline(user.id))
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    if (!deadline) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [deadline])

  const remaining = Math.max(0, deadline - now)
  const canResume = deadline > 0 && remaining === 0
  const countdown = useMemo(() => formatRemaining(remaining), [remaining])

  async function submit(event) {
    event.preventDefault()
    setError('')
    setStatus('')

    if (confirmation !== 'DELETE') {
      setError('Type DELETE exactly to confirm.')
      return
    }
    if (!password) {
      setError('Enter your account password to verify it is you.')
      return
    }
    if (!user.email) {
      setError('This account has no email address available for password verification. Contact support.')
      return
    }

    setBusy(true)
    try {
      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password,
      })
      // If a previous deletion attempt may already have removed the Auth user
      // but its response was lost, password sign-in can no longer succeed.
      // Allow the server's signed-session reconciliation path only for an
      // account that already has a locally recorded deletion deadline.
      if (authError && deadline <= 0) {
        throw new Error('Password verification failed. Check your password and try again.')
      }
      if (!authError && authData.user?.id !== user.id) {
        throw new Error('The verified account does not match the account currently open.')
      }

      const result = await invokeDeletion()
      if (result.deleted) {
        try { window.localStorage.removeItem(`hn:account-delete-after:${user.id}`) } catch { /* optional local state */ }
        await signOut()
        return
      }

      if (result.pending) {
        const nextDeadline = Date.now() + Math.max(60, Number(result.retry_after_seconds) || 0) * 1000
        setDeadline(nextDeadline)
        setNow(Date.now())
        try { window.localStorage.setItem(`hn:account-delete-after:${user.id}`, String(nextDeadline)) } catch { /* countdown can be restored by retry response */ }
        setStatus(result.error || 'Your account is locked. Return when the displayed waiting period ends to continue deletion.')
      } else if (result.retryable) {
        setStatus(result.error || 'Cleanup is incomplete. Your account remains locked; return and retry.')
      } else {
        setStatus('The request could not be completed. Your account may need support review.')
      }
      setConfirmation('')
      setPassword('')
    } catch (requestError) {
      const details = requestError.details
      if (details?.pending) {
        const nextDeadline = Date.now() + Math.max(60, Number(details.retry_after_seconds) || 0) * 1000
        setDeadline(nextDeadline)
        try { window.localStorage.setItem(`hn:account-delete-after:${user.id}`, String(nextDeadline)) } catch { /* optional local state */ }
        setStatus(details.error || 'Your account is locked while existing uploads expire.')
      } else {
        setError(requestError.message || 'Account deletion could not be completed.')
      }
      setConfirmation('')
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  return <section className="account-delete-section" aria-labelledby="account-delete-heading">
    <div className="account-delete-heading">
      <span className="eyebrow">PERMANENT ACTION</span>
      <h3 id="account-delete-heading">Delete account</h3>
      <p>Remove your account, profile, posts, comments, and uploaded photos. This cannot be undone.</p>
    </div>

    {!expanded && <button className="account-delete-open" type="button" onClick={() => setExpanded(true)}>Review account deletion</button>}

    {expanded && <form className="account-delete-form" onSubmit={submit}>
      {deadline > 0 && <div className="account-delete-notice" role="status">
        <strong>{canResume ? 'Your safety period has ended.' : 'Your account is locked for deletion.'}</strong>
        <span>{canResume ? 'Verify your password and submit DELETE again to finish permanent removal.' : `Time remaining: ${countdown}. Existing upload sessions must expire before files can be safely removed.`}</span>
      </div>}
      <p className="account-delete-explanation">For security, verify your password each time you submit this permanent action. If this is your first request, the account locks immediately and waits 26 hours before cleanup can finish.</p>
      <label className="composer-label">TYPE DELETE TO CONFIRM
        <input value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" spellCheck="false" disabled={busy} />
      </label>
      <label className="composer-label">ACCOUNT PASSWORD
        <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" disabled={busy} />
      </label>
      {error && <p className="composer-error" role="alert">{error}</p>}
      {status && <p className="account-delete-status" role="status">{status}</p>}
      <div className="account-delete-actions">
        <button className="button button-light" type="button" onClick={() => { setExpanded(false); setConfirmation(''); setPassword(''); setError(''); setStatus('') }} disabled={busy}>Cancel</button>
        <button className="account-delete-confirm" type="submit" disabled={busy || (deadline > 0 && !canResume)}>
          {busy ? 'Verifying…' : deadline > 0 && !canResume ? 'Waiting for uploads' : deadline > 0 ? 'Finish deleting account' : 'Lock and delete account'}
        </button>
      </div>
      {deadline > 0 && !canResume && <button className="account-delete-signout" type="button" onClick={() => signOut().catch(() => setError('Could not sign out. Please try again.'))} disabled={busy}>Sign out and return later</button>}
    </form>}
  </section>
}
