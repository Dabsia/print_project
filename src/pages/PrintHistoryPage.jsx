import { ArrowLeft, ChevronRight, Search } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useEffect, useState } from 'react'
import Header from "../components/Header/Header"
import FormMessage from '../components/auth/FormMessage'
import { COLOR_MODE_LABELS, formatDate, formatNaira, jobStatus, jobTitle, listJobs } from '../lib/printJobs'

const FILTERS = ['All', 'Pending', 'Printing', 'Printed', 'Cancelled']

export default function PrintHistoryPage() {
  const [searchQuery, setSearchQuery] = useState('')
  const [activeFilter, setActiveFilter] = useState('All')
  const [jobs, setJobs] = useState([])
  const [nextCursor, setNextCursor] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    listJobs()
      .then((page) => {
        if (cancelled) return
        setJobs(page.jobs)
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
    setError('')
    try {
      const page = await listJobs({ cursor: nextCursor })
      setJobs((current) => [...current, ...page.jobs])
      setNextCursor(page.nextCursor)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoadingMore(false)
    }
  }

  const query = searchQuery.trim().toLowerCase()
  const filteredJobs = jobs.filter((job) => {
    const matchesSearch = !query || job.items.some((item) => item.documentName.toLowerCase().includes(query))
    const matchesFilter = activeFilter === 'All' || jobStatus(job.status).filter === activeFilter
    return matchesSearch && matchesFilter
  })

  // Icon to mimic the file icon in the screenshot (a document with a folded corner)
  const FileIcon = () => (
    <div className="w-8 h-8 bg-teal-50 rounded-lg flex items-center justify-center flex-shrink-0">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-teal-600">
        <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
        <polyline points="14 2 14 8 20 8" />
      </svg>
    </div>
  )

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />

      <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8 max-w-5xl mx-auto w-full">
        {/* Back Button */}
        <Link 
          to="/dashboard" 
          className="inline-flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>

        {/* Page Title */}
        <div className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Print History</h1>
          <p className="text-gray-500 text-sm mt-1">Track all your past and current print jobs</p>
        </div>

        {/* Search and Filter Bar */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 md:gap-4 mb-5 sm:mb-6">
          {/* Search Input */}
          <div className="relative w-full md:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search by filename..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2.5 border border-gray-200 rounded-lg bg-white text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent"
            />
          </div>

          {/* Filter Buttons */}
          <div className="flex gap-2 overflow-x-auto w-full md:w-auto pb-1 md:pb-0 -mx-4 px-4 md:mx-0 md:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {FILTERS.map((filter) => (
              <button
                key={filter}
                onClick={() => setActiveFilter(filter)}
                aria-pressed={activeFilter === filter}
                className={`px-4 py-2 rounded-lg font-medium text-xs whitespace-nowrap flex-shrink-0 transition-colors border ${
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

        {/* Print Jobs List */}
        <div className="space-y-3">
          {loading ? (
            <div className="bg-white rounded-xl p-8 text-center border border-gray-100">
              <p className="text-gray-500">Loading your print jobs…</p>
            </div>
          ) : jobs.length === 0 && !error ? (
            <div className="bg-white rounded-xl p-8 text-center border border-gray-100">
              <p className="text-gray-500 mb-3">You haven't created any print jobs yet.</p>
              <Link to="/upload-doc" className="text-teal-600 font-semibold text-sm hover:text-teal-700">Upload a document</Link>
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="bg-white rounded-xl p-8 text-center border border-gray-100">
              <p className="text-gray-500">No print jobs found matching your criteria.</p>
            </div>
          ) : (
            filteredJobs.map((job) => (
              <Link
                key={job.id}
                to={`/print-job-details/${job.id}`}
                className="bg-white rounded-xl p-3 sm:p-4 shadow-sm border border-gray-100 flex items-center justify-between gap-3 sm:gap-4 hover:border-teal-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 transition-colors"
              >
                <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                  <FileIcon />

                  {/* Job Info */}
                  <div className="min-w-0">
                    <h3 className="font-semibold text-gray-900 text-sm truncate">{jobTitle(job)}</h3>
                    <p className="text-gray-500 text-xs mt-0.5 truncate">
                      {formatDate(job.createdAt)} • {job.totalPages} {job.totalPages === 1 ? 'page' : 'pages'}
                      <span className="hidden sm:inline"> • {COLOR_MODE_LABELS[job.colorMode]}</span>
                    </p>
                  </div>
                </div>

                {/* Status and price; the whole row opens the job */}
                <div className="flex items-center gap-2 sm:gap-4 flex-shrink-0">
                  <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
                    <span className="text-gray-900 font-semibold text-xs sm:order-last">{formatNaira(job.totalKobo)}</span>
                    <span className={`px-2 sm:px-3 py-0.5 sm:py-1 text-[10px] font-bold rounded-full tracking-wide whitespace-nowrap ${jobStatus(job.status).style}`}>
                      {jobStatus(job.status).label}
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-gray-400" aria-hidden="true" />
                </div>
              </Link>
            ))
          )}
        </div>

        {nextCursor && !loading && (
          <div className="flex justify-center mt-6">
            <button
              onClick={loadMore}
              disabled={loadingMore}
              className="border border-teal-500 text-teal-600 font-semibold text-sm px-6 py-2.5 rounded-lg hover:bg-teal-50 disabled:opacity-60 transition-colors bg-white"
            >
              {loadingMore ? 'Loading…' : 'Load older jobs'}
            </button>
          </div>
        )}
      </main>
    </div>
  )
}