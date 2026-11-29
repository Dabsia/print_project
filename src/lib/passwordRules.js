/**
 * The same password rules the server enforces (server/src/modules/auth/schemas.ts).
 * Checking here too just gives faster feedback; the server is what counts.
 */
export function passwordChecks(password) {
  return {
    minLength: password.length >= 8,
    uppercase: /[A-Z]/.test(password),
    number: /\d/.test(password),
  }
}

/** Returns the first rule the password breaks, phrased to follow "Password", or ''. */
export function passwordProblem(password) {
  const checks = passwordChecks(password)
  if (!checks.minLength) return 'must be at least 8 characters'
  if (!checks.uppercase) return 'must contain an uppercase letter'
  if (!checks.number) return 'must contain a number'
  if (password.length > 128) return 'must be at most 128 characters'
  return ''
}
