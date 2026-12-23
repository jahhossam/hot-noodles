import { useState } from 'react'
import { supabase } from '../lib/supabase'

const redirectUrl = () => window.location.origin + window.location.pathname

export default function AuthPage() {
  const [mode, setMode] = useState('signin')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [status, setStatus] = useState('')
  const [statusKind, setStatusKind] = useState('error')
  const [busy, setBusy] = useState(false)

  function changeMode(nextMode) {
    setMode(nextMode)
    setPassword('')
    setConfirmPassword('')
    setStatus('')
    setStatusKind('error')
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setStatus('')
    setStatusKind('error')

    try {
      const normalizedEmail = email.trim().toLowerCase()

      if (mode === 'signup') {
        if (password.length < 8) throw new Error('Choose a password with at least 8 characters.')
        if (password !== confirmPassword) throw new Error('Your passwords do not match.')
        const { data, error } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            emailRedirectTo: redirectUrl(),
            data: { display_name: displayName.trim() },
          },
        })
        if (error) throw error
        setStatusKind('success')
        setStatus(data.session
          ? 'Your account is ready. Welcome to Hot-noodles.'
          : 'Account created. Check your email for the confirmation link before signing in.')
      } else if (mode === 'forgot') {
        const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
          redirectTo: redirectUrl(),
        })
        if (error) throw error
        setStatusKind('success')
        setStatus('If an account exists for that email, a password-reset link has been sent.')
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: normalizedEmail, password })
        if (error) throw error
      }
    } catch (error) {
      setStatusKind('error')
      setStatus(error.message || 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const isSignup = mode === 'signup'
  const isForgot = mode === 'forgot'

  return <main className="auth-screen">
    <section className="auth-card" aria-labelledby="auth-title">
      <div className="brand">hot-noodles <span>🍜</span></div>
      <p className="eyebrow auth-eyebrow">{isSignup ? 'YOUR SPACE STARTS HERE' : isForgot ? 'ACCOUNT RECOVERY' : 'A MORE PERSONAL PLACE'}</p>
      <h1 id="auth-title">{isSignup ? 'Join your people.' : isForgot ? 'Reset your password.' : 'Your moments, your people.'}</h1>
      <p className="muted">{isSignup ? 'Create an account to share and discover moments.' : isForgot ? 'Enter your account email and we’ll send a secure reset link.' : 'Sign in to continue to Hot-noodles.'}</p>

      <form onSubmit={submit} className="auth-form">
        {isSignup && <>
          <label htmlFor="display-name">DISPLAY NAME</label>
          <input id="display-name" type="text" autoComplete="name" value={displayName} onChange={e => setDisplayName(e.target.value)} maxLength={60} required />
        </>}
        <label htmlFor="email">EMAIL</label>
        <input id="email" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />

        {!isForgot && <>
          <label htmlFor="password">PASSWORD</label>
          <input id="password" type="password" autoComplete={isSignup ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} minLength={isSignup ? 8 : undefined} required />
        </>}
        {isSignup && <>
          <label htmlFor="confirm-password">CONFIRM PASSWORD</label>
          <input id="confirm-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} minLength={8} required />
        </>}

        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? 'Please wait…' : isSignup ? 'Create account' : isForgot ? 'Send reset link' : 'Sign in'}
        </button>
        <p className={`status ${statusKind === 'success' ? 'status-success' : ''}`} role="status" aria-live="polite">{status}</p>
      </form>

      <div className="auth-secondary-actions">
        {mode === 'signin' && <>
          <button type="button" className="auth-text-button" onClick={() => changeMode('forgot')}>Forgot password?</button>
          <span>New here? <button type="button" className="auth-text-button" onClick={() => changeMode('signup')}>Create an account</button></span>
        </>}
        {mode !== 'signin' && <button type="button" className="auth-text-button" onClick={() => changeMode('signin')}>Back to sign in</button>}
      </div>
    </section>
  </main>
}
