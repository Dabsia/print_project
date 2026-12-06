import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from './AuthContext'
import { returnPath } from './returnPath'

function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50" role="status" aria-live="polite">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-teal-600 border-t-transparent" />
      <span className="sr-only">Loading…</span>
    </div>
  )
}

/**
 * Pages that need a signed-in user. Others are sent to /login and brought back
 * after, with the #part kept (a scanned printer QR code carries its token there).
 */
export function RequireAuth() {
  const { status } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <FullPageSpinner />
  if (status === 'signedOut') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />
  }
  return <Outlet />
}

/**
 * Login and signup: someone already signed in goes back where they came from.
 * This also runs the moment a login succeeds, so it must use the same address
 * the login page would.
 */
export function RedirectIfSignedIn() {
  const { status } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <FullPageSpinner />
  if (status === 'signedIn') return <Navigate to={returnPath(location)} replace />
  return <Outlet />
}
