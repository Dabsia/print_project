import { api } from './api'

/** Print stations students can go to. */
export async function listPrinters() {
  const data = await api('/printers')
  return data.printers
}

/** The phone scanned the QR code on a printer's screen. */
export function connectToPrinter(token) {
  return api('/printers/connect', { method: 'POST', body: { token } })
}

export function disconnectFromPrinter() {
  return api('/printers/disconnect', { method: 'POST' })
}

/** Which printer the student is signed in at, and how their printing is going. */
export function printerSession() {
  return api('/printers/session')
}

/**
 * Pulls the sign-in token out of a scanned QR code. Only accepts this app's
 * own /connect links, so scanning some other QR code does nothing.
 */
export function tokenFromQr(text) {
  try {
    const url = new URL(text)
    if (url.origin !== window.location.origin || url.pathname !== '/connect') return null
    return new URLSearchParams(url.hash.slice(1)).get('t')
  } catch {
    return null
  }
}
