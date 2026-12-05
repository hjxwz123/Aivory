import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Pi packages (npm or git) in work mode: extensions, skills, prompt templates
 * and themes installed as one unit into Aivory's agent folder.
 *
 * Installs run in package-worker.mjs, a separate process with network access
 * and npm install scripts off; the agent host itself stays offline. What a
 * package provides is recorded in aivory-packages.json, which the extension
 * review (work-extensions.cjs) reads: package extensions load only once the
 * member approves them, like any other extension. Skills and prompt templates
 * load in new tasks through Pi's resource loader.
 */

export const MANIFEST_FILE = 'aivory-packages.json'
const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'package-worker.mjs')
const TIMEOUT_MS = 10 * 60_000
const MAX_OUTPUT = 64_000
const NPM = /^npm:(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._^~<>=*|-]+)?$/
const GIT = /^(?:git:|https:\/\/)[A-Za-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*?(?:\.git)?(?:@[A-Za-z0-9._/-]+)?$/

/** An npm or git package source, checked so it cannot become a command-line flag or a local path. */
export function packageSource(value) {
  const source = typeof value === 'string' ? value.trim() : ''
  if (source.length > 300 || !(NPM.test(source) || GIT.test(source)) || source.includes('..')) {
    throw Object.assign(new Error('Use npm:<package>[@version], git:<host>/<path>[@ref] or an https:// git URL'), { code: 'invalid_input' })
  }
  return source
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null }
}

const count = (value) => (Number.isInteger(value) && value > 0 ? value : 0)

export class WorkPackages {
  #queue = Promise.resolve()

  constructor({ agentDir, execPath = process.execPath, env = () => process.env, timeoutMs = TIMEOUT_MS, worker = WORKER }) {
    this.agentDir = agentDir
    this.execPath = execPath
    this.env = env
    this.timeoutMs = timeoutMs
    this.worker = worker
    /** Operations started and not finished yet, oldest (running) first. */
    this.pending = []
  }

  /** Configured packages with what each provides (as of the last install, update or removal). */
  async list() {
    const settings = await readJson(path.join(this.agentDir, 'settings.json'))
    const manifest = await readJson(path.join(this.agentDir, MANIFEST_FILE))
    const known = new Map((Array.isArray(manifest?.packages) ? manifest.packages : []).map((item) => [item?.source, item]))
    const packages = (Array.isArray(settings?.packages) ? settings.packages : [])
      .map((item) => (typeof item === 'string' ? item : item?.source))
      .filter((source) => typeof source === 'string' && source)
      .map((source) => {
        const item = known.get(source)
        return {
          source, installed: typeof item?.root === 'string',
          extensions: Array.isArray(item?.extensions) ? item.extensions.length : 0,
          skills: count(item?.skills), prompts: count(item?.prompts), themes: count(item?.themes),
        }
      })
    return { packages, busy: this.pending.map((item) => ({ ...item })) }
  }

  install(source) {
    return this.#run('install', packageSource(source))
  }

  update(source) {
    return this.#run('update', source === undefined || source === null ? undefined : packageSource(source))
  }

  remove(source) {
    return this.#run('remove', packageSource(source))
  }

  /** One operation at a time; each waits for the previous one. */
  #run(action, source) {
    const item = { action, source: source ?? null }
    this.pending.push(item)
    const run = this.#queue.then(() => this.#spawn(action, source)).finally(() => {
      this.pending = this.pending.filter((entry) => entry !== item)
    })
    this.#queue = run.catch(() => {})
    return run
  }

  #spawn(action, source) {
    const env = { ...this.env(), ELECTRON_RUN_AS_NODE: '1', PI_CODING_AGENT_DIR: this.agentDir, npm_config_ignore_scripts: 'true' }
    delete env.PI_OFFLINE
    return new Promise((resolve, reject) => {
      const child = spawn(this.execPath, [this.worker, action, this.agentDir, ...(source ? [source] : [])], {
        cwd: this.agentDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      })
      let stdout = ''
      let stderr = ''
      const keep = (current, chunk) => (current + chunk).slice(-MAX_OUTPUT)
      child.stdout.on('data', (chunk) => { stdout = keep(stdout, chunk) })
      child.stderr.on('data', (chunk) => { stderr = keep(stderr, chunk) })
      const timer = setTimeout(() => child.kill(), this.timeoutMs)
      const finish = (error) => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      child.on('error', (error) => finish(Object.assign(new Error(`Could not start the installer: ${error.message}`), { code: 'package_failed' })))
      child.on('close', (code, signal) => {
        const line = stdout.trim().split('\n').at(-1) ?? ''
        let answer = null
        try { answer = JSON.parse(line) } catch { /* no answer */ }
        if (code === 0 && answer?.ok) return finish()
        const reason = answer?.error || (signal ? 'The installer took too long and was stopped' : stderr.trim().split('\n').slice(-3).join('\n')) || `The installer exited with code ${code}`
        finish(Object.assign(new Error(String(reason).slice(0, 2_000)), { code: 'package_failed' }))
      })
    })
  }
}
