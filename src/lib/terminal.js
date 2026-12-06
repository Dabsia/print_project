/**
 * Talks to the API as a printer, for the touchscreen beside it. The printer's
 * key is set up once: the screen's start-up address ends in #key=…, which is
 * moved into this browser's storage and taken off the address straight away.
 * The part after # never leaves the browser, so the key isn't sent to or
 * logged by any server. This page never signs in as a student.
 */
import { ApiError } from './api'

const BASE = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`
const STORAGE_KEY = 'ysp_printer_key'
const KEY_SHAPE = /^ysp_prn_[A-Za-z0-9_-]{43}$/

/** Reads the printer key, taking it from the address first if it's there. */
export function loadPrinterKey() {
  const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('key')
  if (fromHash && KEY_SHAPE.test(fromHash)) {
    localStorage.setItem(STORAGE_KEY, fromHash)
    window.history.replaceState(null, '', window.location.pathname)
  }
  const key = localStorage.getItem(STORAGE_KEY)
  return key && KEY_SHAPE.test(key) ? key : null
}

export function forgetPrinterKey() {
  localStorage.removeItem(STORAGE_KEY)
}

async function call(key, path, { method = 'GET', body } = {}) {
  let res
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        Authorization: `Printer ${key}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'No internet connection. Trying again…')
  }
  if (res.status === 204) return null
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error?.code ?? 'UNKNOWN_ERROR',
      data?.error?.message ?? 'Something went wrong. Please try again.',
      data?.error?.details,
    )
  }
  return data
}

export const terminalApi = (key) => ({
  screen: () => call(key, '/terminal/screen'),
  signIn: (code) => call(key, '/terminal/sign-in', { method: 'POST', body: { code } }),
  touch: () => call(key, '/terminal/touch', { method: 'POST' }),
  print: (jobIds) => call(key, '/terminal/print', { method: 'POST', body: { jobIds } }),
  signOut: () => call(key, '/terminal/sign-out', { method: 'POST' }),
})
