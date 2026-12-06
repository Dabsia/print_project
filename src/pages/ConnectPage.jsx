import { CheckCircle2, Loader2, Printer, ScanLine, XCircle } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useEffect, useRef, useState } from 'react'
import Header from '../components/Header/Header'
import { connectToPrinter, disconnectFromPrinter, printerSession } from '../lib/printers'
import { jobStatus } from '../lib/printJobs'

const POLL_MS = 3000

/**
 * The phone lands here after scanning the QR code on a printer's screen
 * (/connect#t=…). It signs the student in at that printer, then only shows
 * how things are going: choosing jobs and pressing Print happen on the
 * printer's own screen.
 */
export default function ConnectPage() {
  const navigate = useNavigate()
  // The token is read once and taken off the address, so it isn't kept in history.
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('t'))
  const [phase, setPhase] = useState(token ? 'connecting' : 'status') // connecting | status | failed
  const [error, setError] = useState('')
  const [session, setSession] = useState(null) // { connected, printer, sent }
  const [leaving, setLeaving] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [])

  // Connect once (React may run effects twice in development).
  useEffect(() => {
    if (!token || started.current) return
    started.current = true
    connectToPrinter(token)
      .then(() => setPhase('status'))
      .catch((err) => {
        setError(err.message)
        setPhase('failed')
      })
  }, [token])

  // While connected, keep the phone's view up to date.
  useEffect(() => {
    if (phase !== 'status') return undefined
    let cancelled = false
    let timer
    const load = () =>
      printerSession()
        .then((data) => !cancelled && setSession(data))
        .catch(() => {})
        .finally(() => {
          if (!cancelled) timer = setTimeout(load, POLL_MS)
        })
    load()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [phase])

  const disconnect = async () => {
    setLeaving(true)
    try {
      await disconnectFromPrinter()
      setSession({ connected: false, printer: null, sent: [] })
    } catch (err) {
      setError(err.message)
    } finally {
      setLeaving(false)
    }
  }

  let body
  if (phase === 'connecting' || (phase === 'status' && !session)) {
    body = (
      <Card icon={<Loader2 className="w-10 h-10 text-teal-600 animate-spin" />} title="Connecting to the printer…" />
    )
  } else if (phase === 'failed') {
    body = (
      <Card icon={<XCircle className="w-10 h-10 text-red-500" />} title="Couldn't connect" text={error}>
        <button
          type="button"
          onClick={() => navigate('/scan')}
          className="w-full bg-teal-600 hover:bg-teal-700 text-white font-semibold py-3 rounded-lg flex items-center justify-center gap-2"
        >
          <ScanLine className="w-5 h-5" /> Scan again
        </button>
        <p className="text-xs text-gray-500 text-center">
          Or type your 6-digit collection code on the printer screen.
        </p>
      </Card>
    )
  } else if (!session.connected) {
    body = (
      <Card
        icon={<Printer className="w-10 h-10 text-gray-400" />}
        title="Not connected to a printer"
        text="Scan the QR code on the printer screen to connect."
      >
        <button
          type="button"
          onClick={() => navigate('/scan')}
          className="w-full bg-teal-600 hover:bg-teal-700 text-white font-semibold py-3 rounded-lg flex items-center justify-center gap-2"
        >
          <ScanLine className="w-5 h-5" /> Scan printer screen
        </button>
        <Link to="/print-history" className="block text-center text-sm font-semibold text-teal-600">
          See your print jobs
        </Link>
      </Card>
    )
  } else {
    const { printer, sent } = session
    body = (
      <Card
        icon={<CheckCircle2 className="w-10 h-10 text-green-600" />}
        title="Connected"
        text={`Continue on the screen of ${printer.name}. Choose your job there and tap Print.`}
      >
        {!printer.ready && printer.problems.length > 0 && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            The printer has a problem: {printer.problems.join(', ')}. Please tell a staff member.
          </p>
        )}
        {sent.length > 0 && (
          <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg">
            {sent.map((job) => {
              const status = jobStatus(job.status)
              return (
                <li key={job.id} className="p-3 flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900 truncate">{job.documents.join(', ')}</p>
                    <p className="text-xs text-gray-500">
                      {job.totalPages} page{job.totalPages === 1 ? '' : 's'}
                      {job.failureReason ? ` · ${job.failureReason.replace(/\.$/, '')}. Refunded to your wallet.` : ''}
                    </p>
                  </div>
                  <span className={`px-2 py-0.5 text-xs font-bold rounded-full flex-shrink-0 ${status.style}`}>
                    {status.label}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        <button
          type="button"
          onClick={disconnect}
          disabled={leaving}
          className="w-full border border-gray-300 hover:bg-gray-50 text-gray-800 font-semibold py-3 rounded-lg disabled:opacity-60"
        >
          {leaving ? 'Disconnecting…' : 'Disconnect'}
        </button>
        {error && <p className="text-xs text-red-600 text-center">{error}</p>}
      </Card>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />
      <main className="flex-1 px-4 sm:px-6 py-8 max-w-md mx-auto w-full">{body}</main>
    </div>
  )
}

function Card({ icon, title, text, children }) {
  return (
    <div className="bg-white rounded-xl p-6 shadow-sm border border-gray-100 space-y-4">
      <div className="flex flex-col items-center text-center gap-3" role="status" aria-live="polite">
        {icon}
        <h1 className="text-xl font-bold text-gray-900">{title}</h1>
        {text && <p className="text-sm text-gray-600">{text}</p>}
      </div>
      {children}
    </div>
  )
}
