const { readFileSync, writeFileSync, renameSync } = require('node:fs')
const { randomBytes } = require('node:crypto')
const os = require('node:os')
const path = require('node:path')

// A stable, random id for this install. The web lists devices by it and relays
// text to it; it carries nothing about the machine itself.
const ID_PATTERN = /^dv_[A-Za-z0-9_-]{22,40}$/

function deviceName(hostname) {
  const name = String(hostname || '').trim().replace(/\.(local|lan|home|localdomain)$/i, '')
  return name.slice(0, 80)
}

function loadDeviceIdentity(userData, { hostname = os.hostname, random = randomBytes } = {}) {
  const file = path.join(userData, 'device.json')
  let id = null
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'))
    if (ID_PATTERN.test(value?.id)) id = value.id
  } catch { /* First run or unreadable: make a new id. */ }
  if (!id) {
    id = `dv_${random(18).toString('base64url')}`
    try {
      const temp = `${file}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify({ id }), { mode: 0o600 })
      renameSync(temp, file)
    } catch { /* The id still works for this run. */ }
  }
  return { id, name: deviceName(hostname()) }
}

module.exports = { loadDeviceIdentity, deviceName, ID_PATTERN }
