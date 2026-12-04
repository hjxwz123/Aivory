import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { loadDeviceIdentity, deviceName, ID_PATTERN } = require('../device-identity.cjs')

test('an install keeps one random device id and names itself after the host', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-device-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = loadDeviceIdentity(dir, { hostname: () => 'Studio-Mac.local' })
  assert.match(first.id, ID_PATTERN)
  assert.equal(first.name, 'Studio-Mac')
  if (process.platform !== 'win32') assert.equal(statSync(path.join(dir, 'device.json')).mode & 0o777, 0o600)
  assert.equal(loadDeviceIdentity(dir, { hostname: () => 'x' }).id, first.id)
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'device.json'), 'utf8')), { id: first.id })
})

test('a damaged id file is replaced instead of trusted', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-device-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'device.json'), JSON.stringify({ id: '../../etc' }))
  const identity = loadDeviceIdentity(dir, { hostname: () => '' })
  assert.match(identity.id, ID_PATTERN)
  assert.equal(identity.name, '')
  assert.equal(deviceName(`  ${'a'.repeat(120)}.lan `), 'a'.repeat(80))
})
