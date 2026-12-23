import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Avatar } from './CommunityComponents'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import { useDialogAccessibility } from '../hooks/useDialogAccessibility'

const AVATAR_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

function ownedAvatarPath(url, userId) {
  if (!url) return null
  try {
    const parsed = new URL(url)
    const marker = '/storage/v1/object/public/profile-avatars/'
    const position = parsed.pathname.indexOf(marker)
    if (position < 0) return null
    const path = decodeURIComponent(parsed.pathname.slice(position + marker.length))
    return path.startsWith(`${userId}/`) ? path : null
  } catch {
    return null
  }
}

export default function ProfileSettingsModal({ onClose }) {
  const { user, profile, refreshProfile } = useAuth()
  const queryClient = useQueryClient()
  const [displayName, setDisplayName] = useState(profile?.display_name || '')
  const [username, setUsername] = useState(profile?.username || '')
  const [bio, setBio] = useState(profile?.bio || '')
  const [websiteUrl, setWebsiteUrl] = useState(profile?.website_url || '')
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState(profile?.avatar_url || '')
  const [removeAvatar, setRemoveAvatar] = useState(false)
  const [avatarError, setAvatarError] = useState('')
  const dialogRef = useRef(null)
  const normalizedPreviewUsername = username.trim().toLowerCase().replace(/^@/, '')
  const completionItems = [
    { label: 'Profile photo', complete: Boolean(avatarPreview) },
    { label: 'Display name', complete: Boolean(displayName.trim()) },
    { label: 'Username', complete: /^[a-z0-9_]{3,24}$/.test(normalizedPreviewUsername) },
    { label: 'About you', complete: Boolean(bio.trim()) },
    { label: 'Website', complete: Boolean(websiteUrl.trim()) },
  ]
  const completionCount = completionItems.filter(item => item.complete).length

  useEffect(() => {
    if (!avatarFile) {
      setAvatarPreview(removeAvatar ? '' : profile?.avatar_url || '')
      return undefined
    }
    const preview = URL.createObjectURL(avatarFile)
    setAvatarPreview(preview)
    return () => URL.revokeObjectURL(preview)
  }, [avatarFile, profile?.avatar_url, removeAvatar])

  const mutation = useMutation({
    mutationFn: async () => {
      const normalizedUsername = username.trim().toLowerCase().replace(/^@/, '')
      if (normalizedUsername && !/^[a-z0-9_]{3,24}$/.test(normalizedUsername)) {
        throw new Error('Username must be 3–24 characters using letters, numbers, or underscores.')
      }

      let normalizedWebsite = websiteUrl.trim()
      if (normalizedWebsite && !/^https?:\/\//i.test(normalizedWebsite)) normalizedWebsite = `https://${normalizedWebsite}`
      if (normalizedWebsite) {
        try {
          const parsedWebsite = new URL(normalizedWebsite)
          if (!['http:', 'https:'].includes(parsedWebsite.protocol) || !parsedWebsite.hostname.includes('.')) throw new Error()
          normalizedWebsite = parsedWebsite.toString()
        } catch {
          throw new Error('Enter a valid website address, such as example.com.')
        }
      }
      if (normalizedWebsite.length > 200) throw new Error('Website address must be 200 characters or fewer.')

      const oldAvatarPath = ownedAvatarPath(profile?.avatar_url, user.id)
      let nextAvatarUrl = removeAvatar ? null : profile?.avatar_url || null
      let uploadedPath = null
      let profileUpdated = false

      try {
        if (avatarFile) {
          const extension = AVATAR_TYPES[avatarFile.type]
          uploadedPath = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`
          const { error: uploadError } = await supabase.storage
            .from('profile-avatars')
            .upload(uploadedPath, avatarFile, {
              contentType: avatarFile.type,
              cacheControl: '3600',
              upsert: false,
            })
          if (uploadError) throw uploadError
          const { data } = supabase.storage.from('profile-avatars').getPublicUrl(uploadedPath)
          nextAvatarUrl = data.publicUrl
        }

        const { error } = await supabase.from('profiles').update({
          display_name: displayName.trim(),
          username: normalizedUsername || null,
          bio: bio.trim(),
          website_url: normalizedWebsite || null,
          avatar_url: nextAvatarUrl,
          updated_at: new Date().toISOString(),
        }).eq('id', user.id)
        if (error) {
          if (error.code === '23505') throw new Error('That username is already in use. Try another one.')
          throw error
        }

        profileUpdated = true
        if ((avatarFile || removeAvatar) && oldAvatarPath && oldAvatarPath !== uploadedPath) {
          await supabase.storage.from('profile-avatars').remove([oldAvatarPath])
        }
        await refreshProfile(user)
        await queryClient.invalidateQueries()
      } catch (error) {
        if (uploadedPath && !profileUpdated) {
          await supabase.storage.from('profile-avatars').remove([uploadedPath])
        }
        throw error
      }
    },
    onSuccess: onClose,
  })

  useDialogAccessibility({ dialogRef, onClose, busy: mutation.isPending })

  function selectAvatar(event) {
    const selected = event.target.files?.[0] || null
    setAvatarError('')
    if (selected && !Object.hasOwn(AVATAR_TYPES, selected.type)) {
      setAvatarFile(null)
      setAvatarError('Choose a JPEG, PNG, WebP, or AVIF image.')
      return
    }
    if (selected && selected.size > 5 * 1024 * 1024) {
      setAvatarFile(null)
      setAvatarError('Your profile photo must be 5 MB or smaller.')
      return
    }
    setAvatarFile(selected)
    setRemoveAvatar(false)
  }

  return <div className="composer-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !mutation.isPending) onClose() }}>
    <section ref={dialogRef} tabIndex={-1} className="composer-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-settings-title">
      <header className="composer-header">
        <div><span className="eyebrow">YOUR ACCOUNT</span><h2 id="profile-settings-title">Edit profile</h2></div>
        <button className="button button-light" type="button" onClick={onClose} disabled={mutation.isPending}>Close</button>
      </header>
      <form className="composer-form" onSubmit={event => { event.preventDefault(); mutation.mutate() }}>
        <section className="profile-editor-preview" aria-label="Live profile preview">
          <div className="profile-editor-preview-heading">
            <span>PROFILE PREVIEW</span>
            <small>{completionCount} of 5 details completed</small>
          </div>
          <div className="profile-editor-preview-card">
            <Avatar url={avatarPreview} name={displayName || 'Member'} large />
            <div>
              <strong>{displayName.trim() || 'Your display name'}</strong>
              <span>{normalizedPreviewUsername ? `@${normalizedPreviewUsername}` : '@yourusername'}</span>
              <p>{bio.trim() || 'Your bio will appear here.'}</p>
              {websiteUrl.trim() && <small>{websiteUrl.trim()}</small>}
            </div>
          </div>
          <div className="profile-editor-completion" role="list" aria-label="Profile completeness">
            {completionItems.map(item => <span key={item.label} role="listitem" className={item.complete ? 'is-complete' : ''}>
              <i aria-hidden="true">{item.complete ? '✓' : '○'}</i>{item.label}
            </span>)}
          </div>
        </section>
        <div className="avatar-editor">
          <Avatar url={avatarPreview} name={displayName || 'Member'} large />
          <div className="avatar-editor-copy">
            <strong>Profile photo</strong>
            <span>JPEG, PNG, WebP or AVIF · up to 5 MB</span>
            {profile?.avatar_url && !removeAvatar && <button className="avatar-remove-button" type="button" onClick={() => { setAvatarFile(null); setRemoveAvatar(true); setAvatarError('') }}>Remove photo</button>}
          </div>
        </div>
        <label className="upload-field avatar-upload-field">
          <span>{avatarFile ? avatarFile.name : 'Choose a profile photo'}</span>
          <small>Your profile photo is visible to everyone.</small>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={selectAvatar} />
        </label>
        {avatarError && <p className="composer-error">{avatarError}</p>}
        <label className="composer-label">DISPLAY NAME
          <input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={60} required />
          <small>{displayName.length}/60 characters. Use the name people should recognise.</small>
        </label>
        <label className="composer-label">USERNAME
          <input value={username} onChange={event => setUsername(event.target.value)} maxLength={24} placeholder="yourname" autoCapitalize="none" autoCorrect="off" spellCheck="false" />
          <small>3–24 characters. Letters, numbers and underscores only. Your public profile address uses this username.</small>
          {username.trim() && !/^[a-z0-9_]{3,24}$/.test(normalizedPreviewUsername) && <small className="profile-editor-inline-error">This username format is not valid yet.</small>}
        </label>
        <label className="composer-label">ABOUT YOU
          <textarea value={bio} onChange={event => setBio(event.target.value)} maxLength={240} rows={4} placeholder="A little about yourself…" />
          <small>{bio.length}/240 characters.</small>
        </label>
        <label className="composer-label">WEBSITE
          <input type="url" value={websiteUrl} onChange={event => setWebsiteUrl(event.target.value)} maxLength={200} placeholder="example.com" autoComplete="url" />
          <small>Add your website or public portfolio. It will be visible on your profile.</small>
        </label>
        {mutation.isError && <p className="composer-error">{mutation.error.message || 'Could not save your profile.'}</p>}
        <button className="button button-primary composer-submit" type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving profile…' : 'Save profile'}
        </button>
      </form>
    </section>
  </div>
}
