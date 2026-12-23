import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const [recoveryMode, setRecoveryMode] = useState(false)

  const refreshProfile = useCallback(async (activeUser) => {
    if (!activeUser) {
      setProfile(null)
      return null
    }
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', activeUser.id)
      .maybeSingle()
    if (error) throw error
    setProfile(data)
    return data
  }, [])

  useEffect(() => {
    let alive = true

    async function initialize() {
      const { data, error } = await supabase.auth.getSession()
      if (!alive) return
      if (error) console.error('Session initialization failed:', error)
      const activeUser = data.session?.user ?? null
      setUser(activeUser)
      if (activeUser) {
        try {
          await refreshProfile(activeUser)
        } catch (profileError) {
          console.error('Profile initialization failed:', profileError)
        }
      }
      if (alive) setAuthReady(true)
    }

    initialize()
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      const activeUser = session?.user ?? null
      setUser(activeUser)
      if (event === 'PASSWORD_RECOVERY') setRecoveryMode(true)
      if (event === 'SIGNED_OUT') setRecoveryMode(false)
      if (!activeUser) {
        setProfile(null)
      } else {
        // Defer Supabase queries until the auth callback has completed.
        window.setTimeout(() => {
          if (alive) refreshProfile(activeUser).catch(error => console.error('Profile refresh failed:', error))
        }, 0)
      }
    })

    return () => {
      alive = false
      listener.subscription.unsubscribe()
    }
  }, [refreshProfile])

  const signOut = useCallback(async () => {
    const { error } = await supabase.auth.signOut()
    if (error) throw error
  }, [])

  const clearRecoveryMode = useCallback(() => setRecoveryMode(false), [])

  const value = useMemo(
    () => ({ user, profile, authReady, recoveryMode, clearRecoveryMode, refreshProfile, signOut }),
    [user, profile, authReady, recoveryMode, clearRecoveryMode, refreshProfile, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}
