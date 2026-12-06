/**
 * The YourSmartPrint print agent. Runs on the Raspberry Pi next to the
 * printer and does three things, forever:
 *
 *   1. Every few seconds, asks the printer how it is (paper jam, no paper,
 *      off…) and tells the server, so the screen and the app can show it.
 *   2. Asks the server for jobs a student released on the printer screen.
 *   3. Downloads each job, prints it through CUPS, waits for it to finish,
 *      and reports "done" or "failed" (failed jobs are refunded by the server).
 *
 * The printer key is never logged.
 */
import { mkdir, readdir, rm } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApi } from './api.js'
import { loadConfig } from './config.js'
import { JOB, JobProblem, cancel, cupsJobState, fileFor, lpArgs, printerStatus, submit } from './printer.js'

const config = loadConfig(process.env.YSP_AGENT_CONFIG ?? '/etc/yoursmartprint/agent.json')
const api = createApi(config)

const log = (level, message, extra) =>
  console[level === 'error' ? 'error' : 'log'](`[${level}] ${message}${extra ? ` ${JSON.stringify(extra)}` : ''}`)

let stopping = false
let latest = { state: 'stopped', reasons: ['connecting-to-device-report'] }

/**
 * Calls the server until it answers. Gives up only on answers that won't
 * change by trying again (like "job not found").
 */
async function untilOk(what, fn, { attempts = Infinity } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      if (!err.temporary || attempt >= attempts || stopping) throw err
      const wait = Math.min(30, 2 ** attempt)
      log('warn', `${what} failed, trying again in ${wait}s`, { error: err.message })
      await sleep(wait * 1000)
    }
  }
}

async function heartbeatLoop() {
  let lastSent = ''
  while (!stopping) {
    latest = await printerStatus(config.printerUri)
    const summary = `${latest.state} ${latest.reasons.join(' ')}`
    if (summary !== lastSent) log('info', 'printer status', latest)
    lastSent = summary
    try {
      await api.heartbeat(latest)
    } catch (err) {
      log('warn', 'heartbeat failed', { error: err.message })
    }
    await sleep(config.heartbeatSeconds * 1000)
  }
}

/** Waits for CUPS to finish every part of a job. Returns null if it worked, or why it didn't. */
async function waitForCups(cupsIds, deadline) {
  const pending = new Set(cupsIds)
  while (pending.size > 0) {
    if (Date.now() > deadline) return 'Printing took too long. The printer may be jammed or out of paper.'
    for (const id of pending) {
      let job
      try {
        job = await cupsJobState(config.cupsUrl, config.queue, id)
      } catch (err) {
        log('warn', 'could not read CUPS job state', { id, error: err.message })
        continue
      }
      if (job.state === JOB.COMPLETED) pending.delete(id)
      else if (job.state === JOB.ABORTED || job.state === JOB.CANCELED) {
        log('warn', 'CUPS job stopped', { id, state: job.state, reasons: job.reasons })
        return "The printer couldn't finish printing."
      }
    }
    if (pending.size > 0) await sleep(2000)
  }
  return null
}

/** CUPS has sent the pages; wait (a little) for the paper to actually come out. */
async function waitForPrinterIdle(deadline) {
  const until = Math.min(deadline, Date.now() + 3 * 60_000)
  await sleep(3000)
  while (Date.now() < until && latest.state !== 'idle') await sleep(2000)
}

async function printJob(job) {
  log('info', 'printing job', { reference: job.reference, files: job.items.length, pages: job.totalPages })
  const deadline = Date.now() + config.jobTimeoutMinutes * 60_000
  const files = []
  const cupsIds = []
  let failure = null

  try {
    const prepared = job.items.map((item) => {
      const file = fileFor(config.workDir, job, item)
      return { item, file, args: lpArgs({ queue: config.queue, job, item, file }) }
    })
    for (const { item, file } of prepared) {
      files.push(file)
      await untilOk('download', () => api.download(job.id, item, file), { attempts: 5 })
    }
    for (const { args } of prepared) cupsIds.push(await submit(args))
    failure = await waitForCups(cupsIds, deadline)
    if (!failure) await waitForPrinterIdle(deadline)
  } catch (err) {
    if (err instanceof JobProblem) failure = err.message
    else {
      log('error', 'job failed', { reference: job.reference, error: err.message })
      failure = 'The printer had a problem and could not print this job.'
    }
  } finally {
    await Promise.all(files.map((f) => rm(f, { force: true })))
  }

  if (failure) {
    // Make sure nothing comes out later for a job that is being refunded.
    await Promise.all(cupsIds.map((id) => cancel(config.queue, id)))
    log('warn', 'job not printed', { reference: job.reference, reason: failure })
    await untilOk('report failure', () => api.fail(job.id, failure)).catch((err) =>
      log('error', 'could not report failure', { error: err.message }),
    )
  } else {
    log('info', 'job printed', { reference: job.reference })
    await untilOk('report done', () => api.done(job.id)).catch((err) =>
      log('error', 'could not report done', { error: err.message }),
    )
  }
}

async function workLoop() {
  await mkdir(config.workDir, { recursive: true, mode: 0o700 })
  for (const leftover of await readdir(config.workDir)) await rm(`${config.workDir}/${leftover}`, { force: true })

  // After a restart: stop anything half-printed, then the server refunds it.
  await cancel(config.queue)
  const { failed } = await untilOk('start-up check', () => api.recover())
  if (failed > 0) log('warn', `refunded ${failed} job(s) that were cut off when the agent stopped`)
  log('info', 'ready for jobs', { queue: config.queue })

  while (!stopping) {
    let job = null
    try {
      job = await api.claim()
    } catch (err) {
      log('warn', 'could not ask for jobs', { error: err.message })
      await sleep(5000)
      continue
    }
    if (job) await printJob(job)
    else await sleep(config.pollSeconds * 1000)
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log('info', `stopping (${signal})`)
    stopping = true
    // A job cut off here is refunded at the next start.
    setTimeout(() => process.exit(0), 1000).unref()
  })
}

log('info', 'YourSmartPrint agent starting', { api: config.apiUrl, printer: config.printerUri, queue: config.queue })
heartbeatLoop().catch((err) => {
  log('error', 'heartbeat loop crashed', { error: err.message })
  process.exit(1)
})
workLoop().catch((err) => {
  log('error', 'agent crashed', { error: err.message })
  process.exit(1)
})
