import { ArrowLeft, X, Plus, ArrowRight, Eye, FileText } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Header from '../components/Header/Header'
import FormMessage, { FieldError } from '../components/auth/FormMessage'
import { useState, useEffect, useRef } from 'react'
import { useAuth } from '../auth/AuthContext'
import {
  ACCEPT_ATTRIBUTE,
  deleteDocument,
  formatFileSize,
  getDraftDocumentIds,
  listDocuments,
  openDocument,
  removeFilesSavedByOldVersion,
  setDraftDocumentIds,
  uploadDocument,
  uploadProblem,
} from '../lib/documents'
import { createJob, formatNaira, getPricing, newIdempotencyKey, quoteJob } from '../lib/printJobs'

const QUOTE_DELAY_MS = 350
const NO_PROBLEMS = { byIndex: {}, general: '' }

/** Splits the server's errors into ones for each document's page range and a general one. */
function quoteProblems(err) {
  const byIndex = {}
  for (const issue of Array.isArray(err.details) ? err.details : []) {
    const match = /^items\.(\d+)\.(pageRange|documentId)$/.exec(issue.path ?? '')
    if (match && match[2] === 'pageRange') byIndex[match[1]] = issue.message
  }
  return { byIndex, general: Object.keys(byIndex).length > 0 ? '' : err.message }
}

