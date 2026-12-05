/**
 * Installs, updates or removes one Pi package, then records what the installed
 * packages contain. Runs as its own short-lived process (work-packages.mjs):
 * the agent host stays offline, while installs need the network. npm runs
 * with install scripts off, so installing a package runs none of its code.
 * Extensions from a package still need the member's approval before a task
 * loads them; its skills and prompt templates apply to new tasks.
 *
 * Usage: package-worker.mjs <install|update|remove|manifest> <agentDir> [source]
 * Prints one JSON line: { ok: true } or { ok: false, error }.
 */
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DefaultPackageManager, SettingsManager } from '@earendil-works/pi-coding-agent'

export const MANIFEST_FILE = 'aivory-packages.json'

const real = (file) => {
  try { return realpathSync(file) } catch { return path.resolve(file) }
}

/** What each configured package provides, from Pi's own resolution. */
export async function packageManifest(manager) {
  const resolved = await manager.resolve()
  const packages = []
  for (const configured of manager.listConfiguredPackages().filter((item) => item.scope === 'user')) {
    const root = configured.installedPath ? real(configured.installedPath) : null
    const fromPackage = (list) => (list ?? []).filter((item) => item.metadata?.source === configured.source && item.enabled !== false).map((item) => real(item.path))
    packages.push({
      source: configured.source,
      root,
      extensions: fromPackage(resolved.extensions),
      skills: fromPackage(resolved.skills).length,
      prompts: fromPackage(resolved.prompts).length,
      themes: fromPackage(resolved.themes).length,
    })
  }
  return { version: 1, packages }
}

async function writeManifest(agentDir, manifest) {
  const file = path.join(agentDir, MANIFEST_FILE)
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, file)
}

async function main() {
  const [action, agentDir, source] = process.argv.slice(2)
  const settingsManager = SettingsManager.create(agentDir, agentDir)
  const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager })
  if (action === 'install') await manager.installAndPersist(source)
  else if (action === 'remove') {
    if (!(await manager.removeAndPersist(source))) throw new Error('The package is not installed')
  } else if (action === 'update') await manager.update(source)
  else if (action !== 'manifest') throw new Error(`Unknown action ${action}`)
  await settingsManager.flush()
  await writeManifest(agentDir, await packageManifest(manager))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Exits once the answer is written: Pi may leave timers behind.
  const answer = (reply, code) => process.stdout.write(`${JSON.stringify(reply)}\n`, () => process.exit(code))
  main().then(
    () => answer({ ok: true }, 0),
    (error) => answer({ ok: false, error: String(error?.message ?? error).slice(0, 2_000) }, 1),
  )
}
