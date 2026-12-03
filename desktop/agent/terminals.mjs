import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, statSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const exec = promisify(execFile)
export const REPLAY_BYTES = 256 * 1024
const FLUSH_MS = 16

function fail(code, message) {
  return Object.assign(new Error(message), { code })
}

function spawnPty(shell, args, options) {
  if (process.platform === 'darwin' && !import.meta.url.includes('/app.asar/')) {
    // npm tarballs can install helper binaries without execute permissions.
    const directory = path.dirname(require.resolve('node-pty/package.json'))
    const prebuilt = path.join('prebuilds', process.platform + '-' + process.arch)
    for (const relative of [path.join('build', 'Release'), path.join('build', 'Debug'), prebuilt]) {
      const helper = path.join(directory, relative, 'spawn-helper')
      try {
        const mode = statSync(helper).mode
        if ((mode & 0o111) !== 0o111) chmodSync(helper, mode | 0o111)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
  }
  return require('node-pty').spawn(shell, args, options)
}

function dimensions(cols = 80, rows = 24) {
  if (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 1 || rows > 500) {
    throw fail('invalid_input', 'Invalid terminal dimensions')
  }
  return { cols, rows }
}

async function killTree(pty) {
  if (process.platform === 'win32') {
    await exec('taskkill', ['/pid', String(pty.pid), '/T', '/F'], { timeout: 2000 }).catch(() => {})
    return
  }
  const { stdout } = await exec('/bin/ps', ['-axo', 'pid=,ppid='], { timeout: 2000, maxBuffer: 4 * 1024 * 1024 })
    .catch(() => ({ stdout: '' }))
  const children = new Map()
  for (const line of stdout.trim().split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number)
    if (pid > 1) {
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(pid)
    }
  }
  function killChildren(pid) {
    for (const child of children.get(pid) ?? []) {
      killChildren(child)
      try { process.kill(child, 'SIGKILL') } catch { /* Already exited. */ }
    }
  }
  killChildren(pty.pid)
}

export class TerminalRegistry {
  #terminals = new Map()

  constructor(emit, { spawn = spawnPty, terminate = killTree,
    platform = process.platform, env = process.env } = {}) {
    this.emit = emit
    this.spawn = spawn
    this.terminate = terminate
    this.platform = platform
    this.env = env
  }

  get running() {
    return [...this.#terminals.values()].some((entry) => !entry.exit)
  }

  create(sessionId, cwd, { cols, rows }) {
    if (this.#terminals.size >= 32 || this.list(sessionId).length >= 8) {
      throw fail('terminal_limit', 'Terminal limit reached')
    }
    const size = dimensions(cols, rows)
    const windows = this.platform === 'win32'
    const shell = windows ? (this.env.COMSPEC || 'cmd.exe') : (this.env.SHELL || '/bin/sh')
    const env = Object.fromEntries(Object.entries(this.env).filter(([key, value]) =>
      typeof value === 'string' && !/^(?:PI_OFFLINE|AIVORY_.*)$/i.test(key)))
    Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor' })
    let pty
    try {
      pty = this.spawn(shell, windows ? [] : ['-l'], { name: env.TERM, cwd, ...size, env })
    } catch {
      throw fail('terminal_runtime_unavailable', 'Could not start the local shell')
    }
    const id = randomUUID()
    const entry = {
      id, sessionId, ...size, pty, seq: 0, chunks: [], pendingBytes: 0,
      replay: [], replayBytes: 0, timer: null, paused: false, exit: null,
    }
    this.#terminals.set(id, entry)
    entry.exited = new Promise((resolve) => {
      pty.onExit(({ exitCode, signal }) => {
        this.#flush(entry, false)
        entry.exit = { exitCode, signal }
        this.emit('terminal.exit', { sessionId, terminalId: id, ...entry.exit })
        resolve()
      })
    })
    pty.onData((data) => {
      entry.chunks.push(data)
      entry.pendingBytes += Buffer.byteLength(data)
      if (entry.pendingBytes >= REPLAY_BYTES && !entry.paused) {
        entry.paused = true
        pty.pause()
      }
      entry.timer ??= setTimeout(() => this.#flush(entry), FLUSH_MS)
    })
    return this.#view(entry)
  }

  #flush(entry, resume = true) {
    clearTimeout(entry.timer)
    entry.timer = null
    if (entry.chunks.length) {
      const data = entry.chunks.join('')
      const bytes = Buffer.from(data)
      entry.replay.push(bytes)
      entry.replayBytes += bytes.length
      entry.chunks = []
      entry.pendingBytes = 0
      while (entry.replayBytes > REPLAY_BYTES) {
        const first = entry.replay[0]
        const excess = entry.replayBytes - REPLAY_BYTES
        if (first.length <= excess) {
          entry.replay.shift()
          entry.replayBytes -= first.length
        } else {
          // Begin on a UTF-8 character boundary.
          let start = excess
          while ((first[start] & 0xc0) === 0x80) start++
          entry.replay[0] = first.subarray(start)
          entry.replayBytes -= start
        }
      }
      this.emit('terminal.output', { sessionId: entry.sessionId, terminalId: entry.id, seq: ++entry.seq, data })
    }
    if (resume && entry.paused && !entry.exit) {
      entry.paused = false
      entry.pty.resume()
    }
  }

  #view({ id, cols, rows, exit }) {
    return { id, cols, rows, exit }
  }

  #get(sessionId, id) {
    const entry = this.#terminals.get(id)
    if (!entry || entry.sessionId !== sessionId) throw fail('terminal_not_found', 'Terminal does not belong to this session')
    return entry
  }

  list(sessionId) {
    return [...this.#terminals.values()].filter((entry) => entry.sessionId === sessionId).map((entry) => this.#view(entry))
  }

  attach(sessionId, id) {
    const entry = this.#get(sessionId, id)
    this.#flush(entry)
    return { ...this.#view(entry), seq: entry.seq, data: Buffer.concat(entry.replay).toString('utf8') }
  }

  input(sessionId, id, data) {
    const entry = this.#get(sessionId, id)
    if (typeof data !== 'string' || data.length > REPLAY_BYTES) throw fail('invalid_input', 'Invalid terminal input')
    if (!entry.exit && !entry.closing) entry.pty.write(data)
    return { ok: true }
  }

  resize(sessionId, id, cols, rows) {
    const entry = this.#get(sessionId, id)
    dimensions(cols, rows)
    if (!entry.exit && !entry.closing && (entry.cols !== cols || entry.rows !== rows)) {
      entry.pty.resize(cols, rows)
      Object.assign(entry, { cols, rows })
    }
    return { ok: true }
  }

  async close(sessionId, id) {
    const entry = this.#get(sessionId, id)
    entry.closing ??= this.#close(entry)
    await entry.closing
    return { ok: true }
  }

  async #close(entry) {
    if (!entry.exit) {
      await this.terminate(entry.pty).catch(() => {})
      if (!entry.exit) {
        try { entry.pty.kill(process.platform === 'win32' ? undefined : 'SIGKILL') } catch { /* Already exited. */ }
        if (entry.paused) entry.pty.resume()
        let timer
        await Promise.race([entry.exited, new Promise((resolve) => { timer = setTimeout(resolve, 2000) })])
        clearTimeout(timer)
      }
    }
    clearTimeout(entry.timer)
    this.#terminals.delete(entry.id)
  }

  async closeSession(sessionId) {
    await Promise.all(this.list(sessionId).map(({ id }) => this.close(sessionId, id)))
  }

  async dispose() {
    await Promise.all([...this.#terminals.values()].map(({ sessionId, id }) => this.close(sessionId, id)))
  }
}
