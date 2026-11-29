import { CheckCircle2, Clock, XCircle } from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useState } from 'react'
import Header from '../components/Header/Header'
import { formatNaira } from '../lib/printJobs'
import { verifyTopup } from '../lib/wallet'

/**
 * Paystack sends students here after paying (or cancelling), with
 * ?reference=… in the address. The server checks with Paystack; the page
 * only shows what the server says.
 */
export default function TopupCompletePage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const reference = params.get('reference') ?? params.get('trxref') ?? ''
  const [result, setResult] = useState(null) // { payment, wallet }
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(true)

  // Asks the server, which asks Paystack. Returns a cancel function for effects.
  const runCheck = useCallback(() => {
    let cancelled = false
    verifyTopup(reference)
      .then((data) => {
        if (cancelled) return
        setResult(data)
        setError('')
      })
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setChecking(false))
    return () => {
      cancelled = true
    }
  }, [reference])

  useEffect(() => {
    if (!reference) {
      navigate('/wallet', { replace: true })
      return undefined
    }
    return runCheck()
  }, [reference, runCheck, navigate])

  const check = () => {
    setChecking(true)
    runCheck()
  }

  const payment = result?.payment
  const returnTo = payment?.returnTo ?? '/wallet'
  const backToJob = returnTo.startsWith('/print-job-details/')

  let icon, title, text
  if (checking && !result) {
    icon = <Clock className="w-10 h-10 text-gray-400" />
    title = 'Checking your payment…'
    text = 'This only takes a moment.'
  } else if (error) {
    icon = <XCircle className="w-10 h-10 text-red-500" />
    title = "We couldn't check this payment"
    text = error
  } else if (payment.status === 'SUCCESS') {
    icon = <CheckCircle2 className="w-10 h-10 text-teal-600" />
    title = `${formatNaira(payment.amountKobo)} added to your wallet`
    text = `Your balance is now ${formatNaira(result.wallet.balanceKobo)}.`
  } else if (payment.status === 'FAILED') {
    icon = <XCircle className="w-10 h-10 text-red-500" />
    title = "The payment didn't go through"
    text = 'Nothing was added to your wallet. If money left your account, Paystack returns it automatically.'
  } else {
    icon = <Clock className="w-10 h-10 text-yellow-600" />
    title = "Paystack hasn't confirmed this payment yet"
    text =
      "If you paid by bank transfer, it can take a few minutes. We'll add the credit as soon as Paystack confirms it, even if you close this page. If you cancelled, nothing was charged."
  }

  const done = payment?.status === 'SUCCESS'

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />
      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-8 sm:py-12">
        <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-gray-100 w-full max-w-md text-center" aria-live="polite">
          <div className="flex justify-center mb-4">{icon}</div>
          <h1 className="text-xl font-bold text-gray-900 mb-2">{title}</h1>
          <p className="text-sm text-gray-500 leading-relaxed mb-6">{text}</p>

          <div className="space-y-3">
            {done && (
              <Link
                to={returnTo}
                replace
                className="block w-full bg-teal-600 hover:bg-teal-700 text-white font-semibold text-sm py-3 rounded-lg transition-colors"
              >
                {backToJob ? 'Back to your print job' : 'Go to wallet'}
              </Link>
            )}
            {!done && !(checking && !result) && payment?.status !== 'FAILED' && (
              <button
                onClick={check}
                disabled={checking}
                className="w-full bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-semibold text-sm py-3 rounded-lg transition-colors"
              >
                {checking ? 'Checking…' : 'Check again'}
              </button>
            )}
            {!done && !(checking && !result) && (
              <Link
                to={returnTo}
                replace
                className="block w-full border border-teal-500 text-teal-600 font-semibold text-sm py-3 rounded-lg hover:bg-teal-50 transition-colors"
              >
                {backToJob ? 'Back to your print job' : 'Back to wallet'}
              </Link>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
