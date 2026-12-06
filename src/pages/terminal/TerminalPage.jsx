import { useCallback, useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import {
  AlertTriangle,
  CheckCircle2,
  Delete,
  FileText,
  Loader2,
  LogOut,
  Printer as PrinterIcon,
  Smartphone,
  WifiOff,
  XCircle,
} from 'lucide-react'
import { loadPrinterKey, terminalApi } from '../../lib/terminal'

/**
 * The printer's touchscreen. Runs full-screen in the browser on the small
 * computer beside the printer, signed in with the printer's key (never as a
 * student). It asks the server what to show every couple of seconds.
 */

const POLL_MS = 2000
const CODE_LENGTH = 7
const DONE_SCREEN_MS = 10_000
const FINISHED = new Set(['PRINTED', 'FAILED', 'CANCELLED'])

export default function TerminalPage() {
  const [key] = useState(loadPrinterKey)
  if (!key) return <NotSetUp />
  return <Terminal api={terminalApi(key)} />
}

function NotSetUp() {
  return (
    <Screen>
      <div className="flex-1 flex flex-col items-center justify-center text-center gap-4 p-10">
        <PrinterIcon className="w-16 h-16 text-gray-300" />
        <h1 className="text-3xl font-bold text-gray-900">This screen isn't set up yet</h1>
        <p className="text-lg text-gray-500 max-w-xl">
          Open this page with the printer's key at the end of the address: <code className="text-gray-700">/terminal#key=ysp_prn_…</code>.
          The setup steps are in agent/README.md.
        </p>
      </div>
    </Screen>
  )
}

function Terminal({ api }) {
  const [screen, setScreen] = useState(null)
  const [offline, setOffline] = useState(false)
  const [fatal, setFatal] = useState(null)
  const apiRef = useRef(api)

  const refresh = useCallback(async () => {
    try {
      const next = await apiRef.current.screen()
      setScreen(next)
      setOffline(false)
    } catch (err) {
      if (err.status === 401) setFatal('This printer has been switched off by YourSmartPrint. Please contact staff.')
      else setOffline(true)
    }
  }, [])

  useEffect(() => {
    const first = setTimeout(refresh, 0)
    const timer = setInterval(refresh, POLL_MS)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [refresh])

  if (fatal) {
    return (
      <Screen>
        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-10 text-center">
          <XCircle className="w-16 h-16 text-red-500" />
          <p className="text-2xl font-semibold text-gray-900">{fatal}</p>
        </div>
      </Screen>
    )
  }
  if (!screen) {
    return (
      <Screen>
        <div className="flex-1 flex items-center justify-center gap-3 text-xl text-gray-500">
          {offline ? <WifiOff className="w-7 h-7" /> : <Loader2 className="w-7 h-7 animate-spin" />}
          {offline ? 'No internet connection. Trying again…' : 'Starting…'}
        </div>
      </Screen>
    )
  }

  return (
    <Screen printer={screen.printer} offline={offline}>
      {screen.signedIn ? (
        <SignedIn api={api} screen={screen} onChange={setScreen} refresh={refresh} />
      ) : (
        <Welcome api={api} screen={screen} onChange={setScreen} />
      )}
    </Screen>
  )
}

/** The frame round every state: the printer's name and anything wrong with it. */
function Screen({ printer, offline, children }) {
  const blocking = printer?.allProblems?.filter((p) => p.blocking) ?? []
  const warnings = printer?.allProblems?.filter((p) => !p.blocking) ?? []
  return (
    <div className="h-screen w-screen overflow-hidden bg-gray-50 text-gray-900 flex flex-col select-none font-sans">
      <header className="flex items-center justify-between px-6 py-3 bg-white border-b border-gray-200">
        <div className="flex items-center gap-2 text-teal-700 font-bold text-lg">
          <PrinterIcon className="w-6 h-6" />
          YourSmartPrint
        </div>
        {printer && (
          <div className="text-right leading-tight">
            <div className="font-semibold text-gray-900">{printer.name}</div>
            <div className="text-sm text-gray-500">Printer {printer.code}</div>
          </div>
        )}
      </header>
      {offline && (
        <Banner tone="amber" icon={WifiOff}>
          No internet connection. Trying again…
        </Banner>
      )}
      {printer && !printer.online && !offline && (
        <Banner tone="red" icon={AlertTriangle}>
          The printer isn't connected. Please tell a staff member.
        </Banner>
      )}
      {blocking.length > 0 && (
        <Banner tone="red" icon={AlertTriangle}>
          {blocking.map((p) => p.message).join(' · ')}. Please tell a staff member.
        </Banner>
      )}
      {blocking.length === 0 && warnings.length > 0 && (
        <Banner tone="amber" icon={AlertTriangle}>
          {warnings.map((p) => p.message).join(' · ')}
        </Banner>
      )}
      <main className="flex-1 min-h-0 flex">{children}</main>
    </div>
  )
}

function Banner({ tone, icon: Icon, children }) {
  const styles = tone === 'red' ? 'bg-red-50 text-red-800 border-red-200' : 'bg-amber-50 text-amber-800 border-amber-200'
  return (
    <div className={`flex items-center justify-center gap-2 px-6 py-2 border-b text-base font-medium ${styles}`} role="status">
      <Icon className="w-5 h-5 shrink-0" />
      {children}
    </div>
  )
}

// --- Nobody signed in: QR code and keypad ---

function Welcome({ api, screen, onChange }) {
  return (
    <div className="flex-1 grid grid-cols-2 divide-x divide-gray-200">
      <QrPanel qr={screen.qr} />
      <Keypad api={api} lockedUntil={screen.keypadLockedUntil} onChange={onChange} />
    </div>
  )
}

/**
 * Shows the QR code, swapping in a fresh one every 30 seconds. The server
 * sends a new one on every poll; keeping each on screen for a while makes it
 * steady enough to scan.
 */
function QrPanel({ qr }) {
  const [shown, setShown] = useState(null)

  useEffect(() => {
    if (!qr) return
    const age = shown ? Date.now() - shown.at : Infinity
    if (age < qr.refreshInSeconds * 1000) return
    let cancelled = false
    QRCode.toDataURL(qr.url, { margin: 1, width: 520, errorCorrectionLevel: 'M' })
      .then((image) => !cancelled && setShown({ image, at: Date.now(), ttl: qr.refreshInSeconds }))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [qr, shown])

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const left = shown ? Math.max(0, 1 - (now - shown.at) / (shown.ttl * 1000)) : 0

  return (
    <section className="flex flex-col items-center justify-center gap-3 p-6 [@media(max-height:560px)]:gap-2 [@media(max-height:560px)]:p-3">
      <h2 className="text-2xl font-bold text-center [@media(max-height:560px)]:text-xl">Scan with your phone</h2>
      <p className="text-gray-500 text-center [@media(max-height:560px)]:text-sm">Open the YourSmartPrint app and tap Scan Printer Screen, or use your camera.</p>
      <div className="bg-white p-3 rounded-2xl border border-gray-200">
        {shown ? (
          <img src={shown.image} alt="QR code to connect your phone to this printer" className="w-[min(32vh,32vw)] h-[min(32vh,32vw)] min-w-40 min-h-40" />
        ) : (
          <div className="w-[min(32vh,32vw)] h-[min(32vh,32vw)] min-w-40 min-h-40 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
          </div>
        )}
      </div>
      <div className="w-[min(32vh,32vw)] min-w-40 h-1.5 bg-gray-200 rounded-full overflow-hidden" aria-hidden="true">
        <div className="h-full bg-teal-600 transition-[width] duration-500 ease-linear" style={{ width: `${left * 100}%` }} />
      </div>
      <p className="text-sm text-gray-400">A new code appears every 30 seconds</p>
    </section>
  )
}

function Keypad({ api, lockedUntil, onChange }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const lockedFor = lockedUntil ? Math.max(0, Math.ceil((new Date(lockedUntil).getTime() - now) / 1000)) : 0

  const press = (digit) => {
    setError(null)
    setCode((c) => (c.length < CODE_LENGTH ? c + digit : c))
  }

  const submit = async () => {
    if (code.length !== CODE_LENGTH) {
      setError(`Enter all ${CODE_LENGTH} digits of your code.`)
      return
    }
    setBusy(true)
    try {
      onChange(await api.signIn(code))
      setCode('')
    } catch (err) {
      setCode('')
      if (err.code === 'CODE_NOT_FOUND') {
        const left = err.details?.attemptsLeft
        setError(`${err.message}${left ? ` ${left} ${left === 1 ? 'try' : 'tries'} left.` : ''}`)
      } else {
        setError(err.message)
      }
    } finally {
      setBusy(false)
    }
  }

  if (lockedFor > 0) {
    const minutes = Math.floor(lockedFor / 60)
    const seconds = String(lockedFor % 60).padStart(2, '0')
    return (
      <section className="flex flex-col items-center justify-center gap-3 p-6 text-center">
        <AlertTriangle className="w-12 h-12 text-amber-500" />
        <h2 className="text-2xl font-bold">Keypad locked</h2>
        <p className="text-gray-500">Too many wrong codes. Try again in {minutes}:{seconds}, or scan the QR code.</p>
      </section>
    )
  }

  return (
    <section className="flex flex-col items-center justify-center gap-3 p-6 [@media(max-height:560px)]:gap-1.5 [@media(max-height:560px)]:p-3">
      <h2 className="text-2xl font-bold [@media(max-height:560px)]:text-xl">Or type your code</h2>
      <p className="text-gray-500 text-center [@media(max-height:560px)]:text-sm">The 7-digit code is on your paid job in the app.</p>
      <div className="flex gap-1.5" aria-label={`Code entered: ${code.split('').join(' ') || 'none'}`}>
        {Array.from({ length: CODE_LENGTH }, (_, i) => (
          <div
            key={i}
            className={`w-11 h-14 [@media(max-height:560px)]:w-9 [@media(max-height:560px)]:h-10 [@media(max-height:560px)]:text-xl rounded-lg border-2 flex items-center justify-center text-2xl font-bold tabular-nums bg-white ${
              i === code.length ? 'border-teal-500' : 'border-gray-200'
            } ${i === 3 ? 'ml-3' : ''}`}
          >
            {code[i] ?? ''}
          </div>
        ))}
      </div>
      <p className={`min-h-6 text-center text-red-600 font-medium max-w-md [@media(max-height:560px)]:text-sm [@media(max-height:560px)]:min-h-5 ${error ? '' : 'invisible'}`} role="alert">
        {error ?? '.'}
      </p>
      <div className="grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <Key key={d} onClick={() => press(d)} disabled={busy}>
            {d}
          </Key>
        ))}
        <Key onClick={() => setCode((c) => c.slice(0, -1))} disabled={busy} label="Delete last digit">
          <Delete className="w-7 h-7" />
        </Key>
        <Key onClick={() => press('0')} disabled={busy}>
          0
        </Key>
        <Key onClick={submit} disabled={busy} primary>
          {busy ? <Loader2 className="w-7 h-7 animate-spin" /> : 'OK'}
        </Key>
      </div>
    </section>
  )
}

