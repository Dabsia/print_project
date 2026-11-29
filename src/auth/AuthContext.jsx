import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import * as client from '../lib/api'

const AuthContext = createContext(null)

/**
 * Holds who is signed in. On first load it asks the server whether the
 * refresh cookie still holds a session, so a reload keeps you signed in.
 * status: 'loading' until that answer arrives, then 'signedIn' or 'signedOut'.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [status, setStatus] = useState('loading')

  useEffect(() => {
    let cancelled = false
    client
      .refreshSession()
      .then((restored) => {
        if (cancelled) return
        setUser(restored)
        setStatus(restored ? 'signedIn' : 'signedOut')
      })
      .catch(() => {
        // Server unreachable: treat as signed out; pages can retry later.
        if (!cancelled) setStatus('signedOut')
      })
    const stop = client.onSessionEnded(() => {
      setUser(null)
      setStatus('signedOut')
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [])

  const signedIn = useCallback((nextUser) => {
    setUser(nextUser)
    setStatus('signedIn')
    return nextUser
  }, [])

  const value = useMemo(
    () => ({
      user,
      status,
      login: async (email, password) => signedIn(await client.login(email, password)),
      signup: async (fields) => signedIn(await client.signup(fields)),
      logout: async () => {
        try {
          await client.logout()
        } finally {
          setUser(null)
          setStatus('signedOut')
        }
      },
      /** Replaces the cached user after a profile update. */
      setUser,
    }),
    [user, status, signedIn],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react/only-export-components
export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>')
  return value
}
