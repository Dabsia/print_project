/**
 * Where to go after signing in: back to the page that sent them to /login
 * (only pages in this app, never another site), or the dashboard.
 */
export function returnPath(location) {
  const from = location.state?.from
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') ? from : '/dashboard'
}
