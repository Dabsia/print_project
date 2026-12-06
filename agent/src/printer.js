/**
 * Everything to do with the physical printer: asking it how it is (over IPP),
 * and printing through CUPS, the print system built into the Pi.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { OP, TAG, attribute, ippRequest } from './ipp.js'

const run = promisify(execFile)

const PRINTER_STATES = { 3: 'idle', 4: 'processing', 5: 'stopped' }

/** CUPS job states (RFC 8011 section 5.3.7). */
export const JOB = { PENDING: 3, HELD: 4, PROCESSING: 5, STOPPED: 6, CANCELED: 7, ABORTED: 8, COMPLETED: 9 }

const MEDIA = { A4: 'A4', A3: 'A3', LETTER: 'Letter' }
const PAGE_RANGE = /^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/
const JOB_ID = /^[0-9a-f-]{36}$/i

/** A problem with this one job. Its message is shown to the student. */
export class JobProblem extends Error {}

/**
 * Asks the printer itself for its state and "state reasons" (media-jam,
 * toner-low…). If it doesn't answer, it's off or unplugged.
 */
export async function printerStatus(printerUri) {
  try {
    const { groups } = await ippRequest(printerUri, OP.GET_PRINTER_ATTRIBUTES, [
      [TAG.uri, 'printer-uri', printerUri],
      [TAG.keyword, 'requested-attributes', ['printer-state', 'printer-state-reasons']],
    ])
    const state = PRINTER_STATES[attribute(groups, 'printer-state')?.[0]] ?? 'stopped'
    const reasons = (attribute(groups, 'printer-state-reasons') ?? []).filter(
      (r) => typeof r === 'string' && r !== 'none',
    )
    return { state, reasons }
  } catch {
    return { state: 'stopped', reasons: ['offline-report'] }
  }
}

/** The `lp` command line for one file of a job. Throws JobProblem for settings it can't trust. */
export function lpArgs({ queue, job, item, file }) {
  const media = MEDIA[job.paperSize]
  if (!media) throw new JobProblem(`This printer can't print on ${job.paperSize} paper.`)
  if (!Number.isInteger(job.copies) || job.copies < 1 || job.copies > 999) {
    throw new JobProblem('The number of copies is not valid.')
  }
  if (item.pageRange !== null && !PAGE_RANGE.test(item.pageRange)) {
    throw new JobProblem('The page range is not valid.')
  }
  const args = [
    '-d', queue,
    '-n', String(job.copies),
    '-t', `YSP ${job.reference}`,
    '-o', `media=${media}`,
    '-o', `sides=${job.doubleSided ? 'two-sided-long-edge' : 'one-sided'}`,
    '-o', `print-color-mode=${job.colorMode === 'COLOR' ? 'color' : 'monochrome'}`,
    '-o', 'fit-to-page',
    '-o', 'collate=true',
  ]
  if (item.pageRange) args.push('-o', `page-ranges=${item.pageRange}`)
  args.push(file)
  return args
}

/** Where a job's file is saved while it prints. Only accepts job ids that look like ids. */
export function fileFor(workDir, job, item) {
  if (!JOB_ID.test(job.id) || !Number.isInteger(item.position)) throw new JobProblem('The job id is not valid.')
  return `${workDir}/${job.id.toLowerCase()}-${item.position}`
}

/** `lp` answers "request id is ysp-12 (1 file(s))". */
export function parseRequestId(output) {
  const match = /request id is \S+-(\d+)/.exec(output)
  if (!match) throw new Error(`lp gave an unexpected answer: ${output.trim().slice(0, 200)}`)
  return Number(match[1])
}

export async function submit(args) {
  const { stdout } = await run('lp', args, { timeout: 60_000 })
  return parseRequestId(stdout)
}

/** Cancels a job, or with no id every job in the queue. Never throws. */
export async function cancel(queue, cupsJobId) {
  try {
    await run('cancel', cupsJobId === undefined ? ['-a', queue] : [`${queue}-${cupsJobId}`], { timeout: 30_000 })
  } catch {
    // Already finished or already gone.
  }
}

/** How a CUPS job is getting on: { state, reasons }. */
export async function cupsJobState(cupsUrl, queue, cupsJobId) {
  const printerUri = `${cupsUrl.replace(/\/+$/, '')}/printers/${queue}`
  const { groups } = await ippRequest(printerUri, OP.GET_JOB_ATTRIBUTES, [
    [TAG.uri, 'printer-uri', printerUri],
    [TAG.integer, 'job-id', cupsJobId],
    [TAG.name, 'requesting-user-name', 'yoursmartprint'],
    [TAG.keyword, 'requested-attributes', ['job-state', 'job-state-reasons']],
  ])
  return {
    state: attribute(groups, 'job-state')?.[0] ?? JOB.PENDING,
    reasons: attribute(groups, 'job-state-reasons') ?? [],
  }
}
