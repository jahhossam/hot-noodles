import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'

export default function SettingsPage({ profile, displayName, onEditProfile, onSignOut }) {
  const { user, refreshProfile } = useAuth()
  const queryClient = useQueryClient()
  const [nextEmail, setNextEmail] = useState('')
  const [emailFeedback, setEmailFeedback] = useState('')
  const [emailError, setEmailError] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordFeedback, setPasswordFeedback] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [feedDensity, setFeedDensity] = useState(() => { try { return localStorage.getItem('hn-feed-density') === 'compact' ? 'compact' : 'comfortable' } catch { return 'comfortable' } })
  const [confirmDownloads, setConfirmDownloads] = useState(() => { try { return localStorage.getItem('hn-confirm-downloads') === 'true' } catch { return false } })
  const privacyReady = typeof profile?.is_private === 'boolean'
  const themeReady = ['system', 'light', 'dark'].includes(profile?.theme_preference)
  const accentReady = ['red', 'violet', 'blue', 'emerald', 'amber'].includes(profile?.accent_preference)
  useEffect(() => { document.documentElement.dataset.feedDensity = feedDensity }, [feedDensity])
  const accessibilityReady = ['system', 'reduce', 'full'].includes(profile?.motion_preference)
    && ['standard', 'large', 'largest'].includes(profile?.text_size_preference)
    && ['standard', 'high'].includes(profile?.contrast_preference)

  const requestsQuery = useQuery({
    queryKey: ['follow-requests', user?.id],
    enabled: Boolean(user?.id && privacyReady),
    queryFn: async () => {
      const { data: requests, error } = await supabase.from('follow_requests')
        .select('id,requester_id,created_at')
        .eq('recipient_id', user.id).eq('status', 'pending')
        .order('created_at', { ascending: false })
      if (error) throw error
      if (!requests?.length) return []
      const ids = [...new Set(requests.map(item => item.requester_id))]
      const { data: profiles, error: profilesError } = await supabase.from('profiles')
        .select('id,username,display_name,avatar_url').in('id', ids)
      if (profilesError) throw profilesError
      const byId = new Map((profiles || []).map(item => [item.id, item]))
      return requests.map(item => ({ ...item, requester: byId.get(item.requester_id) || null }))
    },
    staleTime: 10_000,
  })

  const privacyMutation = useMutation({
    mutationFn: async nextValue => {
      const { error } = await supabase.from('profiles').update({ is_private: nextValue })
        .eq('id', user.id)
      if (error) throw error
    },
    onSuccess: async () => {
      await refreshProfile(user)
      await queryClient.invalidateQueries()
    },
  })

  const themeMutation = useMutation({
    mutationFn: async nextValue => {
      const { error } = await supabase.from('profiles').update({ theme_preference: nextValue }).eq('id', user.id)
      if (error) throw error
    },
    onSuccess: async () => { await refreshProfile(user) },
  })

  const accentMutation = useMutation({
    mutationFn: async nextValue => {
      const { error } = await supabase.from('profiles').update({ accent_preference: nextValue }).eq('id', user.id)
      if (error) throw error
    },
    onSuccess: async () => { await refreshProfile(user) },
  })

  const accessibilityMutation = useMutation({
    mutationFn: async changes => {
      const { error } = await supabase.from('profiles').update(changes).eq('id', user.id)
      if (error) throw error
    },
    onSuccess: async () => { await refreshProfile(user) },
  })

  const emailMutation = useMutation({
    mutationFn: async () => {
      const normalizedEmail = nextEmail.trim().toLowerCase()
      if (!normalizedEmail || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(normalizedEmail)) throw new Error('Enter a valid email address.')
      if (normalizedEmail === String(user?.email || '').toLowerCase()) throw new Error('That is already your current email address.')
      const { data, error } = await supabase.auth.updateUser({ email: normalizedEmail })
      if (error) throw error
      return data
    },
    onSuccess: () => { setNextEmail(''); setEmailError(''); setEmailFeedback('Email change requested. Follow the confirmation instructions before the new address becomes active.') },
    onError: error => { setEmailFeedback(''); setEmailError(error.message || 'Could not request an email change.') },
  })

  const passwordMutation = useMutation({
    mutationFn: async () => {
      if (newPassword.length < 8) throw new Error('Use at least 8 characters for your new password.')
      if (newPassword !== confirmPassword) throw new Error('The password confirmation does not match.')
      const { data, error } = await supabase.auth.updateUser({ password: newPassword })
      if (error) throw error
      return data
    },
    onSuccess: () => { setNewPassword(''); setConfirmPassword(''); setPasswordError(''); setPasswordFeedback('Password updated successfully.') },
    onError: error => { setPasswordFeedback(''); setPasswordError(error.message || 'Could not update your password.') },
  })
  const requestMutation = useMutation({
    mutationFn: async ({ id, accept }) => {
      const { error } = await supabase.rpc('respond_follow_request', {
        p_request_id: id,
        p_accept: accept,
      })
      if (error) throw error
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['follow-requests', user.id] })
      await queryClient.invalidateQueries()
    },
  })

  return <section className="hn-settings-page" aria-labelledby="hn-settings-title">
    <header className="hn-settings-heading">
      <span className="hn-page-kicker">YOUR ACCOUNT</span>
      <h1 id="hn-settings-title">Settings</h1>
      <p>Manage your Hot-noodles account and personal details.</p>
    </header>
    <section className="hn-settings-section" aria-labelledby="hn-settings-account-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-settings-account-title">Account</h2><p>Your public identity on Hot-noodles.</p></div>
      </div>
      <div className="hn-settings-account">
        <div className="hn-settings-avatar">{profile?.avatar_url ? <img src={profile.avatar_url} alt="" /> : <span>{displayName.slice(0,1).toUpperCase()}</span>}</div>
        <div className="hn-settings-identity"><strong>{displayName}</strong><span>{profile?.username ? `@${profile.username}` : 'Username not set'}</span></div>
        <button type="button" onClick={onEditProfile}>Edit profile</button>
      </div>
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-appearance-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-settings-appearance-title">Appearance</h2><p>Choose how Hot-noodles looks on your devices.</p></div>
      </div>
      {themeReady ? <div className="hn-theme-control">
        <div className="hn-privacy-copy"><strong>Theme</strong><small>System follows your device setting. Light and dark stay fixed until you change them.</small></div>
        <div className="hn-theme-options" role="group" aria-label="Choose app theme">
          {['system', 'light', 'dark'].map(option => <button key={option} type="button"
            className={profile.theme_preference === option ? 'is-selected' : ''}
            aria-pressed={profile.theme_preference === option}
            disabled={themeMutation.isPending}
            onClick={() => themeMutation.mutate(option)}>
            <span className={`hn-theme-preview hn-theme-preview-${option}`} aria-hidden="true"><i /><i /><i /></span>
            <span>{option[0].toUpperCase() + option.slice(1)}</span>
          </button>)}
        </div>
      </div> : <p className="hn-settings-note">Theme preferences will appear after the appearance database migration is installed.</p>}
      {themeMutation.isError && <p className="hn-settings-error">{themeMutation.error.message || 'Could not save your theme preference.'}</p>}
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-accent-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-settings-accent-title">Accent colour</h2><p>Personalize selected interface details while keeping the Hot-noodles red brand mark and primary identity intact.</p></div>
      </div>
      {accentReady ? <div className="hn-accent-options" role="group" aria-label="Choose accent colour">
        {[
          { id: 'red', label: 'Hot red', color: '#f15b45' },
          { id: 'violet', label: 'Violet', color: '#8057d8' },
          { id: 'blue', label: 'Ocean blue', color: '#2878c7' },
          { id: 'emerald', label: 'Emerald', color: '#16865e' },
          { id: 'amber', label: 'Amber', color: '#b87516' },
        ].map(option => <button key={option.id} type="button"
          className={profile.accent_preference === option.id ? 'is-selected' : ''}
          aria-pressed={profile.accent_preference === option.id}
          disabled={accentMutation.isPending}
          onClick={() => accentMutation.mutate(option.id)}>
          <span className="hn-accent-swatch" style={{ '--swatch': option.color }} aria-hidden="true">
            {profile.accent_preference === option.id ? '✓' : ''}
          </span>
          <span>{option.label}</span>
        </button>)}
      </div> : <p className="hn-settings-note">Accent choices will appear after the appearance preferences migration is installed.</p>}
      {accentMutation.isError && <p className="hn-settings-error">{accentMutation.error.message || 'Could not save your accent colour.'}</p>}
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-accessibility-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-settings-accessibility-title">Accessibility</h2><p>Adjust motion, reading size and visual contrast across your account.</p></div>
      </div>
      <div className="hn-accessibility-control">
        <div className="hn-privacy-copy"><strong>Motion</strong><small>Reduce interface animations. System follows your device accessibility setting.</small></div>
        <div className="hn-accessibility-options" role="group" aria-label="Motion preference">
          {[{id:'system',label:'System'},{id:'reduce',label:'Reduced'},{id:'full',label:'Full'}].map(option => <button key={option.id} type="button" className={profile?.motion_preference === option.id ? 'is-selected' : ''} aria-pressed={profile?.motion_preference === option.id} disabled={accessibilityMutation.isPending || !accessibilityReady} onClick={() => accessibilityMutation.mutate({ motion_preference: option.id })}>{option.label}</button>)}
        </div>
      </div>
      <div className="hn-accessibility-control">
        <div className="hn-privacy-copy"><strong>Text size</strong><small>Increase interface text size for easier reading.</small></div>
        <div className="hn-accessibility-options" role="group" aria-label="Text size">
          {[{id:'standard',label:'Standard'},{id:'large',label:'Large'},{id:'largest',label:'Largest'}].map(option => <button key={option.id} type="button" className={profile?.text_size_preference === option.id ? 'is-selected' : ''} aria-pressed={profile?.text_size_preference === option.id} disabled={accessibilityMutation.isPending || !accessibilityReady} onClick={() => accessibilityMutation.mutate({ text_size_preference: option.id })}>{option.label}</button>)}
        </div>
      </div>
      <div className="hn-accessibility-control">
        <div className="hn-privacy-copy"><strong>Contrast</strong><small>Strengthen text, borders and keyboard focus indicators.</small></div>
        <div className="hn-accessibility-options" role="group" aria-label="Contrast preference">
          {[{id:'standard',label:'Standard'},{id:'high',label:'High'}].map(option => <button key={option.id} type="button" className={profile?.contrast_preference === option.id ? 'is-selected' : ''} aria-pressed={profile?.contrast_preference === option.id} disabled={accessibilityMutation.isPending || !accessibilityReady} onClick={() => accessibilityMutation.mutate({ contrast_preference: option.id })}>{option.label}</button>)}
        </div>
      </div>
      {!accessibilityReady && <p className="hn-settings-note">Accessibility preferences will appear after the accessibility database migration is installed.</p>}
      {accessibilityMutation.isError && <p className="hn-settings-error">{accessibilityMutation.error.message || 'Could not save accessibility preferences.'}</p>}
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-feed-media-title">
      <div className="hn-settings-section-heading"><div><h2 id="hn-settings-feed-media-title">Feed &amp; media</h2><p>Adjust how posts are presented and how photo downloads are handled on this device.</p></div></div>
      <div className="hn-settings-control-block">
        <div className="hn-privacy-copy"><strong>Feed spacing</strong><small>Choose a roomier reading layout or fit more posts on screen.</small></div>
        <div className="hn-accessibility-options" role="group" aria-label="Feed spacing">
          <button type="button" className={feedDensity === "comfortable" ? "is-selected" : ""} aria-pressed={feedDensity === "comfortable"} onClick={() => { setFeedDensity("comfortable"); try { localStorage.setItem("hn-feed-density", "comfortable") } catch {} document.documentElement.dataset.feedDensity = "comfortable" }}>Comfortable</button>
          <button type="button" className={feedDensity === "compact" ? "is-selected" : ""} aria-pressed={feedDensity === "compact"} onClick={() => { setFeedDensity("compact"); try { localStorage.setItem("hn-feed-density", "compact") } catch {} document.documentElement.dataset.feedDensity = "compact" }}>Compact</button>
        </div>
      </div>
      <label className="hn-privacy-control hn-settings-control-block">
        <span className="hn-privacy-copy"><strong>Confirm before downloading</strong><small>Ask before saving a photo from the full-screen viewer.</small></span>
        <input type="checkbox" checked={confirmDownloads} onChange={event => { const value = event.target.checked; setConfirmDownloads(value); try { localStorage.setItem("hn-confirm-downloads", String(value)) } catch {} }} />
        <span className="hn-privacy-switch" aria-hidden="true" />
      </label>
      <p className="hn-settings-note">These preferences are stored on this device. They do not change who can view your posts or override a creator’s media permissions.</p>
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-privacy-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-settings-privacy-title">Account privacy</h2><p>Choose who can see your published moments.</p></div>
      </div>
      {privacyReady ? <label className="hn-privacy-control">
        <span className="hn-privacy-copy"><strong>Private account</strong><small>Your photo, name and bio remain discoverable. Existing followers keep access; new followers must request approval to see your published moments.</small></span>
        <input type="checkbox" checked={Boolean(profile.is_private)} disabled={privacyMutation.isPending}
          onChange={event => privacyMutation.mutate(event.target.checked)} />
        <span className="hn-privacy-switch" aria-hidden="true" />
      </label> : <p className="hn-settings-note">Privacy controls will appear after the account-privacy database migration is installed.</p>}
      {privacyMutation.isError && <p className="hn-settings-error">{privacyMutation.error.message || 'Could not update account privacy.'}</p>}
    </section>
    {privacyReady && <section className="hn-settings-section" aria-labelledby="hn-follow-requests-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-follow-requests-title">Follow requests</h2><p>Approve or decline people who want to follow your private account.</p></div>
      </div>
      {requestsQuery.isLoading ? <p className="hn-settings-note">Loading requests…</p>
        : requestsQuery.isError ? <p className="hn-settings-error">{requestsQuery.error.message || 'Could not load follow requests.'}</p>
        : requestsQuery.data?.length ? <div className="hn-follow-request-list">
          {requestsQuery.data.map(item => {
            const name = item.requester?.display_name || item.requester?.username || 'Member'
            return <article className="hn-follow-request" key={item.id}>
              <div className="hn-follow-request-avatar">{item.requester?.avatar_url ? <img src={item.requester.avatar_url} alt="" /> : <span>{name.slice(0,1).toUpperCase()}</span>}</div>
              <div className="hn-follow-request-copy"><strong>{name}</strong><small>{item.requester?.username ? `@${item.requester.username}` : 'Hot-noodles member'}</small></div>
              <button type="button" className="hn-request-accept" disabled={requestMutation.isPending} onClick={() => requestMutation.mutate({ id: item.id, accept: true })}>Accept</button>
              <button type="button" className="hn-request-decline" disabled={requestMutation.isPending} onClick={() => requestMutation.mutate({ id: item.id, accept: false })}>Decline</button>
            </article>
          })}
        </div> : <p className="hn-settings-note">No pending follow requests.</p>}
      {requestMutation.isError && <p className="hn-settings-error">{requestMutation.error.message || 'Could not update this request.'}</p>}
    </section>}
    <section className="hn-settings-section" aria-labelledby="hn-settings-security-title">
      <div className="hn-settings-section-heading"><div><h2 id="hn-settings-security-title">Sign-in &amp; security</h2><p>Manage the email address and password used to access your account.</p></div></div>
      <form className="hn-settings-security-form" onSubmit={event => { event.preventDefault(); setEmailFeedback(""); setEmailError(""); emailMutation.mutate() }}>
        <label className="hn-settings-field"><span>Current email</span><input type="email" value={user?.email || ""} readOnly disabled /></label>
        <label className="hn-settings-field"><span>New email address</span><input type="email" autoComplete="email" value={nextEmail} onChange={event => setNextEmail(event.target.value)} placeholder="name@example.com" required /></label>
        <button type="submit" disabled={emailMutation.isPending || !nextEmail.trim()}>{emailMutation.isPending ? "Requesting…" : "Change email"}</button>
        {emailFeedback && <p className="hn-settings-success" role="status">{emailFeedback}</p>}
        {emailError && <p className="hn-settings-error" role="alert">{emailError}</p>}
      </form>
      <div className="hn-settings-security-divider" />
      <form className="hn-settings-security-form" onSubmit={event => { event.preventDefault(); setPasswordFeedback(""); setPasswordError(""); passwordMutation.mutate() }}>
        <label className="hn-settings-field"><span>New password</span><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={event => setNewPassword(event.target.value)} placeholder="At least 8 characters" required /></label>
        <label className="hn-settings-field"><span>Confirm new password</span><input type="password" autoComplete="new-password" minLength={8} value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} placeholder="Enter the new password again" required /></label>
        <button type="submit" disabled={passwordMutation.isPending || !newPassword || !confirmPassword}>{passwordMutation.isPending ? "Updating…" : "Update password"}</button>
        {passwordFeedback && <p className="hn-settings-success" role="status">{passwordFeedback}</p>}
        {passwordError && <p className="hn-settings-error" role="alert">{passwordError}</p>}
      </form>
      <p className="hn-settings-note">Email changes may require confirmation. If your account uses a third-party sign-in provider, password changes may be managed by that provider.</p>
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-access-title">
      <div className="hn-settings-section-heading"><div><h2 id="hn-settings-access-title">Account access</h2><p>End your current session on this device.</p></div></div>
      <button type="button" className="hn-settings-signout" onClick={onSignOut}>Sign out</button>
    </section>
  </section>
}
