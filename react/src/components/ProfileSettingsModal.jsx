import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'

export default function ProfileSettingsModal({ onClose }) {
  const { user, profile, refreshProfile } = useAuth()
  const [displayName, setDisplayName] = useState(profile?.display_name || '')
  const [username, setUsername] = useState(profile?.username || '')
  const [bio, setBio] = useState(profile?.bio || '')
  const mutation = useMutation({
    mutationFn: async () => {
      const normalizedUsername = username.trim().toLowerCase().replace(/^@/, '')
      if (normalizedUsername && !/^[a-z0-9_]{3,30}$/.test(normalizedUsername)) {
        throw new Error('Username must be 3–30 characters using letters, numbers, or underscores.')
      }
      const { error } = await supabase.from('profiles').update({
        display_name: displayName.trim(),
        username: normalizedUsername || null,
        bio: bio.trim(),
        updated_at: new Date().toISOString(),
      }).eq('id', user.id)
      if (error) throw error
      await refreshProfile(user)
    },
    onSuccess: onClose,
  })

  return <div className="composer-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !mutation.isPending) onClose() }}>
    <section className="composer-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-settings-title">
      <header className="composer-header">
        <div><span className="eyebrow">YOUR ACCOUNT</span><h2 id="profile-settings-title">Edit profile</h2></div>
        <button className="button button-light" type="button" onClick={onClose} disabled={mutation.isPending}>Close</button>
      </header>
      <form className="composer-form" onSubmit={event => { event.preventDefault(); mutation.mutate() }}>
        <label className="composer-label">DISPLAY NAME
          <input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={60} required />
        </label>
        <label className="composer-label">USERNAME
          <input value={username} onChange={event => setUsername(event.target.value)} maxLength={30} placeholder="yourname" />
        </label>
        <label className="composer-label">ABOUT YOU
          <textarea value={bio} onChange={event => setBio(event.target.value)} maxLength={240} rows={4} placeholder="A little about yourself…" />
        </label>
        {mutation.isError && <p className="composer-error">{mutation.error.message || 'Could not save your profile.'}</p>}
        <button className="button button-primary composer-submit" type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : 'Save profile'}
        </button>
      </form>
    </section>
  </div>
}
