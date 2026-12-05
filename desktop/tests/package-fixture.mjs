import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const workerPath = fileURLToPath(new URL('../agent/package-worker.mjs', import.meta.url))

/** A Pi package as npm would leave it in the agent folder, with one of each resource. */
export function installDemoPackage(agentDir, extensionSource = 'export default function () {}\n') {
  const root = path.join(agentDir, 'npm', 'node_modules', 'pi-demo')
  mkdirSync(path.join(root, 'extensions'), { recursive: true })
  mkdirSync(path.join(root, 'skills', 'release-notes'), { recursive: true })
  mkdirSync(path.join(root, 'prompts'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules', 'dep'), { recursive: true })
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'pi-demo', version: '1.0.0', dependencies: { dep: '1.0.0' },
    pi: { extensions: ['./extensions'], skills: ['./skills'], prompts: ['./prompts'] },
  }))
  writeFileSync(path.join(root, 'extensions', 'greeter.ts'), extensionSource)
  writeFileSync(path.join(root, 'skills', 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes from the git log\n---\nRead the log, group by type.\n')
  writeFileSync(path.join(root, 'prompts', 'changelog.md'), '---\ndescription: Draft a changelog entry\n---\nDraft a changelog entry for $@\n')
  writeFileSync(path.join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1\n')
  writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ packages: ['npm:pi-demo'] }))
  return root
}

/** Records what the installed packages provide, as the worker does after every change (offline: no network needed). */
export async function recordPackages(agentDir) {
  const { stdout } = await promisify(execFile)(process.execPath, ['--max-old-space-size=256', workerPath, 'manifest', agentDir], {
    env: { ...process.env, PI_OFFLINE: '1', PI_CODING_AGENT_DIR: agentDir }, timeout: 60_000,
  })
  assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)), { ok: true })
}