function Key({ children, onClick, disabled, primary, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`w-24 h-16 [@media(max-height:560px)]:w-20 [@media(max-height:560px)]:h-11 [@media(max-height:560px)]:text-xl rounded-xl text-2xl font-bold flex items-center justify-center transition-colors active:scale-95 ${
        primary ? 'bg-teal-600 text-white active:bg-teal-700' : 'bg-white border border-gray-200 text-gray-900 active:bg-gray-100'
      }`}
    >
      {children}
    </button>
  )
}

// --- A student is signed in ---

function SignedIn({ api, screen, onChange, refresh }) {
  const { signedIn, printer } = screen
  const sending = signedIn.sent.filter((job) => !FINISHED.has(job.status))
  const finished = signedIn.sent.filter((job) => FINISHED.has(job.status))
  const [showJobs, setShowJobs] = useState(false)
  // Once new pages start printing, the next finish shows the "collect" screen again.
  if (showJobs && sending.length > 0) setShowJobs(false)

  // Each tap keeps them signed in a little longer (at most every 10 seconds).
  const lastTouch = useRef(0)
  const touched = () => {
    if (Date.now() - lastTouch.current < 10_000) return
    lastTouch.current = Date.now()
    api.touch().catch(() => {})
  }

  const signOut = async () => {
    await api.signOut().catch(() => {})
    refresh()
  }

  let view
  if (sending.length > 0) view = <Printing jobs={signedIn.sent} printer={printer} />
  else if (finished.length > 0 && !showJobs) {
    view = <Finished jobs={finished} moreWaiting={signedIn.jobs.length} onMore={() => setShowJobs(true)} onDone={signOut} />
  } else {
    view = <ChooseJobs api={api} screen={screen} onChange={onChange} onSignOut={signOut} />
  }

  return (
    <div className="flex-1 flex flex-col min-h-0" onPointerDown={touched}>
      {view}
    </div>
  )
}

