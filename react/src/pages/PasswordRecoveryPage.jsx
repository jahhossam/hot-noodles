import { useState } from 'react'
import { supabase } from '../lib/supabase'

export default function PasswordRecoveryPage({ onComplete }) {
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setStatus('')
    if (password.length < 8) {
      setStatus('Choose a password with at least 8 characters.')
      return
    }
    if (password !== confirmPassword) {
      setStatus('Your passwords do not match.')
      return
    }

    setBusy(true)
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) throw error
      setSaved(true)
      setStatus('Your password has been updated successfully.')
    } catch (error) {
      setStatus(error.message || 'Could not update your password. Request a new reset link and try again.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="auth-screen">
    <section className="auth-card" aria-labelledby="recovery-title">
      <div className="brand">hot-noodles <span>🍜</span></div>
      <p className="eyebrow auth-eyebrow">ACCOUNT SECURITY</p>
      <h1 id="recovery-title">Choose a new password.</h1>
      <p className="muted">Use at least 8 characters to secure your account.</p>
      <form onSubmit={submit} className="auth-form">
        <label htmlFor="new-password">NEW PASSWORD</label>
        <input id="new-password" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} minLength={8} required disabled={saved} />
        <label htmlFor="confirm-new-password">CONFIRM NEW PASSWORD</label>
        <input id="confirm-new-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} minLength={8} required disabled={saved} />
        <button type="submit" className="button button-primary" disabled={busy || saved}>{busy ? 'Updating…' : saved ? 'Password updated' : 'Update password'}</button>
        <p className={`status ${saved ? 'status-success' : ''}`} role="status" aria-live="polite">{status}</p>
        {saved && <button type="button" className="button button-light" onClick={onComplete}>Continue to Hot-noodles</button>}
      </form>
    </section>
  </main>
}
