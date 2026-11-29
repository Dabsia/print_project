import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AuthLayout from '../../components/auth/AuthLayout'
import TextInput from '../../components/auth/TextInput'
import PasswordInput from '../../components/auth/PasswordInput'
import FormMessage, { FieldError } from '../../components/auth/FormMessage'
import Button from '../../components/Button'
import { useAuth } from '../../auth/AuthContext'
import { fieldErrors } from '../../lib/api'
import { passwordProblem } from '../../lib/passwordRules'

export default function SignUpPage() {
  const navigate = useNavigate()
  const { signup } = useAuth()
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '' })
  const [acceptTerms, setAcceptTerms] = useState(false)
  const [errors, setErrors] = useState({})
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const update = (field) => (e) => {
    setForm((current) => ({ ...current, [field]: e.target.value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    const problem = passwordProblem(form.password)
    if (problem) {
      setErrors({ password: problem })
      return
    }
    setSubmitting(true)
    try {
      await signup({ ...form, acceptTerms })
      navigate('/dashboard', { replace: true })
    } catch (err) {
      const byField = fieldErrors(err)
      setErrors(byField)
      if (Object.keys(byField).length === 0) setError(err.message)
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout wide>
      <div className="text-center">
        <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">
          Create Your Account
        </h1>
        <p className="mt-2 text-[14px] leading-snug text-ink-muted">
          Join thousands of students printing smarter
        </p>
      </div>

      <form className="mt-7 space-y-4" onSubmit={handleSubmit} noValidate>
        {error && (
          <FormMessage>
            {error}
            {error && error.includes('already exists') && (
              <>
                {' '}
                <Link to="/login" className="font-semibold underline">Log in</Link>
              </>
            )}
          </FormMessage>
        )}

        <div>
          <TextInput
            id="signup-name"
            label="Full Name"
            type="text"
            placeholder="Chinedu Okafor"
            autoComplete="name"
            required
            value={form.fullName}
            onChange={update('fullName')}
            aria-invalid={Boolean(errors.fullName)}
          />
          <FieldError>{errors.fullName && `Name ${errors.fullName}`}</FieldError>
        </div>
        <div>
          <TextInput
            id="signup-email"
            label="Email Address"
            type="email"
            placeholder="c.okafor@university.edu"
            autoComplete="email"
            required
            value={form.email}
            onChange={update('email')}
            aria-invalid={Boolean(errors.email)}
          />
          <FieldError>{errors.email && `Email ${errors.email}`}</FieldError>
        </div>
        <div>
          <TextInput
            id="signup-phone"
            label="Phone Number"
            type="tel"
            placeholder="+234 812 345 6789"
            autoComplete="tel"
            required
            value={form.phone}
            onChange={update('phone')}
            aria-invalid={Boolean(errors.phone)}
          />
          <FieldError>{errors.phone && `Phone number ${errors.phone}`}</FieldError>
        </div>
        <div>
          <PasswordInput
            id="signup-password"
            label="Password"
            placeholder="••••••••"
            autoComplete="new-password"
            required
            value={form.password}
            onChange={update('password')}
            aria-invalid={Boolean(errors.password)}
          />
          {errors.password ? (
            <FieldError>Password {errors.password}</FieldError>
          ) : (
            <p className="mt-1.5 text-[12px] text-slate-400">
              At least 8 characters, with an uppercase letter and a number.
            </p>
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 pt-0.5">
          <input
            type="checkbox"
            checked={acceptTerms}
            onChange={(e) => setAcceptTerms(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand accent-brand focus:ring-brand"
            style={{ accentColor: 'var(--color-primary)' }}
          />
          <span className="text-[13px] leading-snug text-ink-muted">
            I agree to the{' '}
            <Link to="/terms-of-service" target="_blank" className="font-medium text-brand hover:text-brand-hover">
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link to="/privacy-policy" target="_blank" className="font-medium text-brand hover:text-brand-hover">
              Privacy Policy
            </Link>
          </span>
        </label>

        <div className="pt-1">
          <Button
            type="submit"
            disabled={submitting || !acceptTerms || !form.fullName || !form.email || !form.phone || !form.password}
          >
            {submitting ? 'Creating account…' : 'Create Account'}
          </Button>
        </div>
      </form>

      <p className="mt-6 text-center text-[14px] text-ink-muted">
        Already have an account?{' '}
        <Link
          to="/login"
          className="font-semibold text-brand hover:text-brand-hover"
        >
          Log In
        </Link>
      </p>
    </AuthLayout>
  )
}
