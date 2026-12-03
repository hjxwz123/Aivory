const { execFile } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { accessSync, constants, statSync } = require('node:fs')
const { homedir } = require('node:os')
const { delimiter, join } = require('node:path')
const { promisify } = require('node:util')

const runShell = promisify(execFile)
const shellOnly = /^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_.*|AIVORY_.*|PI_OFFLINE|PWD|OLDPWD|SHLVL|_)$/i
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"

function pathEntries(...values) {
  return [...new Set(values.flatMap((value) => (value || '').split(delimiter)).filter(Boolean))].join(delimiter)
}

function mergeShellEnv(current, login) {
  const env = { ...current }
  for (const [key, value] of Object.entries(login)) {
    if (key !== 'PATH' && !shellOnly.test(key) && !Object.hasOwn(env, key) && typeof value === 'string') {
      Object.defineProperty(env, key, { value, enumerable: true, writable: true, configurable: true })
    }
  }
  env.PATH = pathEntries(login.PATH, current.PATH)
  return env
}

async function resolveShellEnv({
  current = process.env, platform = process.platform, executable = process.execPath,
  run = runShell, home = homedir(), exists = (dir) => {
    try {
      accessSync(dir, constants.X_OK)
      return statSync(dir).isDirectory()
    } catch { return false }
  },
} = {}) {
  if (platform !== 'darwin' && platform !== 'linux') return { ...current }
  try {
    const marker = randomBytes(16).toString('hex')
    const script = 'process.stdout.write(' + JSON.stringify(marker) + ' + JSON.stringify(process.env) + ' + JSON.stringify(marker) + ')'
    const { stdout } = await run(current.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash'), [
      '-ilc', 'env ELECTRON_RUN_AS_NODE=1 ' + quote(executable) + ' -e ' + quote(script),
    ], { env: current, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024 })
    const start = stdout.indexOf(marker)
    const end = stdout.indexOf(marker, start + marker.length)
    if (start === -1 || end === -1) throw new Error('Login shell did not report its environment')
    const login = JSON.parse(stdout.slice(start + marker.length, end))
    if (typeof login?.PATH !== 'string' || !login.PATH) throw new Error('Login shell did not report PATH')
    return mergeShellEnv(current, login)
  } catch {
    const fallback = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', join(home, '.local/bin'), join(home, '.cargo/bin')]
    return { ...current, PATH: pathEntries(current.PATH, ...fallback.filter(exists)) }
  }
}

let cached
function getShellEnv() {
  return cached ??= resolveShellEnv()
}

module.exports = { getShellEnv, resolveShellEnv, mergeShellEnv }
