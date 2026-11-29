import { ArrowRight, FileText, Image as ImageIcon } from 'lucide-react'
import { useAuth } from '../auth/AuthContext'
import Button from '../components/Button'
import Header from '../components/Header/Header'
import { Link, useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { formatDate, formatNaira, jobStatus, jobTitle, listJobs } from '../lib/printJobs'
import { getWallet } from '../lib/wallet'

export default function DashboardPage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const gotoHelp = () => {navigate('/help')}
  const [recentJobs, setRecentJobs] = useState(null)
  const [balanceKobo, setBalanceKobo] = useState(null)

  useEffect(() => {
    let cancelled = false
    listJobs({ limit: 3 })
      .then((page) => !cancelled && setRecentJobs(page.jobs))
      .catch(() => !cancelled && setRecentJobs([]))
    getWallet()
      .then((data) => !cancelled && setBalanceKobo(data.wallet.balanceKobo))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900">
      <Header />

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* Welcome Section */}
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-gray-900">Welcome back, {user.firstName.trim().split(/\s+/)[0]}</h1>
          <p className="text-gray-500 mt-2">Manage your prints, wallet, and documents from a single workspace.</p>
        </div>

        {/* Upload Document Card */}
        <div
          onClick={() => navigate('/upload-doc')}
          className="bg-white rounded-xl p-6 mb-8 flex items-center justify-between shadow-sm border border-gray-100 cursor-pointer hover:border-gray-300 transition-colors"
        >
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-teal-50 rounded-lg flex items-center justify-center">
              <ArrowRight className="w-6 h-6 text-teal-600 rotate-[-45deg]" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-gray-900">Upload Document</h2>
              <p className="text-gray-500 text-sm">Upload and configure your print job</p>
            </div>
          </div>
          <div className="w-8 h-8 rounded-full bg-teal-500 flex items-center justify-center flex-shrink-0">
            <ArrowRight className="w-4 h-4 text-white" />
          </div>
        </div>

        {/* Main Grid Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

          {/* Left Column: Recent Documents */}
          <div className="lg:col-span-2">
            <div className="bg-white rounded-xl p-6 shadow-sm border border-gray-100 h-full">
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-lg font-bold text-gray-900">Recent Print Jobs</h2>
                <Link to="/print-history" className="text-sm font-semibold text-teal-600 hover:text-teal-700">
                  View All
                </Link>
              </div>

              <div className="space-y-3">
                {recentJobs === null && <p className="text-sm text-gray-500 py-4">Loading…</p>}
                {recentJobs?.length === 0 && (
                  <div className="text-center py-8">
                    <p className="text-sm text-gray-500 mb-2">No print jobs yet.</p>
                    <Link to="/upload-doc" className="text-sm font-semibold text-teal-600 hover:text-teal-700">
                      Upload your first document
                    </Link>
                  </div>
                )}
                {recentJobs?.map((job) => (
                  <div
                    key={job.id}
                    onClick={() => navigate(`/print-job-details/${job.id}`)}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 bg-gray-50 rounded-lg border border-gray-100 cursor-pointer hover:border-teal-300 hover:bg-gray-100 transition-colors"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="w-10 h-10 bg-white rounded border border-gray-200 flex items-center justify-center flex-shrink-0">
                        {job.items[0].contentType.startsWith('image/') ? (
                          <ImageIcon className="w-5 h-5 text-gray-400" />
                        ) : (
                          <FileText className="w-5 h-5 text-gray-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-900 text-sm truncate">{jobTitle(job)}</p>
                        <p className="text-gray-500 text-xs mt-0.5">
                          {formatDate(job.createdAt)} • {job.totalPages} {job.totalPages === 1 ? 'page' : 'pages'}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`self-start sm:self-auto px-3 py-1 text-xs font-bold rounded-full whitespace-nowrap flex-shrink-0 ${jobStatus(job.status).style}`}
                    >
                      {jobStatus(job.status).label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column: Wallet Overview */}
          <div className="lg:col-span-1">
            <div className="bg-white rounded-xl p-6 shadow-sm border border-gray-100 h-full">
              <h2 className="text-lg font-bold text-gray-900 mb-6">Wallet Overview</h2>

              <div className="bg-gray-900 rounded-lg p-6 mb-6 text-white">
                <p className="text-xs font-medium text-gray-400 tracking-wider mb-2">
                  AVAILABLE PRINTING CREDIT
                </p>
                <p className="text-3xl font-bold">{balanceKobo === null ? '—' : formatNaira(balanceKobo)}</p>
              </div>

              <div className="space-y-3">
                <Button
                  onClick={() => navigate('/wallet')}
                  className="w-full bg-teal-600 hover:bg-teal-700 text-white font-semibold py-3 rounded-lg transition-colors border-none"
                >
                  Top Up Wallet
                </Button>
              </div>
            </div>
          </div>

        </div>
      </main>

      {/* Get Help Button */}
      <div className="fixed bottom-8 right-8">
        <Button onClick = {gotoHelp}
          className="bg-teal-600 hover:bg-teal-700 text-white font-semibold px-6 py-3 rounded-full shadow-lg transition-colors flex items-center gap-2 border-none"
        >
          Get Help
        </Button>
      </div>
    </div>
  )
}