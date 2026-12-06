import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseConfig } from '../src/config.js'
import { OP, TAG, attribute, decodeResponse, encodeRequest, httpUrl } from '../src/ipp.js'
import { JobProblem, fileFor, lpArgs, parseRequestId } from '../src/printer.js'

const KEY = `ysp_prn_${'a'.repeat(43)}`
const job = {
  id: '3f2b1c4d-0000-4000-8000-1234567890ab',
  reference: '567890AB',
  colorMode: 'BW',
  paperSize: 'A4',
  copies: 2,
  doubleSided: true,
  items: [],
}

/** A printer's answer, built by hand: status, then a printer group with the given attributes. */
function response(status, attrs) {
  const parts = [Buffer.from([1, 1, status >> 8, status & 0xff, 0, 0, 0, 1, 0x01])]
  parts.push(Buffer.from([0x47, 0, 18]), Buffer.from('attributes-charset'), Buffer.from([0, 5]), Buffer.from('utf-8'))
  parts.push(Buffer.from([0x04]))
  for (const [tag, name, value] of attrs) {
    const data = typeof value === 'number' ? Buffer.from([0, 0, 0, value]) : Buffer.from(value)
    parts.push(Buffer.from([tag, 0, name.length]), Buffer.from(name), Buffer.from([0, data.length]), data)
  }
  parts.push(Buffer.from([0x03]))
  return Buffer.concat(parts)
}

test('reads the printer state and every reason, including extra values', () => {
  const { statusCode, groups } = decodeResponse(
    response(0, [
      [TAG.enum, 'printer-state', 5],
      [TAG.keyword, 'printer-state-reasons', 'media-jam-error'],
      [TAG.keyword, '', 'toner-low-report'],
    ]),
  )
  assert.equal(statusCode, 0)
  assert.deepEqual(attribute(groups, 'printer-state'), [5])
  assert.deepEqual(attribute(groups, 'printer-state-reasons'), ['media-jam-error', 'toner-low-report'])
})

test('refuses a cut-off answer instead of reading past the end', () => {
  const whole = response(0, [[TAG.keyword, 'printer-state-reasons', 'none']])
  assert.throws(() => decodeResponse(whole.subarray(0, whole.length - 4)), /cut off/)
})

test('a request starts with the charset and language, then our attributes', () => {
  const { groups } = decodeResponse(
    encodeRequest(OP.GET_PRINTER_ATTRIBUTES, 7, [
      [TAG.uri, 'printer-uri', 'ipp://10.0.0.5/ipp/print'],
      [TAG.keyword, 'requested-attributes', ['printer-state', 'printer-state-reasons']],
      [TAG.integer, 'job-id', 42],
    ]),
  )
  const names = Object.keys(groups[0].attributes)
  assert.deepEqual(names.slice(0, 2), ['attributes-charset', 'attributes-natural-language'])
  assert.deepEqual(attribute(groups, 'requested-attributes'), ['printer-state', 'printer-state-reasons'])
  assert.deepEqual(attribute(groups, 'job-id'), [42])
})

test('ipp:// addresses are sent to port 631 over HTTP', () => {
  assert.equal(httpUrl('ipp://10.0.0.5/ipp/print'), 'http://10.0.0.5:631/ipp/print')
  assert.equal(httpUrl('ipps://printer.local:443/ipp/print'), 'https://printer.local:443/ipp/print')
})

test('lp gets the job settings as options', () => {
  const args = lpArgs({ queue: 'ysp', job, item: { position: 0, pageRange: '1-3,5' }, file: '/w/f' })
  assert.deepEqual(args, [
    '-d', 'ysp', '-n', '2', '-t', 'YSP 567890AB',
    '-o', 'media=A4', '-o', 'sides=two-sided-long-edge', '-o', 'print-color-mode=monochrome',
    '-o', 'fit-to-page', '-o', 'collate=true', '-o', 'page-ranges=1-3,5', '/w/f',
  ])
  const colour = lpArgs({ queue: 'ysp', job: { ...job, colorMode: 'COLOR', doubleSided: false }, item: { pageRange: null }, file: '/w/f' })
  assert.ok(colour.includes('print-color-mode=color') && colour.includes('sides=one-sided'))
  assert.ok(!colour.some((a) => a.startsWith('page-ranges')))
})

test('settings that could sneak extra options into lp are refused', () => {
  const bad = [
    { job: { ...job, paperSize: 'A5' }, item: { pageRange: null } },
    { job: { ...job, copies: 0 }, item: { pageRange: null } },
    { job, item: { pageRange: '1 -o foo=bar' } },
  ]
  for (const { job: j, item } of bad) {
    assert.throws(() => lpArgs({ queue: 'ysp', job: j, item, file: '/w/f' }), JobProblem)
  }
  assert.throws(() => fileFor('/w', { ...job, id: '../../etc/passwd' }, { position: 0 }), JobProblem)
  assert.equal(fileFor('/w', job, { position: 1 }), `/w/${job.id}-1`)
})

test('reads the CUPS job number from lp', () => {
  assert.equal(parseRequestId('request id is ysp-128 (1 file(s))\n'), 128)
  assert.throws(() => parseRequestId('lp: Error - unable to access file'))
})

test('the settings file must have a real key and addresses', () => {
  const good = {
    apiUrl: 'https://api.example.com',
    appUrl: 'https://app.example.com',
    printerUri: 'ipp://192.168.1.50/ipp/print',
    printerKey: KEY,
    queue: 'ysp',
  }
  assert.equal(parseConfig(good).heartbeatSeconds, 10)
  assert.throws(() => parseConfig({ ...good, printerKey: 'secret' }), /printerKey/)
  assert.throws(() => parseConfig({ ...good, queue: 'ysp; rm -rf /' }), /queue/)
  assert.throws(() => parseConfig({ ...good, printerUri: 'http://192.168.1.50' }), /printerUri/)
})
