import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Presets: a named model, thinking level, tool permission and standing
 * instructions to start or switch a task with.
 *
 * They live in the agent folder's presets.json, in the format of Pi's preset
 * example (name → { provider, model, thinkingLevel, tools, instructions }),
 * with Aivory's tool permission (`permission`) in place of a tool list; a
 * `tools` list written by hand is kept but not applied. A task records the
 * preset it uses (PRESET_ENTRY) with a copy of its instructions, so editing a
 * preset later changes new tasks only.
 */

export const PRESETS_FILE = 'presets.json'
export const PRESET_ENTRY = 'aivory.preset'
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const PERMISSIONS = ['ask', 'read-only', 'plan', 'full']
const NAME = /^[^\p{Cc}/\\]{1,40}$/u
const MAX_PRESETS = 50
const MAX_INSTRUCTIONS = 20_000

const invalid = (message) => Object.assign(new Error(message), { code: 'invalid_input' })
const optional = (value, max) => (typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined)

export function presetName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!NAME.test(name)) throw invalid('A preset name is 1 to 40 characters, without slashes')
  return name
}

/** A preset as stored; unknown or malformed fields are dropped. */
export function normalizePreset(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const preset = {}
  const provider = optional(raw.provider, 64)
  const model = optional(raw.model, 200)
  if (provider && model) Object.assign(preset, { provider, model })
  if (THINKING.includes(raw.thinkingLevel)) preset.thinkingLevel = raw.thinkingLevel
  if (PERMISSIONS.includes(raw.permission)) preset.permission = raw.permission
  if (typeof raw.instructions === 'string' && raw.instructions.trim()) preset.instructions = raw.instructions.trim().slice(0, MAX_INSTRUCTIONS)
  if (Array.isArray(raw.tools)) preset.tools = raw.tools.filter((tool) => typeof tool === 'string').slice(0, 64)
  return preset
}

/** The preset a task uses: the last one recorded in it (like its tool permission), or null. */
export function taskPreset(manager) {
  const entry = manager.getEntries().findLast((item) => item.type === 'custom' && item.customType === PRESET_ENTRY)
  const data = entry?.data
  if (!data || typeof data.name !== 'string' || !data.name) return null
  return { name: data.name, instructions: typeof data.instructions === 'string' ? data.instructions : '' }
}

export class WorkPresets {
  #queue = Promise.resolve()

  constructor({ agentDir }) {
    this.file = path.join(agentDir, PRESETS_FILE)
  }

  /** name → preset, in file order. */
  async read() {
    let raw
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'))
    } catch {
      return new Map()
    }
    const presets = new Map()
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return presets
    for (const [name, value] of Object.entries(raw)) {
      const preset = normalizePreset(value)
      if (preset && NAME.test(name) && presets.size < MAX_PRESETS) presets.set(name, preset)
    }
    return presets
  }

  async list() {
    return { file: this.file, presets: [...(await this.read())].map(([name, preset]) => ({ name, ...preset })) }
  }

  async get(name) {
    return (await this.read()).get(name) ?? null
  }

  /** Adds or replaces `name` (renaming `previous` when given), keeping the others' order. */
  save(name, input, previous) {
    return this.#update((presets) => {
      const key = presetName(name)
      const preset = normalizePreset(input)
      if (!preset) throw invalid('Expected a preset')
      const old = typeof previous === 'string' ? previous : key
      if (key !== old && presets.has(key)) throw invalid('A preset with this name already exists')
      if (!presets.has(old) && presets.size >= MAX_PRESETS) throw invalid(`At most ${MAX_PRESETS} presets`)
      const tools = presets.get(old)?.tools
      const next = new Map()
      for (const [existing, value] of presets) next.set(existing === old ? key : existing, existing === old ? { ...preset, ...(tools && !preset.tools ? { tools } : {}) } : value)
      if (!next.has(key)) next.set(key, preset)
      return next
    })
  }

  remove(name) {
    return this.#update((presets) => {
      if (!presets.delete(name)) throw Object.assign(new Error('The preset no longer exists'), { code: 'preset_not_found' })
      return presets
    })
  }

  #update(change) {
    const run = this.#queue.then(async () => {
      const next = change(await this.read())
      await mkdir(path.dirname(this.file), { recursive: true })
      const temporary = `${this.file}.${randomUUID()}.tmp`
      await writeFile(temporary, `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`)
      try {
        await rename(temporary, this.file)
      } catch (error) {
        await rm(temporary, { force: true })
        throw error
      }
      return this.list()
    })
    this.#queue = run.catch(() => {})
    return run
  }
}
