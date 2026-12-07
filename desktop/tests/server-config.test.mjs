import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accessSync, constants, existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import settings from '../server-config.cjs'
import { prepareApp } from '../prepare.mjs'

const require = createRequire(import.meta.url)

function directory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-server-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a generic package reuses its saved server', (t) => {
  const dir = directory(t)
  assert.equal(settings.resolveServerConfig(dir, ''), undefined)
  assert.equal(settings.saveServerConfig(dir, 'https://my-chat.example/'), 'https://my-chat.example/')
  assert.equal(settings.resolveServerConfig(dir, ''), 'https://my-chat.example/')
})

test('local use is remembered until a server is saved', (t) => {
  const dir = directory(t)
  assert.equal(settings.readLocalChoice(dir), false)
  settings.saveLocalChoice(dir)
  assert.equal(settings.readLocalChoice(dir), true)
  assert.equal(settings.resolveServerConfig(dir, ''), undefined)
  settings.saveServerConfig(dir, 'https://my-chat.example/')
  assert.equal(settings.readLocalChoice(dir), false)
  assert.equal(settings.resolveServerConfig(dir, ''), 'https://my-chat.example/')
})

test('an embedded server takes precedence without writing profile settings', (t) => {
  const dir = directory(t)
  const file = path.join(dir, 'server.json')
  const embedded = ' https://fixed.example '
  assert.equal(settings.resolveServerConfig(dir, embedded), 'https://fixed.example/')
  assert.equal(existsSync(file), false)
  const saved = 'https://my-chat.example/'
  settings.saveServerConfig(dir, saved)
  assert.equal(settings.resolveServerConfig(dir, embedded), 'https://fixed.example/')
  assert.equal(settings.resolveServerConfig(dir, undefined), saved)
})

test('corrupt settings can be repaired and an invalid save cannot overwrite a valid server', (t) => {
  const dir = directory(t)
  writeFileSync(path.join(dir, 'server.json'), '{corrupt')
  assert.equal(settings.resolveServerConfig(dir, ''), undefined)
  settings.saveServerConfig(dir, 'http://localhost:5173')
  for (const address of ['', 'https://user:pass@example.com', 'https://example.com/api', 'file:///tmp/server']) {
    assert.throws(() => settings.saveServerConfig(dir, address))
  }
  assert.equal(settings.readServerConfig(dir), 'http://localhost:5173/')
})

test('desktop identity is added once while preserving browser and OS information', () => {
  const ua = 'Mozilla/5.0 (Macintosh) Chrome/150.0.0.0'
  assert.equal(settings.desktopUserAgent(ua, '2.5.2'), `${ua} AivoryDesktop/2.5.2`)
  assert.equal(settings.desktopUserAgent(`${ua} AivoryDesktop/2.5.1`, '2.5.2'), `${ua} AivoryDesktop/2.5.2`)
})

test('empty build URL prepares a generic app with local setup and retina tray assets', async (t) => {
  const dir = directory(t)
  const previous = process.env.AIVORY_DESKTOP_BASE_URL
  process.env.AIVORY_DESKTOP_BASE_URL = ''
  t.after(() => {
    if (previous === undefined) delete process.env.AIVORY_DESKTOP_BASE_URL
    else process.env.AIVORY_DESKTOP_BASE_URL = previous
  })
  const webDir = directory(t)
  writeFileSync(path.join(webDir, 'index.html'), '<html>Bundled frontend</html>')
  assert.equal((await prepareApp(dir, { webDir, platform: 'darwin' })).baseUrl, '')
  assert.equal(require(path.join(dir, 'server-origin.cjs')), '')
  for (const file of ['server.html', 'server-preload.cjs', 'server-config.cjs', 'web/index.html', 'local-web.cjs', 'audio-socket.cjs', 'node_modules/ws/index.js', 'assets/trayTemplate.png', 'assets/trayTemplate@2x.png']) {
    assert.ok(readFileSync(path.join(dir, file)).length)
  }
  const pty = path.join(dir, 'node_modules', 'node-pty')
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  assert.equal(pkg.dependencies['node-pty'], '1.1.0')
  for (const file of ['shell-env.cjs', 'agent/workspace-files.mjs', 'agent/workspace-git.mjs', 'agent/terminals.mjs',
    'agent/credential-store.mjs', 'agent/provider-login.mjs', 'agent/tool-permissions.mjs', 'agent/session-tree.mjs', 'user-data.cjs']) assert.ok(existsSync(path.join(dir, file)))
  const profile = directory(t)
  const { installBundledSkills } = await import(pathToFileURL(path.join(dir, 'user-data.cjs')).href)
  await installBundledSkills(profile)
  for (const name of ['find-skills', 'skill-creator', 'frontend-design']) {
    const bundled = path.join(dir, 'agent', 'bundled-skills', name, 'SKILL.md')
    const installed = path.join(profile, 'agent', 'work-skills', name, 'SKILL.md')
    assert.deepEqual(readFileSync(installed), readFileSync(bundled))
    const metadata = readFileSync(path.join(path.dirname(installed), '.aivory-skill.json'), 'utf8')
    assert.equal(metadata, readFileSync(path.join(path.dirname(bundled), '.aivory-skill.json'), 'utf8'))
    const { logo, descriptions } = JSON.parse(metadata)
    assert.match(logo, /^data:image\/png;base64,iVBORw0KGgo/)
    assert.ok(descriptions.zh && descriptions['zh-Hant'] && descriptions.en && descriptions.ja && descriptions.fr)
  }
  for (const file of ['src', 'scripts', 'deps', 'third_party', 'prebuilds/win32-x64']) assert.equal(existsSync(path.join(pty, file)), false)
  const helper = path.join(pty, 'prebuilds', 'darwin-arm64', 'spawn-helper')
  if (existsSync(helper) && process.platform !== 'win32') accessSync(helper, constants.X_OK)
})

test('preparation embeds a fixed server in code and removes any previous config file', async (t) => {
  const dir = directory(t)
  const webDir = directory(t)
  const previous = process.env.AIVORY_DESKTOP_BASE_URL
  process.env.AIVORY_DESKTOP_BASE_URL = ' https://fixed.example '
  t.after(() => {
    if (previous === undefined) delete process.env.AIVORY_DESKTOP_BASE_URL
    else process.env.AIVORY_DESKTOP_BASE_URL = previous
  })
  writeFileSync(path.join(webDir, 'index.html'), '<html>Bundled frontend</html>')
  const oldConfig = path.join(dir, 'config.json')
  writeFileSync(oldConfig, '{"baseUrl":"https://old.example/"}')

  assert.equal((await prepareApp(dir, { webDir })).baseUrl, 'https://fixed.example/')
  assert.equal(require(path.join(dir, 'server-origin.cjs')), 'https://fixed.example/')
  assert.equal(existsSync(oldConfig), false)
})
