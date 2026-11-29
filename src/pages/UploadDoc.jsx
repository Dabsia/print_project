import { ArrowLeft, UploadCloud } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useEffect, useRef, useState } from 'react'
import Header from '../components/Header/Header'
import FormMessage from '../components/auth/FormMessage'
import {
  ACCEPT_ATTRIBUTE,
  MAX_UPLOAD_MB,
  formatFileSize,
  removeFilesSavedByOldVersion,
  setDraftDocumentIds,
  uploadDocument,
  uploadProblem,
} from '../lib/documents'

export default function UploadDocumentPage() {
  const navigate = useNavigate()
  const [isDragging, setIsDragging] = useState(false)
  const [selectedFile, setSelectedFile] = useState(null)
  const [isSaving, setIsSaving] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const fileInputRef = useRef(null)
  const uploadRef = useRef(null)

  useEffect(() => {
    removeFilesSavedByOldVersion()
    // Leaving the page cancels an upload that's still going.
    return () => uploadRef.current?.abort()
  }, [])

  const handleDragOver = (e) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e) => {
    e.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setIsDragging(false)
    if (isSaving) return

    const files = e.dataTransfer.files
    if (files.length > 0) {
      handleFileSelect(files[0])
    }
  }

  const handleFileSelect = async (file) => {
    setError('')
    const problem = uploadProblem(file)
    if (problem) {
      setError(problem)
      return
    }

    setSelectedFile(file)
    setIsSaving(true)
    setProgress(0)
    const controller = new AbortController()
    uploadRef.current = controller

    try {
      const doc = await uploadDocument(file, { onProgress: setProgress, signal: controller.signal })
      // A new upload from this page starts a new print job.
      setDraftDocumentIds([doc.id])
      navigate('/configure-print')
    } catch (err) {
      if (err.code === 'ABORTED') return
      setError(err.message)
      setSelectedFile(null)
      setIsSaving(false)
    } finally {
      uploadRef.current = null
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleBrowseClick = () => {
    if (!isSaving) {
      fileInputRef.current?.click()
    }
  }

  const handleFileInputChange = (e) => {
    const files = e.target.files
    if (files.length > 0) {
      handleFileSelect(files[0])
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 flex flex-col">
      <Header />

      <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-8 sm:py-12">
        {/* Back Button */}
        <Link
          to="/dashboard"
          className="flex items-center gap-1 text-teal-600 font-bold text-xs tracking-wider hover:text-teal-700 transition-colors mb-4 sm:mb-6 py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          BACK
        </Link>

        {/* Page Title & Subtitle */}
        <div className="text-center max-w-lg mb-10">
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-3">Upload Document</h1>
          <p className="text-gray-500 text-sm">
            Upload your file to your private YourSmartPrint space. Print settings and payment come next.
          </p>
        </div>

        {/* Upload Drop Zone */}
        <div className="w-full max-w-2xl">
          <div
            className={`border-2 border-dashed rounded-2xl bg-white p-8 sm:p-12 flex flex-col items-center justify-center text-center cursor-pointer group transition-colors ${
              isDragging ? 'border-teal-500 bg-teal-50' : 'border-gray-300 hover:border-teal-500'
            } ${isSaving ? 'opacity-50 cursor-wait' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={handleBrowseClick}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPT_ATTRIBUTE}
              onChange={handleFileInputChange}
              className="hidden"
              disabled={isSaving}
            />

            {/* Icon Circle */}
            <div
              className={`w-16 h-16 rounded-full flex items-center justify-center mb-6 transition-colors ${
                isDragging ? 'bg-teal-100' : 'bg-teal-50 group-hover:bg-teal-100'
              }`}
            >
              <UploadCloud className="w-8 h-8 text-teal-600" />
            </div>

            {/* Text */}
            {isSaving ? (
              <div className="w-full max-w-sm">
                <p className="text-lg font-bold text-gray-900 mb-1 truncate">{selectedFile?.name}</p>
                <p className="text-sm text-gray-500 mb-4">
                  {progress < 1 ? `Uploading… ${Math.round(progress * 100)}%` : 'Checking your document…'}
                </p>
                <div
                  className="h-2 w-full rounded-full bg-gray-100 overflow-hidden"
                  role="progressbar"
                  aria-label="Upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progress * 100)}
                >
                  <div className="h-full bg-teal-500 transition-[width] duration-200" style={{ width: `${Math.round(progress * 100)}%` }} />
                </div>
              </div>
            ) : selectedFile ? (
              <div>
                <p className="text-lg font-bold text-gray-900 mb-2">
                  {selectedFile.name}
                </p>
                <p className="text-sm text-gray-500">
                  {formatFileSize(selectedFile.size)} • Ready to upload
                </p>
              </div>
            ) : (
              <>
                <p className="text-lg font-bold text-gray-900 mb-2">
                  Drag & drop your file here
                </p>
                <p className="text-sm text-gray-500">
                  or{' '}
                  <span className="text-teal-600 font-semibold hover:underline">
                    browse files
                  </span>{' '}
                  from your device
                </p>
              </>
            )}
          </div>

          {error && (
            <div className="mt-4">
              <FormMessage>{error}</FormMessage>
            </div>
          )}

          {/* Supported Formats Note */}
          <p className="text-center text-xs text-gray-400 mt-6 font-medium">
            Supported Formats: PDF, JPG, PNG • Max {MAX_UPLOAD_MB}MB each
          </p>
        </div>
      </main>
    </div>
  )
}