const { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } = require('node:fs')
const path = require('node:path')
const { normalizeBaseUrl } = require('./policy.cjs')

function readServerConfig(directory) {
  try {
    const raw = readFileSync(path.join(directory, 'server.json'), 'utf8')
    if (raw.length > 4096) return undefined
    return normalizeBaseUrl(JSON.parse(raw).baseUrl)
  } catch { return undefined }
}

function writeChoice(directory, value) {
  mkdirSync(directory, { recursive: true })
  const temporary = path.join(directory, 'server.json.tmp')
  try {
    writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600 })
    renameSync(temporary, path.join(directory, 'server.json'))
  } finally { rmSync(temporary, { force: true }) }
}

function saveServerConfig(directory, address) {
  const baseUrl = normalizeBaseUrl(address)
  writeChoice(directory, { baseUrl })
  return baseUrl
}

// Local use: no server, work mode only. Stored in the same file so connecting
// to a server later simply replaces the choice.
function readLocalChoice(directory) {
  try {
    const raw = readFileSync(path.join(directory, 'server.json'), 'utf8')
    return raw.length <= 4096 && JSON.parse(raw).mode === 'local'
  } catch { return false }
}

function saveLocalChoice(directory) {
  writeChoice(directory, { mode: 'local' })
}

function resolveServerConfig(directory, embeddedServerUrl) {
  return embeddedServerUrl ? normalizeBaseUrl(embeddedServerUrl) : readServerConfig(directory)
}

function desktopUserAgent(userAgent, version) {
  return `${userAgent.replace(/\s*AivoryDesktop\/[^\s]+/g, '')} AivoryDesktop/${version}`
}

module.exports = { readServerConfig, saveServerConfig, readLocalChoice, saveLocalChoice, resolveServerConfig, desktopUserAgent }
