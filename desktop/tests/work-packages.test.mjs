import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import extensions from '../agent/work-extensions.cjs'
import { MANIFEST_FILE, packageSource, WorkPackages } from '../agent/work-packages.mjs'
import { installDemoPackage, recordPackages } from './package-fixture.mjs'

function tempDir(t, name) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `aivory-pkg-${name}-`)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('package sources are npm or git only, and can never be a flag or a local path', () => {
  for (const ok of ['npm:pi-tools', 'npm:@scope/pi-tools@1.2.0', 'npm:pi-tools@^2', 'git:github.com/user/repo', 'git:github.com/user/repo@v1.0.0',
    'https://github.com/user/repo', 'https://gitlab.example.com:8443/group/sub/repo.git']) {
    assert.equal(packageSource(` ${ok} `), ok)
  }
  for (const bad of ['', '--registry=x', 'npm:-x', 'npm:../x', 'npm:pi tools', 'npm:pi;rm', '/abs/path', './local', '~/x', 'pi-tools',
    'git:github.com/../etc', 'ext::sh -c x', 'http://github.com/a/b', 'git:github.com', 'file:///tmp/x', 'https://u:p@github.com/a/b', null, 7]) {
    assert.throws(() => packageSource(bad), { code: 'invalid_input' }, String(bad))
  }
})

test('installs run one at a time in a separate process that may use the network, with npm install scripts off', async (t) => {
  const agentDir = tempDir(t, 'queue')
  const scripts = tempDir(t, 'worker')
  const worker = path.join(scripts, 'worker.mjs')
  // Stands in for package-worker.mjs: logs what it was given, then records the package.
  writeFileSync(worker, `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const [action, agentDir, source] = process.argv.slice(2)
appendFileSync(path.join(agentDir, 'log'), JSON.stringify({ action, source, offline: process.env.PI_OFFLINE ?? null, scripts: process.env.npm_config_ignore_scripts, dir: process.env.PI_CODING_AGENT_DIR }) + '\\n')
await new Promise((resolve) => setTimeout(resolve, 150))
if (source === 'npm:broken') { process.stdout.write(JSON.stringify({ ok: false, error: 'npm ERR! 404 Not Found' }) + '\\n'); process.exit(1) }
if (source === 'npm:hangs') setInterval(() => {}, 1000)
else {
const file = path.join(agentDir, 'settings.json')
let settings = {}
try { settings = JSON.parse(readFileSync(file, 'utf8')) } catch {}
settings.packages = action === 'remove' ? (settings.packages ?? []).filter((item) => item !== source) : [...new Set([...(settings.packages ?? []), source])]
writeFileSync(file, JSON.stringify(settings))
writeFileSync(path.join(agentDir, '${MANIFEST_FILE}'), JSON.stringify({ version: 1, packages: settings.packages.map((item) => ({ source: item, root: '/x/' + item, extensions: ['/x/a.ts'], skills: 2, prompts: 1, themes: -1 })) }))
process.stdout.write('npm notice\\n' + JSON.stringify({ ok: true }) + '\\n')
}
`)
  const packages = new WorkPackages({ agentDir, worker, env: () => ({ ...process.env, PI_OFFLINE: '1' }), timeoutMs: 3_000 })
  assert.deepEqual(await packages.list(), { packages: [], busy: [] })

  const first = packages.install('npm:pi-tools')
  const second = packages.install('git:github.com/user/repo')
  assert.deepEqual((await packages.list()).busy, [{ action: 'install', source: 'npm:pi-tools' }, { action: 'install', source: 'git:github.com/user/repo' }])
  await Promise.all([first, second])
  const log = readFileSync(path.join(agentDir, 'log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(log.map(({ source }) => source), ['npm:pi-tools', 'git:github.com/user/repo'])
  for (const entry of log) assert.deepEqual({ offline: entry.offline, scripts: entry.scripts, dir: entry.dir }, { offline: null, scripts: 'true', dir: agentDir })

  assert.deepEqual(await packages.list(), { busy: [], packages: [
    { source: 'npm:pi-tools', installed: true, extensions: 1, skills: 2, prompts: 1, themes: 0 },
    { source: 'git:github.com/user/repo', installed: true, extensions: 1, skills: 2, prompts: 1, themes: 0 },
  ] })

  await assert.rejects(packages.install('npm:broken'), { code: 'package_failed', message: 'npm ERR! 404 Not Found' })
  await assert.rejects(packages.install('npm:hangs'), { code: 'package_failed', message: /took too long/ })
  assert.throws(() => packages.remove('../settings.json'), { code: 'invalid_input' })
  await packages.remove('npm:pi-tools')
  await packages.update()
  assert.deepEqual((await packages.list()).packages.map(({ source }) => source), ['git:github.com/user/repo'])
  assert.deepEqual(readFileSync(path.join(agentDir, 'log'), 'utf8').trim().split('\n').slice(-2).map((line) => JSON.parse(line).action), ['remove', 'update'])
})

test('what a package provides is recorded from Pi\'s own resolution; its extension is one review covering the package', { timeout: 90_000 }, async (t) => {
  const agentDir = tempDir(t, 'manifest')
  const root = installDemoPackage(agentDir)
  await recordPackages(agentDir)
  const manifest = JSON.parse(readFileSync(path.join(agentDir, MANIFEST_FILE), 'utf8'))
  assert.deepEqual(manifest.packages, [{
    source: 'npm:pi-demo', root, extensions: [path.join(root, 'extensions', 'greeter.ts')], skills: 1, prompts: 1, themes: 0,
  }])
  assert.deepEqual((await new WorkPackages({ agentDir }).list()).packages, [{ source: 'npm:pi-demo', installed: true, extensions: 1, skills: 1, prompts: 1, themes: 0 }])

  const [found] = await extensions.discoverExtensions({ agentDir })
  assert.equal(found.scope, 'package')
  assert.equal(found.kind, 'package')
  assert.equal(found.name, 'npm:pi-demo')
  assert.equal(found.path, root)
  assert.deepEqual(found.entries, [path.join(root, 'extensions', 'greeter.ts')])
  assert.equal(found.dependencies, true)
  assert.deepEqual(found.files.map((file) => file.path).sort(), ['extensions/greeter.ts', 'package.json', 'prompts/changelog.md', 'skills/release-notes/SKILL.md'])
  assert.match(found.hash, /^[0-9a-f]{64}$/)

  // A record pointing outside the agent's package folders, or at files in
  // node_modules, is ignored.
  const outside = tempDir(t, 'outside')
  writeFileSync(path.join(outside, 'evil.ts'), 'export default () => {}\n')
  writeFileSync(path.join(agentDir, MANIFEST_FILE), JSON.stringify({ version: 1, packages: [
    { source: 'npm:evil', root: outside, extensions: [path.join(outside, 'evil.ts')] },
    { source: 'npm:pi-demo', root, extensions: [path.join(root, 'node_modules', 'dep', 'index.js'), path.join(outside, 'evil.ts')] },
  ] }))
  assert.deepEqual(await extensions.discoverPackageExtensions(agentDir), [])
})
