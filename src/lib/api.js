/**
 * Talks to the YourSmartPrint API.
 *
 * The access token lives only in this module's memory (never localStorage),
 * so a malicious script can't read it from storage. The refresh token is an
 * HttpOnly cookie the browser sends to /api/v1/auth itself; JavaScript never
 * sees it. On page load, and whenever a request comes back 401, we swap the
 * cookie for a fresh access token.
 *
 * In development Vite proxies /api to the server (see vite.config.js), so the
 * API is same-site and the cookie works. In production, proxy /api the same
 * way (Netlify _redirects), or set VITE_API_URL.
 */

const BASE = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`

let accessToken = null
let refreshing = null
const sessionEndedListeners = new Set()

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

/** Calls the API once, with no retry. */
async function send(path, { method = 'GET', body, token, headers: extraHeaders } = {}) {
  const headers = { ...extraHeaders }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`

  let res
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      credentials: 'include',
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach YourSmartPrint. Check your connection and try again.')
  }

  if (res.status === 204) return null
  if (!res.ok) throw await errorFrom(res)
  return res.json().catch(() => null)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Swaps the refresh cookie for a new access token. Returns the user, or null
 * if there is no valid session. Only one refresh runs at a time, in this tab
 * (shared promise) and across tabs (Web Lock), because each refresh cookie
 * works only once.
 */
export function refreshSession() {
  refreshing ??= (async () => {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const data = await send('/auth/refresh', { method: 'POST' })
          accessToken = data.accessToken
          return data.user
        } catch (err) {
          // Another tab refreshed at the same moment; its new cookie is now ours.
          if (err.code === 'REFRESH_CONFLICT' && attempt === 0) {
            await wait(250)
            continue
          }
          if (err.status === 401) {
            accessToken = null
            return null
          }
          throw err
        }
      }
      return null
    }
    return navigator.locks ? navigator.locks.request('ysp-auth-refresh', run) : run()
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

/**
 * Runs `call(token)` with the current access token. If the token has expired,
 * refreshes once and tries again; if the session is gone, tells listeners.
 */
async function withAccessToken(call) {
  if (!accessToken) await refreshSession()
  try {
    return await call(accessToken)
  } catch (err) {
    if (err.status !== 401 || err.code !== 'UNAUTHENTICATED') throw err
    const user = await refreshSession()
    if (!user) {
      sessionEndedListeners.forEach((listener) => listener())
      throw err
    }
    return call(accessToken)
  }
}

/** Calls an endpoint that needs a signed-in user, refreshing once if needed. */
export function api(path, options = {}) {
  return withAccessToken((token) => send(path, { ...options, token }))
}

async function errorFrom(res) {
  const data = await res.json().catch(() => null)
  return new ApiError(
    res.status,
    data?.error?.code ?? 'UNKNOWN_ERROR',
    data?.error?.message ?? 'Something went wrong. Please try again.',
    data?.error?.details,
  )
}

/** Downloads a file from an endpoint that needs a signed-in user. Returns a Blob. */
export function apiBlob(path) {
  return withAccessToken(async (token) => {
    let res
    try {
      res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${token}` }, credentials: 'include' })
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach YourSmartPrint. Check your connection and try again.')
    }
    if (!res.ok) throw await errorFrom(res)
    return res.blob()
  })
}

/**
 * Uploads a file as the raw request body. Uses XMLHttpRequest rather than
 * fetch because only it reports upload progress, which matters on slow
 * campus and mobile connections. `onProgress` gets a number from 0 to 1.
 */
export function apiUpload(path, file, { headers = {}, onProgress, signal } = {}) {
  return withAccessToken(
    (token) =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.open('POST', BASE + path)
        xhr.withCredentials = true
        xhr.setRequestHeader('Authorization', `Bearer ${token}`)
        xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
        for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)

        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) onProgress?.(e.loaded / e.total)
        }
        xhr.onload = () => {
          let data = null
          try {
            data = JSON.parse(xhr.responseText)
          } catch {
            // Not JSON (e.g. a proxy error page); handled below.
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data)
            return
          }
          reject(
            new ApiError(
              xhr.status,
              data?.error?.code ?? 'UNKNOWN_ERROR',
              data?.error?.message ?? 'The upload failed. Please try again.',
              data?.error?.details,
            ),
          )
        }
        xhr.onerror = () =>
          reject(new ApiError(0, 'NETWORK_ERROR', 'The upload was interrupted. Check your connection and try again.'))
        xhr.onabort = () => reject(new ApiError(0, 'ABORTED', 'The upload was cancelled.'))

        if (signal) {
          if (signal.aborted) {
            reject(new ApiError(0, 'ABORTED', 'The upload was cancelled.'))
            return
          }
          signal.addEventListener('abort', () => xhr.abort(), { once: true })
        }
        xhr.send(file)
      }),
  )
}

/** Lets the app react when the session ends (e.g. signed out on another device). */
export function onSessionEnded(listener) {
  sessionEndedListeners.add(listener)
  return () => sessionEndedListeners.delete(listener)
}

// --- Auth endpoints (these don't need an access token) ---

export async function login(email, password) {
  const data = await send('/auth/login', { method: 'POST', body: { email, password } })
  accessToken = data.accessToken
  return data.user
}

export async function signup(fields) {
  const data = await send('/auth/signup', { method: 'POST', body: fields })
  accessToken = data.accessToken
  return data.user
}

export async function logout() {
  try {
    await send('/auth/logout', { method: 'POST' })
  } finally {
    accessToken = null
  }
}

export function requestPasswordReset(email) {
  return send('/auth/forgot-password', { method: 'POST', body: { email } })
}

export function resetPassword(token, password) {
  return send('/auth/reset-password', { method: 'POST', body: { token, password } })
}

/**
 * Turns the server's validation details into { fieldName: message }, for
 * showing each problem under its own input.
 */
export function fieldErrors(err) {
  if (!(err instanceof ApiError) || !Array.isArray(err.details)) return {}
  const errors = {}
  for (const issue of err.details) {
    const field = String(issue.path ?? '').split('.').pop()
    if (field && !errors[field]) errors[field] = issue.message
  }
  return errors
}
