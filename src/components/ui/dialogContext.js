import { createContext, useContext } from 'react'

export const DialogContext = createContext(null)

/**
 * In-app replacements for the browser's alert() and confirm().
 *
 *   const dialog = useDialog()
 *   await dialog.alert({ title: 'Printer offline', message: 'Choose another printer.' })
 *   if (await dialog.confirm({ title: 'Cancel job?', message: '…', confirmLabel: 'Cancel job', tone: 'danger' })) { … }
 *
 * alert() resolves when closed; confirm() resolves true or false.
 */
export function useDialog() {
  const dialog = useContext(DialogContext)
  if (!dialog) throw new Error('useDialog must be used inside <DialogProvider>')
  return dialog
}
