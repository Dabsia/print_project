import { ArrowLeft, Clock, Copy, Printer, Wallet, XCircle } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useEffect, useState } from 'react'
import Header from '../components/Header/Header'
import FormMessage from '../components/auth/FormMessage'
import { useDialog } from '../components/ui/dialogContext'
import { formatFileSize, openDocument, setDraftDocumentIds } from '../lib/documents'
import {
  COLOR_MODE_LABELS,
  PAPER_SIZE_LABELS,
  cancelJob,
  formatDate,
  formatNaira,
  getJob,
  jobStatus,
} from '../lib/printJobs'
import { getWallet, payForJob, startTopup } from '../lib/wallet'

const FILE_TYPES = { 'application/pdf': 'PDF Document', 'image/jpeg': 'JPG Image', 'image/png': 'PNG Image' }

function Row({ label, children }) {
  return (
    <div className="flex justify-between items-center gap-4">
      <span className="text-gray-500 text-xs flex-shrink-0">{label}</span>
      <span className="text-gray-900 font-semibold text-xs text-right min-w-0">{children}</span>
    </div>
  )
}

export default function PrintJobDetailsPage() {
  const { id } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const dialog = useDialog()

  const [job, setJob] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [message, setMessage] = useState(
    location.state?.justCreated ? { tone: 'success', text: 'Your print job has been created.' } : null,
  )
  const [cancelling, setCancelling] = useState(false)
  const [wallet, setWallet] = useState(null) // { wallet: { balanceKobo }, limits, paymentsEnabled }
  const [paying, setPaying] = useState(false)
  const [copied, setCopied] = useState(false)

  // Show "created" once; a reload shouldn't show it again.
  useEffect(() => {
    if (location.state?.justCreated) navigate(location.pathname, { replace: true, state: null })
  }, [location, navigate])

  useEffect(() => {
    let cancelled = false
    getJob(id)
      .then((data) => !cancelled && setJob(data))
      .catch((err) => !cancelled && setLoadError(err.message))
    getWallet()
      .then((data) => !cancelled && setWallet(data))
      .catch(() => {}) // Only used to show the balance next to the Pay button.
    return () => {
      cancelled = true
    }
  }, [id])

  const handlePay = async () => {
    setPaying(true)
    setMessage(null)
    try {
      const result = await payForJob(job.id)
      setJob(result.job)
      setWallet((current) => current && { ...current, wallet: result.wallet })
      setMessage({ tone: 'success', text: `Paid ${formatNaira(result.job.totalKobo)} from your wallet. Your collection code is below.` })
    } catch (err) {
      if (err.code === 'INSUFFICIENT_FUNDS' && err.details) {
        setWallet((current) => current && { ...current, wallet: { ...current.wallet, balanceKobo: err.details.balanceKobo } })
      }
      setMessage({ tone: 'error', text: err.message })
    } finally {
      setPaying(false)
    }
  }

  // Tops up just enough (or the minimum top-up), then Paystack brings the student back here to pay.
  const handleTopUpAndReturn = async (shortfallKobo) => {
    setPaying(true)
    setMessage(null)
    try {
      await startTopup(Math.max(shortfallKobo, wallet.limits.minTopupKobo), `/print-job-details/${job.id}`)
    } catch (err) {
      setMessage({ tone: 'error', text: err.message })
      setPaying(false)
    }
  }

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(job.collectionCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard blocked; the code is on screen to copy by hand.
    }
  }

  const handleCancel = async () => {
    const paid = Boolean(job.paidAt)
    const confirmed = await dialog.confirm({
      title: 'Cancel this print job?',
      message: paid
        ? `${formatNaira(job.totalKobo)} will go back to your wallet straight away, and the collection code will stop working.`
        : 'Nothing has been charged. You can create the job again later while your documents are still stored.',
      confirmLabel: paid ? 'Cancel & refund' : 'Cancel job',
      cancelLabel: 'Keep job',
      tone: 'danger',
    })
    if (!confirmed) return
    setCancelling(true)
    setMessage(null)
    try {
      setJob(await cancelJob(job.id))
      if (paid) getWallet().then(setWallet).catch(() => {})
      setMessage({
        tone: 'success',
        text: paid ? `The print job has been cancelled and ${formatNaira(job.totalKobo)} returned to your wallet.` : 'The print job has been cancelled.',
      })
    } catch (err) {
      setMessage({ tone: 'error', text: err.message })
    } finally {
      setCancelling(false)
    }
  }

  const handleOpen = async (item) => {
    setMessage(null)
    try {
      await openDocument({ id: item.documentId, name: item.documentName, contentType: item.contentType })
    } catch (err) {
      setMessage({ tone: 'error', text: err.message })
    }
  }

  // Starts a new job with the same documents and settings.
  const handleReprint = () => {
    const available = job.items.filter((item) => item.documentAvailable)
    if (available.length === 0) {
      setMessage({ tone: 'error', text: 'The documents in this job have been deleted or expired. Upload them again to print.' })
      return
    }
    setDraftDocumentIds(available.map((item) => item.documentId))
    navigate('/configure-print', {
      state: {
        reprint: {
          colorMode: job.colorMode,
          paperSize: job.paperSize,
          copies: job.copies,
          doubleSided: job.doubleSided,
          pageRanges: Object.fromEntries(available.filter((i) => i.pageRange).map((i) => [i.documentId, i.pageRange])),
        },
      },
    })
  }

  if (loadError || !job) {
    return (
      <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
        <Header />
        <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8 max-w-5xl mx-auto w-full">
          <Link to="/print-history" className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1">
            <ArrowLeft className="w-4 h-4" /> Back
          </Link>
          {loadError ? <FormMessage>{loadError}</FormMessage> : <p className="text-gray-500">Loading print job…</p>}
        </main>
      </div>
    )
  }

  const status = jobStatus(job.status)
  const awaitingPayment = job.status === 'AWAITING_PAYMENT'
  const waitingToCollect = job.status === 'QUEUED'
  const balanceKobo = wallet?.wallet.balanceKobo
  const shortfallKobo = balanceKobo === undefined ? 0 : Math.max(0, job.totalKobo - balanceKobo)
  const anyAvailable = job.items.some((item) => item.documentAvailable)

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />

      <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8 max-w-5xl mx-auto w-full">
        <Link
          to="/print-history"
          className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>

        <div className="mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Print Job Details</h1>
          <p className="text-gray-500 text-sm mt-1">
            View configuration, payment summary, and collection status for this print job
          </p>
        </div>

        {message && (
          <div className="mb-6">
            <FormMessage tone={message.tone}>{message.text}</FormMessage>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">

          {/* Document Information */}
          <div className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100">
            <h2 className="text-base font-bold text-gray-900 mb-4 sm:mb-6">Document Information</h2>
            <div className="space-y-4 sm:space-y-5">
              <Row label="Job Reference">#{job.reference}</Row>
              <Row label="Created">{formatDate(job.createdAt, true)}</Row>
              <Row label="Job Status">
                <span className={`px-3 py-1 text-[10px] font-bold rounded-full tracking-wide ${status.style}`}>{status.label}</span>
              </Row>
              <div className="border-t border-gray-100 pt-5 space-y-4">
                {job.items.map((item) => (
                  <div key={`${item.documentName}-${item.pageRange}-${item.documentId}`} className="flex justify-between items-start gap-4">
                    <div className="min-w-0">
                      <p className="text-gray-900 font-semibold text-xs truncate">{item.documentName}</p>
                      <p className="text-gray-500 text-[11px] mt-0.5">
                        {FILE_TYPES[item.contentType] ?? 'File'} • {formatFileSize(item.sizeBytes)} • {item.pageRange ? `Pages ${item.pageRange}` : 'All pages'} ({item.pagesSelected} of {item.documentPageCount})
                      </p>
                    </div>
                    {item.documentAvailable ? (
                      <button onClick={() => handleOpen(item)} className="text-teal-600 font-semibold text-xs hover:text-teal-700 flex-shrink-0">
                        View
                      </button>
                    ) : (
                      <span className="text-gray-400 text-[11px] flex-shrink-0">File deleted</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Print Configuration */}
          <div className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100">
            <h2 className="text-base font-bold text-gray-900 mb-4 sm:mb-6">Print Configuration</h2>
            <div className="space-y-4 sm:space-y-5">
              <Row label="Color Mode">{COLOR_MODE_LABELS[job.colorMode]}</Row>
              <Row label="Paper Size">{PAPER_SIZE_LABELS[job.paperSize]}</Row>
              <Row label="Copies">{job.copies} {job.copies === 1 ? 'Copy' : 'Copies'}</Row>
              <Row label="Double-sided">{job.doubleSided ? 'On' : 'Off'}</Row>
              <Row label="Sheets of Paper">{job.sheets}</Row>
            </div>
          </div>

          {/* Cost Summary */}
          <div className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100">
            <h2 className="text-base font-bold text-gray-900 mb-4 sm:mb-6">Cost Summary</h2>
            <div className="space-y-4 sm:space-y-5">
              <Row label="Cost per Page">{formatNaira(job.unitPriceKobo)}</Row>
              <Row label="Pages per Copy">{job.pagesPerCopy}</Row>
              <Row label="Copies">{job.copies}</Row>
              <div className="border-t border-gray-100 pt-4 mt-2">
                <div className="flex justify-between items-center">
                  <span className="text-gray-900 font-bold text-sm">Total Cost</span>
                  <span className="text-teal-600 font-bold text-lg">{formatNaira(job.totalKobo)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* OTP & Collection: first on phones, since paying or collecting is what the student came for */}
          <div className="bg-white rounded-xl p-4 sm:p-6 shadow-sm border border-gray-100 order-first lg:order-none">
            <h2 className="text-base font-bold text-gray-900 mb-4 sm:mb-6">OTP & Collection</h2>
            {awaitingPayment && (
              <div className="space-y-4">
                <div className="flex items-start gap-3 bg-yellow-50 border border-yellow-100 rounded-lg p-4">
                  <Clock className="w-4 h-4 text-yellow-700 mt-0.5 flex-shrink-0" />
                  <div className="text-xs text-yellow-800 leading-relaxed">
                    <p className="font-semibold">Waiting for payment</p>
                    <p className="mt-1">
                      Pay to get your collection code. Unpaid jobs expire on {formatDate(job.expiresAt, true)}.
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-gray-500 flex items-center gap-1.5"><Wallet className="w-3.5 h-3.5" /> Wallet balance</span>
                  <span className="text-gray-900 font-semibold">{balanceKobo === undefined ? '—' : formatNaira(balanceKobo)}</span>
                </div>
                {wallet && shortfallKobo > 0 ? (
                  <button
                    onClick={() => handleTopUpAndReturn(shortfallKobo)}
                    disabled={paying || !wallet.paymentsEnabled}
                    className="w-full bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-semibold text-sm py-3 rounded-lg transition-colors"
                  >
                    {paying
                      ? 'Opening Paystack…'
                      : `Top up ${formatNaira(Math.max(shortfallKobo, wallet.limits.minTopupKobo))} to pay`}
                  </button>
                ) : (
                  <button
                    onClick={handlePay}
                    disabled={paying || !wallet}
                    className="w-full bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-semibold text-sm py-3 rounded-lg transition-colors"
                  >
                    {paying ? 'Paying…' : `Pay ${formatNaira(job.totalKobo)} from wallet`}
                  </button>
                )}
              </div>
            )}

            {(waitingToCollect || job.status === 'PRINTING') && job.collectionCode && (
              <div>
                <p className="text-[10px] font-bold text-gray-400 tracking-widest mb-3 uppercase">PRINT COLLECTION OTP</p>
                <div className="flex flex-col min-[380px]:flex-row min-[380px]:items-center justify-between gap-3 bg-gray-50 border border-gray-100 rounded-lg p-3">
                  <div className="flex gap-1 sm:gap-1.5" aria-label={`Collection code ${job.collectionCode.split('').join(' ')}`}>
                    {job.collectionCode.split('').map((digit, index) => (
                      <span
                        key={index}
                        className="w-8 h-9 sm:h-8 flex items-center justify-center bg-white border border-gray-200 rounded text-base sm:text-sm font-bold text-gray-900 tabular-nums"
                      >
                        {digit}
                      </span>
                    ))}
                  </div>
                  <button
                    onClick={handleCopyCode}
                    className="flex items-center justify-center gap-1.5 text-teal-600 font-semibold text-xs min-[380px]:text-[11px] hover:text-teal-700 transition-colors bg-teal-50 px-3 py-2 min-[380px]:py-1.5 rounded-md flex-shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {copied ? 'Copied!' : 'Copy Code'}
                  </button>
                </div>
                <p className="mt-4 text-xs text-gray-500 leading-relaxed">
                  Enter this code at any YourSmartPrint printer to collect your pages. Keep it private: anyone with the code can collect them.
                </p>
                <div className="mt-4 space-y-3">
                  <Row label="Paid">{formatDate(job.paidAt, true)}</Row>
                </div>
              </div>
            )}

            {!awaitingPayment && !waitingToCollect && job.status !== 'PRINTING' && (
              <div className="flex items-start gap-3 bg-gray-50 border border-gray-100 rounded-lg p-4">
                <XCircle className="w-4 h-4 text-gray-400 mt-0.5 flex-shrink-0" />
                <p className="text-xs text-gray-600 leading-relaxed">
                  {job.status === 'CANCELLED' &&
                    (job.paidAt
                      ? `This job was cancelled on ${formatDate(job.cancelledAt, true)}. ${formatNaira(job.totalKobo)} was returned to your wallet.`
                      : `This job was cancelled on ${formatDate(job.cancelledAt, true)}. Nothing was charged.`)}
                  {job.status === 'EXPIRED' && 'This job expired before it was paid for. Nothing was charged.'}
                  {job.status === 'PRINTED' && 'This job has been printed and collected.'}
                  {job.status === 'FAILED' && 'This job could not be printed.'}
                </p>
              </div>
            )}
          </div>

        </div>

        <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 sm:gap-4 mt-6 sm:mt-8">
          {(awaitingPayment || waitingToCollect) && (
            <button
              onClick={handleCancel}
              disabled={cancelling || paying}
              className="border border-red-300 text-red-500 font-semibold text-sm px-6 py-3 rounded-lg hover:bg-red-50 disabled:opacity-60 transition-colors bg-white"
            >
              {cancelling ? 'Cancelling…' : waitingToCollect ? 'Cancel & Refund' : 'Cancel Job'}
            </button>
          )}
          {!awaitingPayment && !waitingToCollect && anyAvailable && (
            <button onClick={handleReprint} className="bg-teal-600 hover:bg-teal-700 text-white font-semibold text-sm px-6 py-3 rounded-lg transition-colors flex items-center justify-center gap-2">
              <Printer className="w-4 h-4" />
              Reprint Document
            </button>
          )}
        </div>
      </main>
    </div>
  )
}
