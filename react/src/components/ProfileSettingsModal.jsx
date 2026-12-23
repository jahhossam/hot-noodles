import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Avatar } from './CommunityComponents'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import { useDialogAccessibility } from '../hooks/useDialogAccessibility'
import AccountDeletionPanel from './AccountDeletionPanel'

const SOCIAL_SERVICES = [
  { key: 'instagram', label: 'Instagram', placeholder: 'username' },
  { key: 'tiktok', label: 'TikTok', placeholder: 'username' },
  { key: 'whatsapp', label: 'WhatsApp', placeholder: '2567XXXXXXXX' },
  { key: 'telegram', label: 'Telegram', placeholder: 'username' },
  { key: 'youtube', label: 'YouTube', placeholder: '@channel' },
  { key: 'x', label: 'X', placeholder: 'username' },
  { key: 'facebook', label: 'Facebook', placeholder: 'username' },
  { key: 'linkedin', label: 'LinkedIn', placeholder: 'public-profile-id' },
]

export function socialProfileUrl(service, handle) {
  const value = encodeURIComponent(handle)
  const urls = {
    instagram: `https://www.instagram.com/${value}/`,
    tiktok: `https://www.tiktok.com/@${value}`,
    whatsapp: `https://wa.me/${value}`,
    telegram: `https://t.me/${value}`,
    youtube: `https://www.youtube.com/@${value}`,
    x: `https://x.com/${value}`,
    facebook: `https://www.facebook.com/${value}`,
    linkedin: `https://www.linkedin.com/in/${value}/`,
  }
  return urls[service] || null
}