export default function ConfigurePrintJobPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  // "Reprint" on a past job opens this page with that job's settings.
  const reprint = location.state?.reprint

  const [documents, setDocuments] = useState([]) // Documents from the server, in the order added
  const [isLoading, setIsLoading] = useState(true)
  const [uploading, setUploading] = useState(null) // { name, progress } while adding a file
  const [removingId, setRemovingId] = useState(null)
  const [error, setError] = useState('')

  const fileInputRef = useRef(null)

  // Start from the reprinted job's settings, or the student's saved preferences.
  const [colorMode, setColorMode] = useState(reprint?.colorMode ?? (user.preferences.bwEconomyMode ? 'BW' : 'COLOR'))
  const [paperSize, setPaperSize] = useState(reprint?.paperSize ?? 'A4')
  const [copiesText, setCopiesText] = useState(String(reprint?.copies ?? 1))
  const [doubleSided, setDoubleSided] = useState(reprint?.doubleSided ?? user.preferences.defaultDoubleSided)
  const [pageRanges, setPageRanges] = useState(reprint?.pageRanges ?? {}) // { [documentId]: "1-5, 8" }

  const [pricing, setPricing] = useState(null)
  // The server's answer, and which job it was for: { body, quote, error }
  const [quoteState, setQuoteState] = useState({ body: null, quote: null, error: NO_PROBLEMS })
  const [submitting, setSubmitting] = useState(false)
  const attemptRef = useRef(null) // { body, key } for the current "create job" attempt

  const copies = /^\d+$/.test(copiesText.trim()) ? Number(copiesText) : NaN
  const copiesProblem = Number.isInteger(copies) && copies >= 1 && copies <= 100 ? '' : 'Enter a number from 1 to 100.'

  const jobBody = {
    items: documents.map((doc) => {
      const range = (pageRanges[doc.id] ?? '').trim()
      return range ? { documentId: doc.id, pageRange: range } : { documentId: doc.id }
    }),
    colorMode,
    paperSize,
    copies,
    doubleSided,
  }
  const jobBodyJson = JSON.stringify(jobBody)

  // A price is shown only if it was worked out for exactly these settings.
  const quoteReady = documents.length > 0 && !copiesProblem
  const quoteIsCurrent = quoteReady && quoteState.body === jobBodyJson
  const quoting = quoteReady && !quoteIsCurrent
  const quote = quoteIsCurrent ? quoteState.quote : null
  const quoteError = quoteIsCurrent ? quoteState.error : NO_PROBLEMS

  const saveDocuments = (docs) => {
    setDocuments(docs)
    setDraftDocumentIds(docs.map((doc) => doc.id))
  }

  // Load this print job's documents from the server.
  useEffect(() => {
    removeFilesSavedByOldVersion()
    let cancelled = false
    const loadDocuments = async () => {
      const ids = getDraftDocumentIds()
      if (ids.length === 0) {
        navigate('/upload-doc', { replace: true })
        return
      }
      try {
        const all = await listDocuments()
        if (cancelled) return
        const byId = new Map(all.map((doc) => [doc.id, doc]))
        // Drop any that were deleted or have expired since.
        const docs = ids.map((id) => byId.get(id)).filter(Boolean)
        if (docs.length === 0) {
          setDraftDocumentIds([])
          navigate('/upload-doc', { replace: true })
          return
        }
        saveDocuments(docs)
      } catch (err) {
        if (!cancelled) setError(err.message)
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    loadDocuments()
    getPricing()
      .then((data) => !cancelled && setPricing(data.pricePerPageKobo))
      .catch(() => {}) // Only used for the labels; the quote still shows the price.
    return () => {
      cancelled = true
    }
  }, [navigate])

  // Ask the server for the price whenever the job changes, shortly after the
  // student stops typing. Only the latest answer is used.
  useEffect(() => {
    if (!quoteReady) return
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const result = await quoteJob(JSON.parse(jobBodyJson))
        if (!stale) setQuoteState({ body: jobBodyJson, quote: result, error: NO_PROBLEMS })
      } catch (err) {
        if (!stale) setQuoteState({ body: jobBodyJson, quote: null, error: quoteProblems(err) })
      }
    }, QUOTE_DELAY_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [jobBodyJson, quoteReady])

  // Handle Add More Documents
  const handleAddMoreClick = () => {
    if (!uploading) fileInputRef.current?.click()
  }

  const handleFileInputChange = async (e) => {
    const files = Array.from(e.target.files || [])
    // Reset the input so the same file can be picked again
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (files.length === 0) return
    setError('')

    let current = documents
    const problems = []
    for (const file of files) {
      const problem = uploadProblem(file)
      if (problem) {
        problems.push(problem)
        continue
      }
      setUploading({ name: file.name, progress: 0 })
      try {
        const doc = await uploadDocument(file, {
          onProgress: (progress) => setUploading({ name: file.name, progress }),
        })
        current = [...current, doc]
        saveDocuments(current)
      } catch (err) {
        problems.push(`"${file.name}": ${err.message}`)
      }
    }
    setUploading(null)
    if (problems.length > 0) setError(problems.join(' '))
  }

  // Remove a document. It's deleted from the server too.
  const handleRemoveDocument = async (id) => {
    setError('')
    setRemovingId(id)
    try {
      await deleteDocument(id)
    } catch (err) {
      // Already gone is fine; anything else, keep it in the list.
      if (err.code !== 'DOCUMENT_NOT_FOUND') {
        setError(err.message)
        setRemovingId(null)
        return
      }
    }
    setRemovingId(null)
    const updatedDocs = documents.filter((doc) => doc.id !== id)
    saveDocuments(updatedDocs)
    setPageRanges(({ [id]: _removed, ...rest }) => rest)
    if (updatedDocs.length === 0) navigate('/upload-doc')
  }

  // View a specific file
  const handleViewFile = async (doc) => {
    setError('')
    try {
      await openDocument(doc)
    } catch (err) {
      setError(err.message)
    }
  }

  const handleProceed = async () => {
    setError('')
    setSubmitting(true)
    // Retrying the same job reuses its key, so it can't be created twice.
    if (attemptRef.current?.body !== jobBodyJson) {
      attemptRef.current = { body: jobBodyJson, key: newIdempotencyKey() }
    }
    try {
      const job = await createJob(jobBody, attemptRef.current.key)
      setDraftDocumentIds([])
      navigate(`/print-job-details/${job.id}`, { state: { justCreated: true } })
    } catch (err) {
      if (err.code === 'VALIDATION_FAILED' || err.code === 'DOCUMENT_UNAVAILABLE') {
        setQuoteState({ body: jobBodyJson, quote: null, error: quoteProblems(err) })
      } else {
        setError(err.message)
      }
      setSubmitting(false)
    }
  }

  const priceLabel = (mode) => (pricing ? ` (${formatNaira(pricing[mode][paperSize]).replace('.00', '')}/page)` : '')
  const canProceed = quote && !quoting && !quoteError.general && !submitting && !uploading && !copiesProblem
  const showFigure = (value) => (quote && !quoting ? value : '—')

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
        <Header />
        <main className="flex-1 flex items-center justify-center">
          <p className="text-gray-500">Loading documents...</p>
        </main>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col relative">
      <Header />
      <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8 pb-28 lg:pb-8 max-w-7xl mx-auto w-full">
        <Link to="/upload-doc" className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1">
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>

        <div className="mb-6 sm:mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-2">Configure Print Job</h1>
          <p className="text-gray-500 text-sm">Choose how you want your document printed and view immediate cost estimations.</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-8">
          <div className="lg:col-span-2 space-y-4">

            {/* Hidden Input for Add More Documents */}
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPT_ATTRIBUTE}
              multiple
              onChange={handleFileInputChange}
              className="hidden"
            />

            {/* Documents List */}
            {documents.map((doc, index) => (
              <div
                key={doc.id}
                className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100"
              >
                <div className="flex items-start sm:items-center justify-between gap-3 sm:gap-4">
                  <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                    <div className="w-10 h-10 sm:w-12 sm:h-12 bg-red-50 rounded-lg flex items-center justify-center flex-shrink-0">
                      {doc.contentType.startsWith('image/') ? (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-red-500">
                          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                          <circle cx="8.5" cy="8.5" r="1.5" />
                          <polyline points="21 15 16 10 5 21" />
                        </svg>
                      ) : (
                        <FileText className="w-5 h-5 sm:w-6 sm:h-6 text-red-500" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-900 text-base sm:text-lg break-words line-clamp-2 sm:truncate">{doc.name}</p>
                      <p className="text-gray-500 text-xs sm:text-sm mt-0.5">
                        {formatFileSize(doc.sizeBytes)} • {doc.pageCount} {doc.pageCount === 1 ? 'Page' : 'Pages'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 sm:gap-4 flex-shrink-0">
                    <button
                      onClick={() => handleViewFile(doc)}
                      aria-label={`View ${doc.name}`}
                      className="w-9 h-9 sm:w-auto sm:h-auto rounded-full sm:rounded-none flex items-center justify-center text-teal-600 font-semibold text-sm hover:text-teal-700 hover:bg-teal-50 sm:hover:bg-transparent transition-colors"
                    >
                      <Eye className="w-4 h-4 sm:hidden" aria-hidden="true" />
                      <span className="hidden sm:inline">View File</span>
                    </button>
                    <button
                      onClick={() => handleRemoveDocument(doc.id)}
                      disabled={removingId === doc.id || submitting}
                      aria-label={`Remove ${doc.name}`}
                      className="w-9 h-9 sm:w-8 sm:h-8 rounded-full bg-gray-100 flex items-center justify-center hover:bg-gray-200 disabled:opacity-50 transition-colors"
                    >
                      <X className="w-4 h-4 text-gray-500" />
                    </button>
                  </div>
                </div>

                {/* Page range for this document (a single image is always one page) */}
                {doc.pageCount > 1 && (
                  <div className="mt-3 sm:mt-4 pt-3 sm:pt-4 border-t border-gray-100">
                    <label htmlFor={`range-${doc.id}`} className="block text-sm font-medium text-gray-700 mb-2">
                      Pages to Print
                    </label>
                    <input
                      id={`range-${doc.id}`}
                      type="text"
                      value={pageRanges[doc.id] ?? ''}
                      onChange={(e) => setPageRanges((current) => ({ ...current, [doc.id]: e.target.value }))}
                      placeholder={`All pages (1-${doc.pageCount}), or e.g. 1-5, 8, 11-13`}
                      aria-invalid={Boolean(quoteError.byIndex[index])}
                      className={`w-full px-4 py-3 border rounded-lg bg-gray-50 text-gray-900 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent ${
                        quoteError.byIndex[index] ? 'border-red-300' : 'border-gray-200'
                      }`}
                    />
                    <FieldError>{quoteError.byIndex[index]}</FieldError>
                  </div>
                )}
              </div>
            ))}

            {error && <FormMessage>{error}</FormMessage>}

            {/* Add More Documents */}
            <button
              onClick={handleAddMoreClick}
              disabled={Boolean(uploading) || submitting}
              className="w-full border-2 border-dashed border-teal-300 rounded-xl p-4 flex items-center justify-center gap-2 text-teal-600 font-semibold hover:bg-teal-50 disabled:cursor-wait transition-colors bg-white"
            >
              {uploading ? (
                <span className="truncate">
                  Uploading {uploading.name}… {Math.round(uploading.progress * 100)}%
                </span>
              ) : (
                <>
                  <Plus className="w-5 h-5" /> Add More Documents
                </>
              )}
            </button>

            {/* Print Settings */}
            <div className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100">
              <h2 className="text-lg font-bold text-gray-900 mb-4 sm:mb-6">Print Settings</h2>
              <div className="grid grid-cols-2 gap-4 sm:gap-5">
                <div className="col-span-2 md:col-span-1">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Color Mode</label>
                  <select value={colorMode} onChange={(e) => setColorMode(e.target.value)} className="w-full px-4 py-3 border border-gray-200 rounded-lg bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent">
                    <option value="BW">Black & White{priceLabel('BW')}</option>
                    <option value="COLOR">Color{priceLabel('COLOR')}</option>
                  </select>
                </div>
                <div className="col-span-2 md:col-span-1">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Paper Size</label>
                  <select value={paperSize} onChange={(e) => setPaperSize(e.target.value)} className="w-full px-4 py-3 border border-gray-200 rounded-lg bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent">
                    <option value="A4">A4 Standard</option>
                    <option value="A3">A3</option>
                    <option value="LETTER">Letter</option>
                  </select>
                </div>
                <div className="hidden md:block">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Total Pages</label>
                  <input type="text" value={showFigure(quote?.pagesPerCopy)} readOnly className="w-full px-4 py-3 border border-gray-200 rounded-lg bg-gray-100 text-gray-500 cursor-not-allowed focus:outline-none" />
                </div>
                <div>
                  <label htmlFor="copies" className="block text-sm font-medium text-gray-700 mb-2">Copies</label>
                  <input
                    id="copies"
                    type="number"
                    inputMode="numeric"
                    value={copiesText}
                    onChange={(e) => setCopiesText(e.target.value)}
                    min="1"
                    max="100"
                    aria-invalid={Boolean(copiesProblem)}
                    className={`w-full px-4 py-3 border rounded-lg bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent ${copiesProblem ? 'border-red-300' : 'border-gray-200'}`}
                  />
                  <FieldError>{copiesProblem}</FieldError>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Double-Sided<span className="hidden sm:inline"> Printing</span>
                  </label>
                  <div className="flex items-center h-[50px] px-3 sm:px-4 border border-gray-200 rounded-lg bg-gray-50">
                    <button
                      onClick={() => setDoubleSided(!doubleSided)}
                      role="switch"
                      aria-checked={doubleSided}
                      aria-label="Double-sided printing"
                      className={`relative w-12 h-6 rounded-full transition-colors ${doubleSided ? 'bg-teal-600' : 'bg-gray-300'}`}
                    >
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${doubleSided ? 'left-7' : 'left-1'}`} />
                    </button>
                    <span className="ml-2 sm:ml-3 text-sm text-gray-600">{doubleSided ? 'On' : 'Off'}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Price Details */}
          <div className="lg:col-span-1">
            <div className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100 lg:sticky lg:top-24">
              <h2 className="text-lg font-bold text-gray-900 mb-4 sm:mb-6">Price Details</h2>
              <div className="space-y-4 lg:mb-6">
                <div className="flex justify-between text-sm"><span className="text-gray-600">Color mode fee</span><span className="text-gray-900 font-medium">{showFigure(quote && `${formatNaira(quote.unitPriceKobo)} / pg`)}</span></div>
                <div className="flex justify-between text-sm"><span className="text-gray-600">Documents</span><span className="text-gray-900 font-medium">{documents.length} {documents.length === 1 ? 'file' : 'files'}</span></div>
                <div className="flex justify-between text-sm"><span className="text-gray-600">Total pages</span><span className="text-gray-900 font-medium">{showFigure(quote && `${quote.pagesPerCopy} pages`)}</span></div>
                <div className="flex justify-between text-sm"><span className="text-gray-600">Number of copies</span><span className="text-gray-900 font-medium">x {copiesProblem ? '—' : copies}</span></div>
                {doubleSided && (
                  <div className="flex justify-between text-sm"><span className="text-gray-600">Sheets of paper</span><span className="text-gray-900 font-medium">{showFigure(quote?.sheets)}</span></div>
                )}
                <div className="border-t border-gray-200 pt-4 mt-2">
                  <div className="flex justify-between items-center">
                    <span className="text-gray-900 font-semibold">Total Cost</span>
                    <span className="text-teal-600 font-bold text-2xl" aria-live="polite">{showFigure(quote && formatNaira(quote.totalKobo))}</span>
                  </div>
                </div>
              </div>
              {quoteError.general && (
                <div className="mb-0 lg:mb-4">
                  <FormMessage>{quoteError.general}</FormMessage>
                </div>
              )}
              <button
                onClick={handleProceed}
                disabled={!canProceed}
                className="hidden lg:flex w-full bg-teal-600 hover:bg-teal-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold py-3.5 rounded-lg transition-colors items-center justify-center gap-2"
              >
                {submitting ? 'Creating print job…' : <>Proceed to Print <ArrowRight className="w-4 h-4" /></>}
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* On phones and tablets, keep the total and the Proceed button in reach. */}
      <div className="lg:hidden fixed inset-x-0 bottom-0 z-20 border-t border-gray-200 bg-white/95 backdrop-blur px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-gray-500">
              Total{quote && !quoting ? ` • ${quote.totalPages} ${quote.totalPages === 1 ? 'page' : 'pages'}` : ''}
            </p>
            <p className="text-lg font-bold text-teal-600 leading-tight">
              {showFigure(quote && formatNaira(quote.totalKobo))}
            </p>
          </div>
          <button
            onClick={handleProceed}
            disabled={!canProceed}
            className="flex-shrink-0 bg-teal-600 hover:bg-teal-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm px-5 py-3 rounded-lg transition-colors flex items-center gap-2"
          >
            {submitting ? 'Creating…' : <>Proceed <ArrowRight className="w-4 h-4" /></>}
          </button>
        </div>
      </div>
    </div>
  )
}
