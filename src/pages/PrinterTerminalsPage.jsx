import { ArrowLeft, ScanLine } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useEffect, useState } from 'react'
import Header from '../components/Header/Header'
import { listPrinters } from '../lib/printers'

function statusOf(printer) {
  if (!printer.online) return { label: 'OFFLINE', style: 'bg-red-100 text-red-700' }
  if (!printer.ready) return { label: 'NEEDS ATTENTION', style: 'bg-amber-100 text-amber-800' }
  return { label: 'ONLINE', style: 'bg-green-100 text-green-700' }
}

export default function PrinterTerminalsPage() {
  const [printers, setPrinters] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    listPrinters()
      .then((list) => !cancelled && setPrinters(list))
      .catch((err) => !cancelled && setError(err.message))
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />

      <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8 max-w-5xl mx-auto w-full">
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>

        <div className="mb-6 sm:mb-8 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Printer Terminals</h1>
            <p className="text-gray-500 text-sm mt-1">
              Go to any printer, then scan its screen or type your collection code on it.
            </p>
          </div>
          <Link
            to="/scan"
            className="inline-flex items-center justify-center gap-2 bg-teal-600 hover:bg-teal-700 text-white font-semibold px-4 py-3 rounded-lg"
          >
            <ScanLine className="w-5 h-5" /> Scan printer screen
          </Link>
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}
        {!error && printers === null && <p className="text-sm text-gray-500">Loading printers…</p>}
        {printers?.length === 0 && <p className="text-sm text-gray-500">No printers have been set up yet.</p>}

        <div className="space-y-4">
          {printers?.map((printer) => {
            const status = statusOf(printer)
            return (
              <div
                key={printer.code}
                className="bg-white rounded-xl p-5 shadow-sm border border-gray-100 flex items-start sm:items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <h2 className="font-bold text-gray-900 text-base mb-1">{printer.name}</h2>
                  <p className="text-gray-500 text-sm">
                    {printer.code} · {printer.supportsColor ? 'Colour and black & white' : 'Black & white only'}
                    {printer.supportsDuplex ? ' · Double-sided' : ''} · {printer.paperSizes.join(', ')}
                  </p>
                  {printer.problems.length > 0 && (
                    <p className="text-amber-700 text-xs mt-1">{printer.problems.join(', ')}</p>
                  )}
                </div>
                <span className={`px-3 py-1 text-xs font-bold rounded-full flex-shrink-0 ${status.style}`}>
                  {status.label}
                </span>
              </div>
            )
          })}
        </div>
      </main>
    </div>
  )
}