function ChooseJobs({ api, screen, onChange, onSignOut }) {
  const { signedIn, printer } = screen
  const printable = signedIn.jobs.filter((job) => !job.cannotPrintReason)
  const [chosen, setChosen] = useState(() => new Set(printable.map((job) => job.id)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const secondsLeft = useCountdown(signedIn.expiresAt)

  const toggle = (id) =>
    setChosen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const selected = signedIn.jobs.filter((job) => chosen.has(job.id) && !job.cannotPrintReason)
  const pages = selected.reduce((sum, job) => sum + job.totalPages, 0)

  const print = async () => {
    setBusy(true)
    setError(null)
    try {
      onChange(await api.print(selected.map((job) => job.id)))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 px-8 py-5 gap-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Hi {signedIn.firstName}</h1>
          <p className="text-gray-500 text-lg">
            {signedIn.jobs.length === 0 ? 'You have no paid jobs waiting to print.' : 'Choose what to print, then tap Print.'}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-400 tabular-nums">Signing out in {secondsLeft}s</span>
          <button
            type="button"
            onClick={onSignOut}
            className="flex items-center gap-2 px-4 h-12 rounded-xl border border-gray-300 bg-white text-gray-700 font-semibold active:bg-gray-100"
          >
            <LogOut className="w-5 h-5" />
            Sign out
          </button>
        </div>
      </div>

      <ul className="flex-1 min-h-0 overflow-y-auto space-y-2">
        {signedIn.jobs.map((job) => {
          const on = chosen.has(job.id) && !job.cannotPrintReason
          return (
            <li key={job.id}>
              <button
                type="button"
                disabled={Boolean(job.cannotPrintReason)}
                onClick={() => toggle(job.id)}
                aria-pressed={on}
                className={`w-full text-left flex items-center gap-4 p-4 rounded-xl border-2 bg-white transition-colors ${
                  on ? 'border-teal-500' : 'border-gray-200'
                } ${job.cannotPrintReason ? 'opacity-60' : ''}`}
              >
                <div className={`w-7 h-7 rounded-md border-2 flex items-center justify-center shrink-0 ${on ? 'bg-teal-600 border-teal-600' : 'border-gray-300'}`}>
                  {on && <CheckCircle2 className="w-5 h-5 text-white" />}
                </div>
                <FileText className="w-8 h-8 text-teal-600 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-lg truncate">{job.documents.join(', ')}</div>
                  <div className="text-gray-500">
                    {describe(job)}
                    {job.cannotPrintReason && <span className="text-red-600"> · {job.cannotPrintReason}</span>}
                  </div>
                </div>
                <div className="text-right shrink-0 text-gray-500">#{job.reference}</div>
              </button>
            </li>
          )
        })}
      </ul>

      {error && (
        <p className="text-red-600 font-medium text-center" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={print}
        disabled={busy || selected.length === 0 || !printer.ready}
        className="h-16 rounded-2xl bg-teal-600 text-white text-2xl font-bold flex items-center justify-center gap-3 disabled:bg-gray-300 active:bg-teal-700"
      >
        {busy ? <Loader2 className="w-7 h-7 animate-spin" /> : <PrinterIcon className="w-7 h-7" />}
        {!printer.ready
          ? "Printer isn't ready"
          : selected.length === 0
            ? 'Choose a job to print'
            : `Print ${pages} ${pages === 1 ? 'page' : 'pages'}`}
      </button>
    </div>
  )
}

function Printing({ jobs, printer }) {
  const blocking = printer.allProblems?.filter((p) => p.blocking) ?? []
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-6 px-8">
      <div className="flex items-center gap-4">
        <Loader2 className="w-12 h-12 text-teal-600 animate-spin" />
        <h1 className="text-3xl font-bold">{blocking.length ? 'Printing paused' : 'Printing…'}</h1>
      </div>
      {blocking.length > 0 && (
        <p className="text-xl text-red-700 text-center max-w-2xl">
          {blocking.map((p) => p.message).join(' · ')}. Please tell a staff member; your pages will finish once it's fixed.
        </p>
      )}
      <ul className="w-full max-w-2xl space-y-2">
        {jobs.map((job) => (
          <li key={job.id} className="flex items-center gap-4 p-4 rounded-xl bg-white border border-gray-200">
            <StatusIcon status={job.status} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-lg truncate">{job.documents.join(', ')}</div>
              <div className="text-gray-500">{describe(job)}</div>
            </div>
            <div className="text-gray-500 font-medium">{STATUS_WORDS[job.status] ?? job.status}</div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Finished({ jobs, moreWaiting, onMore, onDone }) {
  const printed = jobs.filter((job) => job.status === 'PRINTED')
  const failed = jobs.filter((job) => job.status !== 'PRINTED')
  const pages = printed.reduce((sum, job) => sum + job.sheets, 0)
  const secondsLeft = useAutoSignOut(onDone)

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-5 px-8 text-center">
      {printed.length > 0 ? (
        <>
          <CheckCircle2 className="w-20 h-20 text-teal-600" />
          <h1 className="text-4xl font-bold">
            Collect your {pages} {pages === 1 ? 'sheet' : 'sheets'}
          </h1>
          <p className="text-xl text-gray-500">From the printer's output tray.</p>
        </>
      ) : (
        <XCircle className="w-20 h-20 text-red-500" />
      )}
      {failed.length > 0 && (
        <p className="text-xl text-red-700 max-w-2xl">
          {failed.length === 1 ? 'One job' : `${failed.length} jobs`} couldn't be printed.
          {failed[0].failureReason ? ` ${sentence(failed[0].failureReason)}` : ''} The money is back in your wallet.
        </p>
      )}
      <div className="flex gap-3">
        {moreWaiting > 0 && (
          <button type="button" onClick={onMore} className="h-14 px-6 rounded-xl border border-gray-300 bg-white text-lg font-semibold active:bg-gray-100">
            Print another job
          </button>
        )}
        <button type="button" onClick={onDone} className="h-14 px-8 rounded-xl bg-teal-600 text-white text-lg font-semibold active:bg-teal-700">
          Done
        </button>
      </div>
      <p className="text-gray-400">Signing out in {secondsLeft}s</p>
    </div>
  )
}

const STATUS_WORDS = { QUEUED: 'Waiting', PRINTING: 'Printing', PRINTED: 'Printed', FAILED: 'Failed', CANCELLED: 'Cancelled' }

function StatusIcon({ status }) {
  if (status === 'PRINTED') return <CheckCircle2 className="w-8 h-8 text-teal-600 shrink-0" />
  if (status === 'FAILED' || status === 'CANCELLED') return <XCircle className="w-8 h-8 text-red-500 shrink-0" />
  if (status === 'PRINTING') return <Loader2 className="w-8 h-8 text-teal-600 animate-spin shrink-0" />
  return <Smartphone className="w-8 h-8 text-gray-400 shrink-0" />
}

function describe(job) {
  const parts = [
    `${job.totalPages} ${job.totalPages === 1 ? 'page' : 'pages'}`,
    job.colorMode === 'COLOR' ? 'Colour' : 'Black & white',
    job.paperSize,
  ]
  if (job.doubleSided) parts.push('Double-sided')
  if (job.copies > 1) parts.push(`${job.copies} copies`)
  return parts.join(' · ')
}

function useCountdown(until) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return Math.max(0, Math.ceil((new Date(until).getTime() - now) / 1000))
}

function useAutoSignOut(onDone) {
  const [left, setLeft] = useState(DONE_SCREEN_MS / 1000)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  }, [onDone])
  useEffect(() => {
    const timer = setInterval(() => setLeft((s) => s - 1), 1000)
    const out = setTimeout(() => done.current(), DONE_SCREEN_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(out)
    }
  }, [])
  return Math.max(0, left)
}

/** "Paper jam" → "Paper jam.", leaving a reason that already ends a sentence alone. */
function sentence(text) {
  return /[.!?]$/.test(text) ? text : `${text}.`
}
