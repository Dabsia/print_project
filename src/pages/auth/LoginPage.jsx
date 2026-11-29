import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import AuthLayout from '../../components/auth/AuthLayout'
import TextInput from '../../components/auth/TextInput'
import PasswordInput from '../../components/auth/PasswordInput'
import FormMessage from '../../components/auth/FormMessage'
import Button from '../../components/Button'
import { useAuth } from '../../auth/AuthContext'

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { login } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Only follow redirects back into this app, never to another site.
  const from = typeof location.state?.from === 'string' && location.state.from.startsWith('/') && !location.state.from.startsWith('//')
    ? location.state.from
    : '/dashboard'
  const notice = location.state?.notice

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      await login(email, password)
      navigate(from, { replace: true })
    } catch (err) {
      setError(err.message)
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout>
      <div className="text-center">
        <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">
          Welcome Back
        </h1>
        <p className="mt-2 text-[14px] leading-snug text-ink-muted">
          Log in to access your cloud print terminal
        </p>
      </div>

      <form className="mt-7 space-y-4" onSubmit={handleSubmit} noValidate>
        {notice && !error && <FormMessage tone="success">{notice}</FormMessage>}
        <FormMessage>{error}</FormMessage>

        <TextInput
          id="login-email"
          label="Email Address"
          type="email"
          placeholder="name@university.edu"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <div>
          <PasswordInput
            id="login-password"
            label="Password"
            placeholder="••••••••"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div className="mt-2 text-right">
            <Link
              to="/forgot-password"
              className="text-[13px] font-medium text-brand hover:text-brand-hover"
            >
              Forgot Password?
            </Link>
          </div>
        </div>

        <div className="pt-1">
          <Button type="submit" disabled={submitting || !email || !password}>
            {submitting ? 'Logging in…' : 'Log In'}
          </Button>
        </div>
      </form>

      <p className="mt-6 text-center text-[14px] text-ink-muted">
        Don&apos;t have an account?{' '}
        <Link
          to="/signup"
          className="font-semibold text-brand hover:text-brand-hover"
        >
          Sign Up
        </Link>
      </p>
    </AuthLayout>
  )
}
