import { AlertTriangle, Info, X } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { DialogContext } from './dialogContext'

const TONES = {
  info: { icon: Info, iconStyle: 'bg-teal-50 text-teal-600', button: 'bg-teal-600 hover:bg-teal-700 focus-visible:ring-teal-500' },
  danger: { icon: AlertTriangle, iconStyle: 'bg-red-50 text-red-500', button: 'bg-red-500 hover:bg-red-600 focus-visible:ring-red-400' },
}

/**
 * Shows one dialog at a time; any asked for while one is open wait their turn.
 * Uses the native <dialog> element, which keeps keyboard focus inside the
 * dialog, makes the page behind it unclickable, and closes on Escape.
 */
export default function DialogProvider({ children }) {
  const [queue, setQueue] = useState([])
  const nextId = useRef(0)
  const current = queue[0]

  const open = useCallback(
    (kind, options) =>
      new Promise((resolve) => {
        nextId.current += 1
        const id = nextId.current
        setQueue((items) => [...items, { id, kind, options, resolve }])
      }),
    [],
  )

  const value = useMemo(
    () => ({
      alert: (options) => open('alert', options),
      confirm: (options) => open('confirm', options),
    }),
    [open],
  )

  const close = useCallback(
    (result) => {
      current?.resolve(result)
      setQueue((items) => items.slice(1))
    },
    [current],
  )

  return (
    <DialogContext.Provider value={value}>
      {children}
      {current && <Dialog key={current.id} kind={current.kind} options={current.options} onClose={close} />}
    </DialogContext.Provider>
  )
}

function Dialog({ kind, options, onClose }) {
  const ref = useRef(null)
  const cancelRef = useRef(null)
  const primaryRef = useRef(null)
  const titleId = useId()
  const messageId = useId()
  const {
    title,
    message,
    tone = kind === 'confirm' ? 'danger' : 'info',
    confirmLabel = kind === 'confirm' ? 'Confirm' : 'OK',
    cancelLabel = 'Go back',
  } = options
  const style = TONES[tone] ?? TONES.info
  const Icon = style.icon
  // Escape, the X and the backdrop all mean "no" for a question and "OK" for a message.
  const dismissValue = kind === 'confirm' ? false : undefined

  useEffect(() => {
    const dialog = ref.current
    const opener = document.activeElement
    dialog.showModal()
    // Start on the safe choice: "Go back" for a question, "OK" for a message.
    ;(cancelRef.current ?? primaryRef.current)?.focus()
    return () => {
      if (dialog.open) dialog.close()
      // Put keyboard focus back where it was.
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      role={kind === 'confirm' ? 'alertdialog' : 'dialog'}
      aria-labelledby={titleId}
      aria-describedby={message ? messageId : undefined}
      onCancel={(e) => {
        e.preventDefault()
        onClose(dismissValue)
      }}
      onClick={(e) => {
        // A click on the dark area around the box (the <dialog> itself) dismisses it.
        if (e.target === e.currentTarget) onClose(dismissValue)
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-0 shadow-2xl backdrop:bg-gray-900/40 backdrop:backdrop-blur-sm"
    >
      <div className="relative p-7">
        <button
          type="button"
          onClick={() => onClose(dismissValue)}
          aria-label="Close"
          className="absolute top-5 right-5 rounded-full p-1 text-gray-400 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        >
          <X className="w-5 h-5" />
        </button>

        <div className={`mb-4 flex h-11 w-11 items-center justify-center rounded-full ${style.iconStyle}`}>
          <Icon className="w-5 h-5" />
        </div>
        <h2 id={titleId} className="pr-8 text-lg font-bold text-gray-900">
          {title}
        </h2>
        {message && (
          <p id={messageId} className="mt-2 text-sm leading-relaxed text-gray-600">
            {message}
          </p>
        )}

        <div className="mt-7 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          {kind === 'confirm' && (
            <button
              ref={cancelRef}
              type="button"
              onClick={() => onClose(false)}
              className="rounded-lg border border-gray-200 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              {cancelLabel}
            </button>
          )}
          <button
            ref={primaryRef}
            type="button"
            onClick={() => onClose(kind === 'confirm' ? true : undefined)}
            className={`rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${style.button}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  )
}
