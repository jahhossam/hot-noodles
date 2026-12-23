import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { useEffect } from 'react'
import { AuthProvider, useAuth } from '../contexts/AuthContext'

function ThemeSync() {
  const { profile } = useAuth()
  useEffect(() => {
    const preference = ['system', 'light', 'dark'].includes(profile?.theme_preference) ? profile.theme_preference : 'system'
    const accent = ['red', 'violet', 'blue', 'emerald', 'amber'].includes(profile?.accent_preference) ? profile.accent_preference : 'red'
    const motion = ['system', 'reduce', 'full'].includes(profile?.motion_preference) ? profile.motion_preference : 'system'
    const textSize = ['standard', 'large', 'largest'].includes(profile?.text_size_preference) ? profile.text_size_preference : 'standard'
    const contrast = ['standard', 'high'].includes(profile?.contrast_preference) ? profile.contrast_preference : 'standard'
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const effective = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference
      document.documentElement.dataset.theme = effective
      document.documentElement.dataset.themePreference = preference
      document.documentElement.dataset.accent = accent
      document.documentElement.dataset.motion = motion
      document.documentElement.dataset.textSize = textSize
      document.documentElement.dataset.contrast = contrast
      document.documentElement.style.colorScheme = effective
    }
    apply()
    if (preference !== 'system') return undefined
    media.addEventListener?.('change', apply)
    return () => media.removeEventListener?.('change', apply)
  }, [profile?.theme_preference, profile?.accent_preference, profile?.motion_preference, profile?.text_size_preference, profile?.contrast_preference])
  return null
}

export default function AppProviders({ children }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
      mutations: {
        retry: 0,
      },
    },
  }))

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider><ThemeSync />{children}</AuthProvider>
    </QueryClientProvider>
  )
}
