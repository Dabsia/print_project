/** A message above or below a form: tone "error" (red) or "success" (green). */
export default function FormMessage({ tone = 'error', children }) {
  if (!children) return null
  const styles =
    tone === 'success'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : 'border-red-200 bg-red-50 text-red-700'
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-lg border px-3.5 py-2.5 text-[13px] leading-snug ${styles}`}>
      {children}
    </div>
  )
}

/** A short error under a single input. */
export function FieldError({ children }) {
  if (!children) return null
  return <p className="mt-1.5 text-[12px] text-red-500">{children}</p>
}
