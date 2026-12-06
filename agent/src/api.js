/** Talks to the YourSmartPrint server as this printer. */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { JobProblem } from './printer.js'

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }

  /** Worth trying again: no internet, server busy or restarting. */
  get temporary() {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

export function createApi({ apiUrl, printerKey }) {
  const base = `${apiUrl.replace(/\/+$/, '')}/api/v1/agent`
  const auth = { Authorization: `Printer ${printerKey}` }

  async function send(path, { method = 'POST', body, timeoutMs = 15_000 } = {}) {
    let res
    try {
      res = await fetch(base + path, {
        method,
        headers: body === undefined ? auth : { ...auth, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new ApiError(0, 'NETWORK_ERROR', `Can't reach the server: ${err.cause?.code ?? err.name}`)
    }
    return res
  }

  async function call(path, options) {
    const res = await send(path, options)
    if (res.status === 204) return null
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? `HTTP ${res.status}`)
    }
    return data
  }

  return {
    heartbeat: (status) => call('/heartbeat', { body: status }),
    recover: () => call('/recover'),
    claim: async () => (await call('/jobs/claim'))?.job ?? null,
    done: (jobId) => call(`/jobs/${jobId}/done`),
    fail: (jobId, reason) => call(`/jobs/${jobId}/fail`, { body: { reason: reason.slice(0, 500) } }),

    /** Saves one file of a job to `dest` and checks it arrived exactly as uploaded. */
    async download(jobId, item, dest) {
      const res = await send(`/jobs/${jobId}/items/${item.position}/file`, { method: 'GET', timeoutMs: 5 * 60_000 })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        const err = new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? `HTTP ${res.status}`)
        if (res.status === 410) throw new JobProblem(err.message)
        throw err
      }
      const hash = createHash('sha256')
      try {
        await pipeline(
          Readable.fromWeb(res.body),
          new Transform({
            transform(chunk, _encoding, done) {
              hash.update(chunk)
              done(null, chunk)
            },
          }),
          createWriteStream(dest, { mode: 0o600 }),
        )
      } catch (err) {
        throw new ApiError(0, 'NETWORK_ERROR', `Download stopped: ${err.message}`)
      }
      if (item.sha256 && hash.digest('hex') !== item.sha256) {
        throw new JobProblem('The file was damaged on the way to the printer.')
      }
    },
  }
}
