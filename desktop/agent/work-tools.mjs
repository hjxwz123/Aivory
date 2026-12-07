import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { builtinDefinitions, GENERATE_IMAGE_TOOL, PUBLISH_ARTIFACT_TOOL } from './work-builtins.mjs'
import { normalizeCompactionLimit } from './work-compaction.mjs'

const CALL_TIMEOUT_MS = 200_000
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

function normalizeFeatures(features) {
  return {
    artifacts: features?.artifacts === true,
    imageGeneration: features?.imageGeneration === true,
    imageInputs: features?.imageInputs === true,
    memory: features?.memory !== false,
    subagent: features?.subagent !== false,
    todo: features?.todo !== false,
    codemode: features?.codemode !== false,
    guard: features?.guard !== false,
    checkpoints: features?.checkpoints !== false,
    // Tokens; null follows each model's own context window.
    compactionLimit: normalizeCompactionLimit(features?.compactionLimit),
  }
}

/** Built-in feature preferences and the relay for server-backed tools. */
export class WorkTools {
  #features = normalizeFeatures()
  #pending = new Map()
  #writes = Promise.resolve()

  constructor({ dir, emit, timeoutMs = CALL_TIMEOUT_MS }) {
    this.dir = dir
    this.file = path.join(dir, 'features.json')
    this.emit = emit
    this.timeoutMs = timeoutMs
  }

  async load() {
    for (const name of ['features.json', 'catalog.json']) {
      try {
        const saved = JSON.parse(await readFile(path.join(this.dir, name), 'utf8'))
        this.#features = normalizeFeatures(saved?.features)
        break
      } catch { /* The legacy catalog is only a fallback for feature preferences. */ }
    }
  }

  get features() {
    return this.#features
  }

  sync(input) {
    const features = normalizeFeatures(input?.features)
    const write = this.#writes.then(async () => {
      if (JSON.stringify(features) === JSON.stringify(this.#features)) return
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      const temporary = `${this.file}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify({ features }), { mode: 0o600, flag: 'wx' })
        await rename(temporary, this.file)
        this.#features = features
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
    })
    this.#writes = write.catch(() => {})
    return write
  }

  /** Tool definitions for Pi: the server-backed tools (Artifacts, image generation) for the task in `cwd`. */
  definitions(cwd = '') {
    return cwd
      ? builtinDefinitions({ features: this.features, cwd: () => cwd, relay: (name, payload, signal, timeoutMs) => this.relay(name, payload, signal, timeoutMs) })
      : []
  }

  /** Tool name → what the approval card shows. */
  labels() {
    const labels = new Map()
    if (this.features?.artifacts) labels.set(PUBLISH_ARTIFACT_TOOL, 'Publish Artifact')
    if (this.features?.imageGeneration) labels.set(GENERATE_IMAGE_TOOL, 'Generate image')
    return labels
  }

  /**
   * Sends one request to the renderer and resolves with its answer
   * ({ ok, output, result }); a failed answer rejects with its error.
   */
  relay(name, payload, signal, timeoutMs = this.timeoutMs) {
    if (signal?.aborted) return Promise.reject(new Error('The tool call was cancelled.'))
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (error, answer) => {
        if (!this.#pending.delete(requestId)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(answer)
      }
      const onAbort = () => finish(new Error('The tool call was cancelled.'))
      const timer = setTimeout(() => finish(new Error('The connector did not answer in time.')), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(requestId, finish)
      this.emit('tool.call', { requestId, name, arguments: payload ?? {} })
    })
  }

  respond({ requestId, ok, output, error, result }) {
    const finish = this.#pending.get(requestId)
    if (!finish) return false
    if (ok === true) {
      finish(null, { ok: true, output: typeof output === 'string' ? output : '', result: result && typeof result === 'object' ? result : null })
    } else {
      finish(new Error(text(error, 4_000) || 'The connector call failed.'))
    }
    return true
  }
}
