import { api, apiBlob, apiUpload } from './api'

/**
 * Documents live on the server. The browser only remembers which ones are in
 * the print job being set up (their IDs, in sessionStorage), never the files.
 */

export const ACCEPTED_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
export const ACCEPT_ATTRIBUTE = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png'
export const MAX_UPLOAD_MB = 10
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024

/**
 * A quick check before uploading, so students don't wait for an upload that
 * will be refused. The server checks again properly, from the file's contents.
 */
export function uploadProblem(file) {
  const looksSupported = ACCEPTED_TYPES.includes(file.type) || /\.(pdf|jpe?g|png)$/i.test(file.name)
  if (!looksSupported) return `"${file.name}" isn't a PDF, JPG or PNG file. Save Word documents as PDF first.`
  if (file.size > MAX_UPLOAD_BYTES) return `"${file.name}" is larger than ${MAX_UPLOAD_MB} MB.`
  if (file.size === 0) return `"${file.name}" is empty.`
  return null
}

export async function uploadDocument(file, { onProgress, signal } = {}) {
  const data = await apiUpload('/documents', file, {
    headers: { 'X-File-Name': encodeURIComponent(file.name) },
    onProgress,
    signal,
  })
  return data.document
}

export async function listDocuments() {
  const data = await api('/documents')
  return data.documents
}

export function deleteDocument(id) {
  return api(`/documents/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/**
 * Opens a document in a new tab. The tab is opened straight away (while we
 * still have the click), because browsers block pop-ups opened after waiting
 * for a download.
 */
export async function openDocument(doc) {
  const tab = window.open('', '_blank')
  try {
    const blob = await apiBlob(`/documents/${encodeURIComponent(doc.id)}/file`)
    const url = URL.createObjectURL(new Blob([blob], { type: doc.contentType }))
    if (tab) {
      tab.location.href = url
    } else {
      const link = document.createElement('a')
      link.href = url
      link.download = doc.name
      link.click()
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (err) {
    tab?.close()
    throw err
  }
}

export function formatFileSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// --- The print job being set up ---

const DRAFT_KEY = 'ysp:draft-document-ids'

export function getDraftDocumentIds() {
  try {
    const ids = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function setDraftDocumentIds(ids) {
  try {
    if (ids.length === 0) sessionStorage.removeItem(DRAFT_KEY)
    else sessionStorage.setItem(DRAFT_KEY, JSON.stringify(ids))
  } catch {
    // Storage can be unavailable (private mode); the draft just won't survive a reload.
  }
}

/**
 * Earlier versions of the app kept uploaded files in the browser's IndexedDB
 * (idb-keyval's "keyval-store"). They're personal documents, so remove them.
 */
export function removeFilesSavedByOldVersion() {
  try {
    indexedDB?.deleteDatabase('keyval-store')
  } catch {
    // Nothing to remove, or IndexedDB isn't available.
  }
}
