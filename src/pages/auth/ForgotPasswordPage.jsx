import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import AuthLayout from '../../components/auth/AuthLayout'
import TextInput from '../../components/auth/TextInput'
import FormMessage from '../../components/auth/FormMessage'
import Button from '../../components/Button'
import { requestPasswordReset } from '../../lib/api'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      await requestPasswordReset(email)
      setSentTo(email.trim())
    } catch (err) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout>
      <div className="text-center">
        <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">
          Forgot Password?
        </h1>
        <p className="mx-auto mt-2 max-w-[280px] text-[14px] leading-relaxed text-ink-muted">
          Enter your email address and we&apos;ll send you a link to reset your
          password.
        </p>
      </div>

      {sentTo ? (
        <div className="mt-7">
          <FormMessage tone="success">
            If an account exists for <strong>{sentTo}</strong>, we&apos;ve sent a link to reset the password. It
            works for 30 minutes. Check your spam folder if you don&apos;t see it.
          </FormMessage>
        </div>
      ) : (
        <form className="mt-7 space-y-5" onSubmit={handleSubmit} noValidate>
          <FormMessage>{error}</FormMessage>
          <TextInput
            id="forgot-email"
            label="Email Address"
            type="email"
            placeholder="name@university.edu"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />

          <Button type="submit" disabled={submitting || !email}>
            {submitting ? 'Sending…' : 'Send Reset Link'}
          </Button>
        </form>
      )}

      <div className="mt-6 text-center">
        <Link
          to="/login"
          className="inline-flex items-center gap-1.5 text-[14px] font-medium text-brand hover:text-brand-hover"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={2} />
          Back
        </Link>
      </div>
    </AuthLayout>
  )
}
