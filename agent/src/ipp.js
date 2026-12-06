/**
 * A very small IPP client: just enough to ask a printer (or CUPS) how it is
 * doing. IPP is the language every network printer speaks; a request is a
 * short binary message sent over HTTP. See RFC 8010 for the format.
 */

const GROUP_END = 0x03
const OPERATION_GROUP = 0x01

export const TAG = {
  integer: 0x21,
  boolean: 0x22,
  enum: 0x23,
  text: 0x41,
  name: 0x42,
  keyword: 0x44,
  uri: 0x45,
  charset: 0x47,
  language: 0x48,
}

export const OP = {
  GET_JOB_ATTRIBUTES: 0x0009,
  GET_PRINTER_ATTRIBUTES: 0x000b,
}

let requestId = 0

function u16(n) {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(n)
  return b
}

function i32(n) {
  const b = Buffer.alloc(4)
  b.writeInt32BE(n)
  return b
}

/**
 * Builds a request. Every attribute goes in the operation group, which is all
 * these requests need. attributes: [[tag, name, value or [values]], ...]
 */
export function encodeRequest(operation, id, attributes) {
  const parts = [Buffer.from([1, 1]), u16(operation), i32(id), Buffer.from([OPERATION_GROUP])]
  const all = [
    [TAG.charset, 'attributes-charset', 'utf-8'],
    [TAG.language, 'attributes-natural-language', 'en'],
    ...attributes,
  ]
  for (const [tag, name, value] of all) {
    const values = Array.isArray(value) ? value : [value]
    values.forEach((v, i) => {
      const nameBytes = Buffer.from(i === 0 ? name : '', 'utf8')
      const data = tag === TAG.integer || tag === TAG.enum ? i32(v) : Buffer.from(String(v), 'utf8')
      parts.push(Buffer.from([tag]), u16(nameBytes.length), nameBytes, u16(data.length), data)
    })
  }
  parts.push(Buffer.from([GROUP_END]))
  return Buffer.concat(parts)
}

function decodeValue(tag, raw) {
  if ((tag === TAG.integer || tag === TAG.enum) && raw.length === 4) return raw.readInt32BE(0)
  if (tag === TAG.boolean && raw.length === 1) return raw[0] === 1
  if (tag >= 0x40 && tag <= 0x4f) return raw.toString('utf8')
  if (tag >= 0x10 && tag <= 0x1f) return null // "no value", "unknown"…
  return raw
}

/** Reads a response into { statusCode, groups: [{ tag, attributes: { name: [values] } }] }. */
export function decodeResponse(buf) {
  if (buf.length < 9) throw new Error('IPP response is too short')
  const statusCode = buf.readUInt16BE(2)
  const groups = []
  let pos = 8
  let group = null
  let last = null
  const need = (n) => {
    if (pos + n > buf.length) throw new Error('IPP response is cut off')
  }

  while (pos < buf.length) {
    const tag = buf[pos++]
    if (tag === GROUP_END) break
    if (tag <= 0x0f) {
      group = { tag, attributes: {} }
      groups.push(group)
      last = null
      continue
    }
    if (!group) throw new Error('IPP attribute outside a group')
    need(2)
    const nameLength = buf.readUInt16BE(pos)
    pos += 2
    need(nameLength + 2)
    const name = buf.toString('utf8', pos, pos + nameLength)
    pos += nameLength
    const valueLength = buf.readUInt16BE(pos)
    pos += 2
    need(valueLength)
    const value = decodeValue(tag, buf.subarray(pos, pos + valueLength))
    pos += valueLength

    if (name) {
      last = name
      group.attributes[name] = [value]
    } else if (last) {
      // An extra value for the attribute before (lists, and parts of collections).
      group.attributes[last].push(value)
    }
  }
  return { statusCode, groups }
}

/** The first value list for an attribute, from whichever group has it. */
export function attribute(groups, name) {
  for (const group of groups) if (name in group.attributes) return group.attributes[name]
  return undefined
}

/** ipp://host/path is sent as an HTTP POST to http://host:631/path. */
export function httpUrl(ippUri) {
  const u = new URL(ippUri)
  const secure = u.protocol === 'ipps:' || u.protocol === 'https:'
  return `${secure ? 'https' : 'http'}://${u.hostname}:${u.port || 631}${u.pathname}`
}

export async function ippRequest(uri, operation, attributes, { timeoutMs = 5000 } = {}) {
  requestId = (requestId % 1_000_000) + 1
  const res = await fetch(httpUrl(uri), {
    method: 'POST',
    headers: { 'Content-Type': 'application/ipp' },
    body: encodeRequest(operation, requestId, attributes),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`IPP request failed: HTTP ${res.status}`)
  const response = decodeResponse(Buffer.from(await res.arrayBuffer()))
  if (response.statusCode >= 0x0100) {
    throw new Error(`IPP request refused: status 0x${response.statusCode.toString(16).padStart(4, '0')}`)
  }
  return response
}
