import { ArrowLeft, CameraOff } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { Html5Qrcode } from 'html5-qrcode'
import Header from '../components/Header/Header'
import { tokenFromQr } from '../lib/printers'

const READER_ID = 'printer-qr-reader'

/**
 * Scans the QR code on a printer's screen from inside the app. The phone's
 * own camera app works too: the QR code is a normal link to /connect.
 */
export default function ScanPage() {
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [hint, setHint] = useState('')

  useEffect(() => {
    const scanner = new Html5Qrcode(READER_ID, { verbose: false })
    let done = false
    const stop = () => (scanner.isScanning ? scanner.stop().catch(() => {}) : Promise.resolve())

    const starting = scanner
      .start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: (w, h) => ({ width: Math.min(w, h) * 0.7, height: Math.min(w, h) * 0.7 }) },
        (text) => {
          if (done) return
          const token = tokenFromQr(text)
          if (!token) {
            setHint("That isn't a YourSmartPrint printer code. Point the camera at the printer screen.")
            return
          }
          done = true
          stop().then(() => navigate(`/connect#t=${encodeURIComponent(token)}`, { replace: true }))
        },
        () => {},
      )
      .catch(() =>
        setError("We couldn't open your camera. Allow camera access, or type your collection code on the printer screen."),
      )

    return () => {
      done = true
      starting.then(stop)
    }
  }, [navigate])

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />
      <main className="flex-1 px-4 sm:px-6 py-6 max-w-md mx-auto w-full">
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 mb-4 py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Scan printer screen</h1>
        <p className="text-sm text-gray-500 mb-5">Point your camera at the QR code on the printer&apos;s screen.</p>

        {error ? (
          <div className="bg-white rounded-xl p-6 border border-gray-100 shadow-sm flex flex-col items-center text-center gap-3">
            <CameraOff className="w-10 h-10 text-gray-400" />
            <p className="text-sm text-gray-700">{error}</p>
          </div>
        ) : (
          <div id={READER_ID} className="w-full overflow-hidden rounded-xl bg-black aspect-square" />
        )}
        {hint && !error && <p className="text-sm text-amber-700 mt-3 text-center" role="status">{hint}</p>}
      </main>
    </div>
  )
}
