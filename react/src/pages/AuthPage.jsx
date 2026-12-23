import { useState } from 'react'
import { supabase } from '../lib/supabase'

export default function AuthPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setStatus('Signing in…')
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      if (error) throw error
    } catch (error) {
      setStatus(error.message || 'Sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="auth-screen">
    <section className="auth-card">
      <div className="brand">hot-noodles <span>🍜</span></div>
      <p className="eyebrow auth-eyebrow">A MORE PERSONAL PLACE</p>
      <h1>Your moments, your people.</h1>
      <p className="muted">Sign in to continue to Hot-noodles.</p>
      <form onSubmit={submit} className="auth-form">
        <label htmlFor="email">EMAIL</label>
        <input id="email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required />
        <label htmlFor="password">PASSWORD</label>
        <input id="password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
        <button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="status" role="status">{status}</p>
      </form>
    </section>
  </main>
}
