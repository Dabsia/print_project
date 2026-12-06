/** Reads and checks the settings file (/etc/yoursmartprint/agent.json). */
import { readFileSync } from 'node:fs'

const KEY = /^ysp_prn_[A-Za-z0-9_-]{43}$/
const QUEUE = /^[A-Za-z0-9_-]{1,127}$/

const DEFAULTS = {
  cupsUrl: 'ipp://localhost:631',
  workDir: '/var/tmp/yoursmartprint',
  heartbeatSeconds: 10,
  pollSeconds: 2,
  jobTimeoutMinutes: 15,
}

function url(value, name, schemes) {
  try {
    const u = new URL(value)
    if (schemes.includes(u.protocol)) return value
  } catch {
    // fall through
  }
  throw new Error(`"${name}" must be a ${schemes.join(' or ')}// address`)
}

export function parseConfig(raw) {
  const config = { ...DEFAULTS, ...raw }
  url(config.apiUrl, 'apiUrl', ['https:', 'http:'])
  url(config.appUrl, 'appUrl', ['https:', 'http:'])
  url(config.printerUri, 'printerUri', ['ipp:', 'ipps:'])
  url(config.cupsUrl, 'cupsUrl', ['ipp:'])
  if (typeof config.printerKey !== 'string' || !KEY.test(config.printerKey)) {
    throw new Error('"printerKey" must be the key from `npm run printer -- add` (starts with ysp_prn_)')
  }
  if (typeof config.queue !== 'string' || !QUEUE.test(config.queue)) {
    throw new Error('"queue" must be the CUPS printer name, like "ysp"')
  }
  for (const name of ['heartbeatSeconds', 'pollSeconds', 'jobTimeoutMinutes']) {
    if (typeof config[name] !== 'number' || config[name] <= 0) throw new Error(`"${name}" must be a positive number`)
  }
  return config
}

export function loadConfig(path) {
  let raw
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(`Can't read the settings file ${path}: ${err.message}`)
  }
  return parseConfig(raw)
}
