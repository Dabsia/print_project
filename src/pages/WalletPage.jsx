import { ArrowLeft, ArrowUpRight, ArrowDownLeft, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useEffect, useState } from 'react'
import Header from '../components/Header/Header'
import FormMessage, { FieldError } from '../components/auth/FormMessage'
import { useAuth } from '../auth/AuthContext'
import { formatDate, formatNaira } from '../lib/printJobs'
import { getWallet, listTransactions, nairaInputToKobo, startTopup } from '../lib/wallet'

const FILTERS = ['All', 'Credit', 'Debit', 'Refund']
const QUICK_AMOUNTS = [500, 1000, 2000, 5000]

// How each kind of ledger entry is shown.
const ENTRY = {
  TOPUP: { kind: 'CREDIT', status: 'SUCCESS' },
  JOB_PAYMENT: { kind: 'DEBIT', status: 'SUCCESS' },
  REFUND: { kind: 'REFUND', status: 'REFUNDED' },
}

export default function WalletPage() {
  const { user } = useAuth()
  const [activeFilter, setActiveFilter] = useState('All')
  const [topUpAmount, setTopUpAmount] = useState('2000')
  const [wallet, setWallet] = useState(null) // { wallet, limits, paymentsEnabled }
  const [transactions, setTransactions] = useState([])
  const [nextCursor, setNextCursor] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [topUpError, setTopUpError] = useState('')
  const [startingTopUp, setStartingTopUp] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([getWallet(), listTransactions()])
      .then(([walletData, page]) => {
        if (cancelled) return
        setWallet(walletData)
        setTransactions(page.transactions)
        setNextCursor(page.nextCursor)
      })
      .catch((err) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [])

  const loadMore = async () => {
    setLoadingMore(true)
    try {
      const page = await listTransactions({ cursor: nextCursor })
      setTransactions((current) => [...current, ...page.transactions])
      setNextCursor(page.nextCursor)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoadingMore(false)
    }
  }

  const filteredTransactions = transactions.filter((transaction) => {
    if (activeFilter === 'All') return true
    return ENTRY[transaction.type]?.kind === activeFilter.toUpperCase()
  })

  const limits = wallet?.limits
  const amountKobo = nairaInputToKobo(topUpAmount)
  const amountProblem = !limits
    ? ''
    : Number.isNaN(amountKobo)
      ? 'Enter an amount in naira, like 2000.'
      : amountKobo < limits.minTopupKobo || amountKobo > limits.maxTopupKobo
        ? `Top up between ${formatNaira(limits.minTopupKobo)} and ${formatNaira(limits.maxTopupKobo)}.`
        : ''

  const getTransactionIcon = (type) => {
    switch (type) {
      case 'CREDIT':
        return <ArrowUpRight className="w-5 h-5 text-teal-600" />
      case 'DEBIT':
        return <ArrowDownLeft className="w-5 h-5 text-red-500" />
      case 'REFUND':
        return <RefreshCw className="w-5 h-5 text-teal-600" />
      default:
        return null
    }
  }

  const getStatusColor = (status) => {
    switch (status) {
      case 'SUCCESS':
        return 'bg-teal-50 text-teal-600'
      case 'REFUNDED':
        return 'bg-teal-50 text-teal-600'
      case 'FAILED':
        return 'bg-red-50 text-red-600'
      default:
        return 'bg-gray-100 text-gray-700'
    }
  }

  // Sends the student to Paystack. They come back to /wallet/topup-complete.
  const handleTopUp = async (e) => {
    e.preventDefault()
    if (amountProblem) {
      setTopUpError(amountProblem)
      return
    }
    setTopUpError('')
    setStartingTopUp(true)
    try {
      await startTopup(amountKobo, '/wallet')
    } catch (err) {
      setTopUpError(err.message)
      setStartingTopUp(false)
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />

      <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8 max-w-6xl mx-auto w-full">
        {/* Back Button */}
        <Link 
          to="/dashboard" 
          className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>

        {/* Main Grid Layout - 1/3 for wallet, 2/3 for transactions */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          
          {/* Left Column: Wallet Info & Top Up */}
          <div className="lg:col-span-1 space-y-4">
            
            {/* Available Printing Credit Card - Dark Navy Background */}
            <div className="bg-slate-900 rounded-2xl p-4 sm:p-6 text-white shadow-sm">
              <p className="text-[10px] font-bold text-gray-400 tracking-widest uppercase mb-4">
                AVAILABLE PRINTING CREDIT
              </p>
              <p className="text-3xl sm:text-4xl font-bold mb-6 sm:mb-8 tracking-tight">
                {wallet ? formatNaira(wallet.wallet.balanceKobo).replace('N', '₦') : '—'}
              </p>
              
              <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                <span className="text-xs text-gray-400 flex-shrink-0">Account Owner</span>
                <span className="text-sm font-semibold text-white truncate">{`${user.firstName} ${user.lastName}`.trim()}</span>
              </div>
            </div>

            {/* Fast Top Up Card */}
            <form onSubmit={handleTopUp} noValidate className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
              <h2 className="text-sm font-bold text-gray-900 mb-4">Fast Top Up via Paystack</h2>
              <div className="flex items-center gap-3">
                <label className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-4 py-2.5 flex items-center focus-within:ring-2 focus-within:ring-teal-500">
                  <span className="text-gray-500 font-medium mr-1 text-sm">₦</span>
                  <span className="sr-only">Amount in naira</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={topUpAmount}
                    onChange={(e) => {
                      setTopUpAmount(e.target.value)
                      setTopUpError('')
                    }}
                    className="w-full bg-transparent text-gray-900 font-semibold text-sm focus:outline-none"
                    placeholder="0"
                    aria-invalid={Boolean(topUpError)}
                  />
                </label>
                <button
                  type="submit"
                  disabled={startingTopUp || !wallet?.paymentsEnabled}
                  className="bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-semibold text-sm px-5 py-2.5 rounded-lg transition-colors"
                >
                  {startingTopUp ? 'Opening…' : 'Top Up'}
                </button>
              </div>
              <FieldError>{topUpError}</FieldError>
              <div className="mt-3 grid grid-cols-4 gap-2" role="group" aria-label="Quick amounts">
                {QUICK_AMOUNTS.map((naira) => (
                  <button
                    key={naira}
                    type="button"
                    onClick={() => {
                      setTopUpAmount(String(naira))
                      setTopUpError('')
                    }}
                    aria-pressed={nairaInputToKobo(topUpAmount) === naira * 100}
                    className={`rounded-lg border py-2 text-xs font-semibold transition-colors ${
                      nairaInputToKobo(topUpAmount) === naira * 100
                        ? 'border-teal-500 bg-teal-50 text-teal-700'
                        : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    ₦{naira.toLocaleString()}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-[11px] text-gray-400 leading-relaxed">
                {wallet && !wallet.paymentsEnabled
                  ? "Topping up isn't available right now."
                  : "You'll pay securely on Paystack by card, bank transfer or USSD. Wallet credit can only be spent on printing."}
              </p>
            </form>

          </div>

          {/* Right Column: Transaction History */}
          <div className="lg:col-span-2">
            <div className="bg-white rounded-2xl p-4 sm:p-6 shadow-sm border border-gray-100 h-full">
              
              {/* Header with Filters */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 mb-4 sm:mb-6">
                <h2 className="text-base font-bold text-gray-900">Transaction History</h2>
                
                {/* Filter Buttons */}
                <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {FILTERS.map((filter) => (
                    <button
                      key={filter}
                      onClick={() => setActiveFilter(filter)}
                      className={`px-3 py-1.5 rounded-lg font-medium text-xs whitespace-nowrap transition-colors border ${
                        activeFilter === filter
                          ? 'bg-teal-50 text-teal-700 border-teal-500'
                          : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                      }`}
                    >
                      {filter}
                    </button>
                  ))}
                </div>
              </div>

              {error && (
                <div className="mb-4">
                  <FormMessage>{error}</FormMessage>
                </div>
              )}

              {/* Transactions List */}
              <div className="space-y-3">
                {loading ? (
                  <div className="bg-gray-50 rounded-xl p-8 text-center border border-gray-100">
                    <p className="text-gray-500 text-sm">Loading transactions…</p>
                  </div>
                ) : filteredTransactions.length === 0 ? (
                  <div className="bg-gray-50 rounded-xl p-8 text-center border border-gray-100">
                    <p className="text-gray-500 text-sm">
                      {transactions.length === 0 ? 'No transactions yet. Top up to start printing.' : 'No transactions found.'}
                    </p>
                  </div>
                ) : (
                  filteredTransactions.map((transaction) => (
                    <div
                      key={transaction.id}
                      className="flex items-center justify-between gap-3 sm:gap-4 p-3 sm:p-4 bg-gray-50/50 rounded-xl border border-gray-100"
                    >
                      <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                        {/* Icon Wrapper */}
                        <div className="w-10 h-10 bg-white rounded-lg flex items-center justify-center border border-gray-100 shadow-sm flex-shrink-0">
                          {getTransactionIcon(ENTRY[transaction.type]?.kind)}
                        </div>
                        <div className="min-w-0">
                          {transaction.jobId ? (
                            <Link to={`/print-job-details/${transaction.jobId}`} className="font-semibold text-gray-900 text-sm hover:text-teal-700 block line-clamp-2 sm:line-clamp-none sm:truncate">
                              {transaction.description}
                            </Link>
                          ) : (
                            <p className="font-semibold text-gray-900 text-sm line-clamp-2 sm:line-clamp-none sm:truncate">{transaction.description}</p>
                          )}
                          <p className="text-gray-400 text-xs mt-0.5 whitespace-nowrap">{formatDate(transaction.createdAt, true)}</p>
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4 flex-shrink-0">
                        <span className={`font-bold text-sm whitespace-nowrap ${
                          transaction.amountKobo > 0 ? 'text-teal-600' : 'text-red-500'
                        }`}>
                          {transaction.amountKobo > 0 ? '+' : '-'}{formatNaira(Math.abs(transaction.amountKobo)).replace('N', '₦')}
                        </span>
                        <span className={`px-2 sm:px-2.5 py-0.5 sm:py-1 text-[10px] font-bold rounded-full tracking-wide ${getStatusColor(ENTRY[transaction.type]?.status)}`}>
                          {ENTRY[transaction.type]?.status}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {nextCursor && !loading && (
                <div className="flex justify-center mt-6">
                  <button
                    onClick={loadMore}
                    disabled={loadingMore}
                    className="border border-teal-500 text-teal-600 font-semibold text-xs px-5 py-2 rounded-lg hover:bg-teal-50 disabled:opacity-60 transition-colors bg-white"
                  >
                    {loadingMore ? 'Loading…' : 'Load older transactions'}
                  </button>
                </div>
              )}
            </div>
          </div>

        </div>
      </main>
    </div>
  )
}