export function SocialPlatformIcon({ service, size = 20 }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {service === 'instagram' && <><rect x="3" y="3" width="18" height="18" rx="5" {...common} /><circle cx="12" cy="12" r="4" {...common} /><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" /></>}
    {service === 'tiktok' && <path d="M14 3v11.2a4.2 4.2 0 1 1-3.5-4.1M14 3c.6 3.1 2.3 4.8 5 5.2" {...common} strokeWidth="2.5" />}
    {service === 'whatsapp' && <><path d="M20.2 11.7a8.2 8.2 0 0 1-12.1 7.2L3 20l1.2-4.8a8.2 8.2 0 1 1 16-3.5Z" {...common} /><path d="M8.3 8.1c.4-.5.8-.4 1.1.1l.9 1.7c.2.4 0 .7-.4 1l-.5.4c.7 1.4 1.7 2.3 3.1 2.9l.4-.6c.3-.4.6-.5 1-.3l1.6.8c.5.2.6.6.3 1.1-.5.8-1.2 1.1-2.2 1-2.8-.4-5.9-3.3-6.2-6.1-.1-.8.2-1.5.9-2Z" fill="currentColor" stroke="none" /></>}
    {service === 'telegram' && <path d="m21 3-7.2 18-3.8-7.2L3 10.2 21 3Z" fill="currentColor" stroke="none" />}
    {service === 'youtube' && <><rect x="2.5" y="5" width="19" height="14" rx="4" fill="currentColor" stroke="none" /><path d="m10 9 5 3-5 3V9Z" fill="#fff" stroke="none" /></>}
    {service === 'x' && <path d="M4 3h4.7l11.3 18h-4.7L4 3Zm0 18 6.7-7.4M13.3 10.4 20 3" {...common} strokeWidth="2" />}
    {service === 'facebook' && <path d="M14 21v-8h3l.5-3H14V8.2c0-.9.3-1.5 1.6-1.5h2V4.1c-.4-.1-1.4-.1-2.6-.1-2.6 0-4.3 1.6-4.3 4.5V10H8v3h2.7v8H14Z" fill="currentColor" stroke="none" />}
    {service === 'linkedin' && <><rect x="3" y="3" width="18" height="18" rx="2" fill="currentColor" stroke="none" /><path d="M7 10v7M7 7v.1M11 17v-7h3v1.2c.5-.9 1.2-1.4 2.3-1.4 1.7 0 2.7 1.1 2.7 3.2V17h-3v-3.4c0-.9-.3-1.4-1.1-1.4s-1.1.6-1.1 1.5V17h-2.8Z" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></>}
  </svg>
}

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
  const [bioHighlights, setBioHighlights] = useState([])
  const [bioHighlightsLoading, setBioHighlightsLoading] = useState(true)
  const [bioHighlightsError, setBioHighlightsError] = useState('')
  const [websiteUrl, setWebsiteUrl] = useState(profile?.website_url || '')
  const [socialLinks, setSocialLinks] = useState([])
  const [socialLinksLoading, setSocialLinksLoading] = useState(true)
  const [socialLinksError, setSocialLinksError] = useState('')
  const [newSocialService, setNewSocialService] = useState('')
  const [newSocialHandle, setNewSocialHandle] = useState('')
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState(profile?.avatar_url || '')
  const [removeAvatar, setRemoveAvatar] = useState(false)
  const [avatarError, setAvatarError] = useState('')
  const [bannerFile, setBannerFile] = useState(null)
  const [bannerExistingUrl, setBannerExistingUrl] = useState('')
  const [bannerFilePreview, setBannerFilePreview] = useState('')
  const [bannerPositionX, setBannerPositionX] = useState(profile?.banner_position_x ?? 50)
  const [bannerPositionY, setBannerPositionY] = useState(profile?.banner_position_y ?? 50)
  const [removeBanner, setRemoveBanner] = useState(false)
  const [bannerLoading, setBannerLoading] = useState(Boolean(profile?.banner_path))
  const [bannerError, setBannerError] = useState('')
  const bannerPreview = bannerFile ? bannerFilePreview : removeBanner ? '' : bannerExistingUrl
  const dialogRef = useRef(null)
  const normalizedPreviewUsername = username.trim().toLowerCase().replace(/^@/, '')
  const completionItems = [
    { label: 'Profile photo', complete: Boolean(avatarPreview) },
    { label: 'Profile banner', complete: Boolean(bannerPreview) },
    { label: 'Display name', complete: Boolean(displayName.trim()) },
    { label: 'Username', complete: /^[a-z0-9_]{3,24}$/.test(normalizedPreviewUsername) },
    { label: 'About you', complete: Boolean(bio.trim()) },
    { label: 'Website', complete: Boolean(websiteUrl.trim()) },
  ]
  const completionCount = completionItems.filter(item => item.complete).length

  useEffect(() => {
    let cancelled = false
    async function loadSocialLinks() {
      setSocialLinksLoading(true)
      setSocialLinksError('')
      const { data, error } = await supabase.from('profile_social_links')
        .select('service_key,handle,position')
        .eq('profile_id', user.id)
        .order('position', { ascending: true })
      if (cancelled) return
      if (error) setSocialLinksError(error.message || 'Could not load your social links.')
      else setSocialLinks(data || [])
      setSocialLinksLoading(false)
    }
    loadSocialLinks()
    return () => { cancelled = true }
  }, [user.id])

  useEffect(() => {
    let cancelled = false
    async function loadBioHighlights() {
      setBioHighlightsLoading(true)
      setBioHighlightsError('')
      const { data, error } = await supabase.from('profile_bio_highlights')
        .select('text,position')
        .eq('profile_id', user.id)
        .order('position', { ascending: true })
      if (cancelled) return
      if (error) setBioHighlightsError(error.message || 'Could not load your bio highlights.')
      else setBioHighlights((data || []).map(item => item.text))
      setBioHighlightsLoading(false)
    }
    loadBioHighlights()
    return () => { cancelled = true }
  }, [user.id])

  useEffect(() => {
    let cancelled = false
    async function loadBannerPreview(showLoading = false) {
      if (!profile?.banner_path) {
        setBannerExistingUrl('')
        setBannerLoading(false)
        return
      }
      if (showLoading) setBannerLoading(true)
      const { data, error } = await supabase.storage.from('profile-banners')
        .createSignedUrl(profile.banner_path, 300)
      if (cancelled) return
      if (error) setBannerError(error.message || 'Could not load your current banner.')
      else {
        setBannerExistingUrl(data.signedUrl)
        setBannerError('')
      }
      setBannerLoading(false)
    }
    loadBannerPreview(true)
    const refreshId = window.setInterval(() => loadBannerPreview(false), 4 * 60 * 1000)
    return () => {
      cancelled = true
      window.clearInterval(refreshId)
    }
  }, [profile?.banner_path])

  useEffect(() => {
    if (!bannerFile) {
      setBannerFilePreview('')
      return undefined
    }
    const preview = URL.createObjectURL(bannerFile)
    setBannerFilePreview(preview)
    return () => URL.revokeObjectURL(preview)
  }, [bannerFile])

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

      const normalizedHighlights = bioHighlights.map(item => item.trim())
      if (normalizedHighlights.some(item => !item)) throw new Error('Complete or remove every empty bio highlight before saving.')
      if (normalizedHighlights.some(item => item.length > 60)) throw new Error('Each bio highlight must be 60 characters or fewer.')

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
      const oldBannerPath = profile?.banner_path || null
      let nextBannerPath = removeBanner ? null : oldBannerPath
      let uploadedPath = null
      let uploadedBannerPath = null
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

        if (bannerFile) {
          const extension = AVATAR_TYPES[bannerFile.type]
          uploadedBannerPath = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`
          const { error: bannerUploadError } = await supabase.storage
            .from('profile-banners')
            .upload(uploadedBannerPath, bannerFile, {
              contentType: bannerFile.type,
              cacheControl: '300',
              upsert: false,
            })
          if (bannerUploadError) throw bannerUploadError
          nextBannerPath = uploadedBannerPath
        }

        const { error } = await supabase.from('profiles').update({
          display_name: displayName.trim(),
          username: normalizedUsername || null,
          bio: bio.trim(),
          website_url: normalizedWebsite || null,
          avatar_url: nextAvatarUrl,
          banner_path: nextBannerPath,
          banner_position_x: bannerPositionX,
          banner_position_y: bannerPositionY,
          updated_at: new Date().toISOString(),
        }).eq('id', user.id)
        if (error) {
          if (error.code === '23505') throw new Error('That username is already in use. Try another one.')
          throw error
        }

        profileUpdated = true
        const { error: socialLinksSaveError } = await supabase.rpc('replace_profile_social_links', {
          p_links: socialLinks.map((link, index) => ({ service_key: link.service_key, handle: link.handle, position: index + 1 })),
        })
        if (socialLinksSaveError) throw socialLinksSaveError
        const { error: highlightsSaveError } = await supabase.rpc('replace_profile_bio_highlights', {
          p_highlights: normalizedHighlights.map(text => ({ text })),
        })
        if (highlightsSaveError) throw highlightsSaveError
        if ((avatarFile || removeAvatar) && oldAvatarPath && oldAvatarPath !== uploadedPath) {
          await supabase.storage.from('profile-avatars').remove([oldAvatarPath])
        }
        if ((bannerFile || removeBanner) && oldBannerPath && oldBannerPath !== uploadedBannerPath) {
          const { error: oldBannerDeleteError } = await supabase.storage.from('profile-banners').remove([oldBannerPath])
          if (oldBannerDeleteError) setBannerError('Banner saved, but the previous image could not be removed.')
        }
        await refreshProfile(user)
        await queryClient.invalidateQueries()
      } catch (error) {
        if (!profileUpdated) {
          if (uploadedPath) await supabase.storage.from('profile-avatars').remove([uploadedPath])
          if (uploadedBannerPath) await supabase.storage.from('profile-banners').remove([uploadedBannerPath])
        }
        throw error
      }
    },
    onSuccess: onClose,
  })

  useDialogAccessibility({ dialogRef, onClose, busy: mutation.isPending })

  function selectBanner(event) {
    const selected = event.target.files?.[0] || null
    setBannerError('')
    if (selected && !Object.hasOwn(AVATAR_TYPES, selected.type)) {
      setBannerFile(null)
      setBannerError('Choose a JPEG, PNG, WebP, or AVIF image.')
      return
    }
    if (selected && selected.size > 8 * 1024 * 1024) {
      setBannerFile(null)
      setBannerError('Your profile banner must be 8 MB or smaller.')
      return
    }
    setBannerFile(selected)
    setRemoveBanner(false)
  }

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
            <small>{completionCount} of 6 details completed</small>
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
        <section className="profile-banner-editor" aria-labelledby="profile-banner-editor-title">
          <div className="profile-social-editor-heading"><div><strong id="profile-banner-editor-title">PROFILE BANNER</strong><small>A wide cover image at the top of your profile. Visible only to people allowed to view your profile.</small></div></div>
          <div className="profile-banner-preview">
            {bannerPreview ? <img src={bannerPreview} alt="Profile banner preview" style={{ objectPosition: `${bannerPositionX}% ${bannerPositionY}%` }} /> : <span>{bannerLoading ? 'Loading current banner…' : 'No profile banner selected'}</span>}
          </div>
          <label className="upload-field profile-banner-upload">
            <span>{bannerFile ? bannerFile.name : 'Choose a profile banner'}</span>
            <small>JPEG, PNG, WebP or AVIF · up to 8 MB. Wide images work best.</small>
            <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" onChange={selectBanner} />
          </label>
          {bannerPreview && <div className="profile-banner-crop-controls">
            <label>Horizontal crop <input type="range" min="0" max="100" value={bannerPositionX} onChange={event => setBannerPositionX(Number(event.target.value))} /></label>
            <label>Vertical crop <input type="range" min="0" max="100" value={bannerPositionY} onChange={event => setBannerPositionY(Number(event.target.value))} /></label>
          </div>}
          {bannerFile && <button className="avatar-remove-button" type="button" onClick={() => setBannerFile(null)}>Remove selected banner</button>}
          {profile?.banner_path && !removeBanner && !bannerFile && <button className="avatar-remove-button" type="button" onClick={() => { setRemoveBanner(true); setBannerError('') }}>Remove banner</button>}
          {removeBanner && <button className="avatar-remove-button" type="button" onClick={() => setRemoveBanner(false)}>Undo banner removal</button>}
          {bannerError && <p className="composer-error" role="alert">{bannerError}</p>}
        </section>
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
        <section className="profile-bio-highlights-editor" aria-labelledby="profile-bio-highlights-title">
          <div className="profile-social-editor-heading"><div><strong id="profile-bio-highlights-title">BIO HIGHLIGHTS</strong><small>Short details that stand out on your profile. Visitors see them in the order shown.</small></div><span>{bioHighlights.length}/3</span></div>
          {bioHighlightsLoading ? <p className="profile-social-editor-note">Loading highlights…</p> : <>
            {bioHighlights.map((item, index) => <div className="profile-bio-highlight-row" key={index}>
              <input value={item} maxLength={60} aria-label={`Bio highlight ${index + 1}`} onChange={event => setBioHighlights(items => items.map((value, itemIndex) => itemIndex === index ? event.target.value : value))} placeholder="A short detail about you" />
              <div>
                <button type="button" onClick={() => setBioHighlights(items => { const next = [...items]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next })} disabled={index === 0} aria-label={`Move highlight ${index + 1} earlier`}>↑</button>
                <button type="button" onClick={() => setBioHighlights(items => { const next = [...items]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return next })} disabled={index === bioHighlights.length - 1} aria-label={`Move highlight ${index + 1} later`}>↓</button>
                <button type="button" onClick={() => setBioHighlights(items => items.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove highlight ${index + 1}`}>×</button>
              </div>
            </div>)}
            {bioHighlights.length < 3 && <button type="button" className="profile-bio-highlight-add" onClick={() => setBioHighlights(items => [...items, ''])}>+ Add highlight</button>}
            {bioHighlightsError && <p className="profile-social-editor-error" role="alert">{bioHighlightsError}</p>}
            <small className="profile-social-editor-note">Each highlight can contain up to 60 characters. Maximum three.</small>
          </>}
        </section>
        <label className="composer-label">WEBSITE
          <input type="url" value={websiteUrl} onChange={event => setWebsiteUrl(event.target.value)} maxLength={200} placeholder="example.com" autoComplete="url" />
          <small>Add your website or public portfolio. It will be visible on your profile.</small>
        </label>
        <section className="profile-social-editor" aria-labelledby="profile-social-editor-title">
          <div className="profile-social-editor-heading"><div><strong id="profile-social-editor-title">SOCIAL LINKS</strong><small>Your profile shows app icons only. Visitors will not see your handles or URLs.</small></div><span>{socialLinks.length}/8</span></div>
          {socialLinksLoading ? <p className="profile-social-editor-note">Loading your social links…</p> : <>
            {socialLinks.map((link, index) => {
              const service = SOCIAL_SERVICES.find(item => item.key === link.service_key)
              return <div className="profile-social-editor-row" key={link.service_key}>
                <span className="profile-social-editor-icon"><SocialPlatformIcon service={link.service_key} /></span>
                <label><span>{service?.label || link.service_key}</span><input value={link.handle} onChange={event => setSocialLinks(items => items.map((item, itemIndex) => itemIndex === index ? { ...item, handle: event.target.value } : item))} maxLength={100} /></label>
                <div className="profile-social-editor-actions">
                  <button type="button" onClick={() => setSocialLinks(items => { const next = [...items]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next })} disabled={index === 0} aria-label={`Move ${service?.label || link.service_key} earlier`}>↑</button>
                  <button type="button" onClick={() => setSocialLinks(items => { const next = [...items]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return next })} disabled={index === socialLinks.length - 1} aria-label={`Move ${service?.label || link.service_key} later`}>↓</button>
                  <button type="button" onClick={() => setSocialLinks(items => items.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove ${service?.label || link.service_key}`}>×</button>
                </div>
              </div>
            })}
            {socialLinks.length < 8 && <div className="profile-social-add-row">
              <select value={newSocialService} onChange={event => setNewSocialService(event.target.value)} aria-label="Choose social platform"><option value="">Choose app…</option>{SOCIAL_SERVICES.filter(service => !socialLinks.some(link => link.service_key === service.key)).map(service => <option key={service.key} value={service.key}>{service.label}</option>)}</select>
              <input value={newSocialHandle} onChange={event => setNewSocialHandle(event.target.value)} placeholder={SOCIAL_SERVICES.find(item => item.key === newSocialService)?.placeholder || 'Account identifier'} aria-label="Social account identifier" maxLength={100} />
              <button type="button" disabled={!newSocialService || !newSocialHandle.trim()} onClick={() => { setSocialLinks(items => [...items, { service_key: newSocialService, handle: newSocialHandle.trim().replace(/^@/, '') }]); setNewSocialService(''); setNewSocialHandle('') }}>Add</button>
            </div>}
            {socialLinksError && <p className="profile-social-editor-error" role="alert">{socialLinksError}</p>}
            <small className="profile-social-editor-note">WhatsApp requires an international number with country code, without spaces. Other apps use usernames or public profile IDs. Up to eight platforms, one per app.</small>
          </>}
        </section>
        {mutation.isError && <p className="composer-error">{mutation.error.message || 'Could not save your profile.'}</p>}
        <button className="button button-primary composer-submit" type="submit" disabled={mutation.isPending || socialLinksLoading || Boolean(socialLinksError) || bioHighlightsLoading || Boolean(bioHighlightsError) || bannerLoading}>
          {mutation.isPending ? 'Saving profile…' : socialLinksLoading || bioHighlightsLoading || bannerLoading ? 'Loading profile details…' : 'Save profile'}
        </button>
      </form>
      <AccountDeletionPanel />
    </section>
  </div>
}
