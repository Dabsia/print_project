import { api } from './api'

/** The wallet holds print credit. Balances and amounts are in kobo (N1 = 100 kobo). */

export function getWallet() {
  return api('/wallet')
}

export function listTransactions({ cursor, limit = 20 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) })
  if (cursor) params.set('cursor', cursor)
  return api(`/wallet/transactions?${params}`)
}

/**
 * Starts a top-up and sends the browser to Paystack's checkout page.
 * Paystack sends the student back to /wallet/topup-complete afterwards;
 * `returnTo` is where to go from there (the wallet, or a job waiting to be paid).
 */
export async function startTopup(amountKobo, returnTo) {
  const data = await api('/wallet/topups', { method: 'POST', body: returnTo ? { amountKobo, returnTo } : { amountKobo } })
  window.location.assign(data.authorizationUrl)
}

/** Asks the server to check the payment with Paystack. */
export function verifyTopup(reference) {
  return api(`/wallet/topups/${encodeURIComponent(reference)}/verify`, { method: 'POST' })
}

export function payForJob(jobId) {
  return api(`/print-jobs/${encodeURIComponent(jobId)}/pay`, { method: 'POST' })
}

/** "2,000" or "2000.50" typed by a student → kobo, or NaN. */
export function nairaInputToKobo(text) {
  const cleaned = String(text).replace(/[,\s₦N]/gi, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return NaN
  return Math.round(Number(cleaned) * 100)
}
