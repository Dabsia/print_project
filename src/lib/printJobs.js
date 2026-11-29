import { api } from './api'

/** Prices and totals are worked out by the server. These just display them. */

export function getPricing() {
  return api('/print-jobs/pricing')
}

export async function quoteJob(body) {
  const data = await api('/print-jobs/quote', { method: 'POST', body })
  return data.quote
}

/**
 * Creates the job. The key makes retries safe: sending the same request with
 * the same key returns the job already created instead of a second one.
 */
export async function createJob(body, idempotencyKey) {
  const data = await api('/print-jobs', { method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey } })
  return data.job
}

export function listJobs({ cursor, limit = 20 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) })
  if (cursor) params.set('cursor', cursor)
  return api(`/print-jobs?${params}`)
}

export async function getJob(id) {
  const data = await api(`/print-jobs/${encodeURIComponent(id)}`)
  return data.job
}

export async function cancelJob(id) {
  const data = await api(`/print-jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
  return data.job
}

/** 150000 kobo → "N1,500.00" */
export function formatNaira(kobo) {
  return `N${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export const COLOR_MODE_LABELS = { BW: 'Black & White', COLOR: 'Color' }
export const PAPER_SIZE_LABELS = { A4: 'A4 Standard', A3: 'A3', LETTER: 'Letter' }

const STATUS = {
  AWAITING_PAYMENT: { label: 'AWAITING PAYMENT', style: 'bg-yellow-100 text-yellow-700', filter: 'Pending' },
  QUEUED: { label: 'QUEUED', style: 'bg-yellow-100 text-yellow-700', filter: 'Pending' },
  PRINTING: { label: 'PRINTING', style: 'bg-blue-100 text-blue-700', filter: 'Printing' },
  PRINTED: { label: 'PRINTED', style: 'bg-green-100 text-green-700', filter: 'Printed' },
  FAILED: { label: 'FAILED', style: 'bg-red-100 text-red-700', filter: 'Cancelled' },
  CANCELLED: { label: 'CANCELLED', style: 'bg-red-100 text-red-700', filter: 'Cancelled' },
  EXPIRED: { label: 'EXPIRED', style: 'bg-gray-100 text-gray-700', filter: 'Cancelled' },
}

export function jobStatus(status) {
  return STATUS[status] ?? { label: status, style: 'bg-gray-100 text-gray-700', filter: 'All' }
}

/** "Thesis.pdf" or "Thesis.pdf + 2 more" */
export function jobTitle(job) {
  const [first, ...rest] = job.items
  return rest.length === 0 ? first.documentName : `${first.documentName} + ${rest.length} more`
}

export function formatDate(iso, withTime = false) {
  const date = new Date(iso)
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  if (!withTime) return day
  return `${day} • ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
}

/** A random key for one attempt at creating a job. */
export function newIdempotencyKey() {
  return crypto.randomUUID()
}
