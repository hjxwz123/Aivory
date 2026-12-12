import { readFile, writeFile, mkdir, copyFile, chmod, cp, readdir, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import dotenv from 'dotenv'
import { Resvg } from '@resvg/resvg-js'
import { WifiOff, RefreshCw, ExternalLink, ArrowRight, Laptop } from 'lucide'
import policy from './policy.cjs'
import { copyDependencyClosure } from './dependency-closure.mjs'

// Work mode embeds the Pi coding agent SDK in a utility process (agent/host.mjs).
export const AGENT_SDK = '@earendil-works/pi-coding-agent'
const AGENT_AI = '@earendil-works/pi-ai'
const PTY = 'node-pty'

export const desktopDir = fileURLToPath(new URL('.', import.meta.url))
export const appDir = path.join(desktopDir, 'generated', 'app')

export async function prepareApp(outputDir = appDir, { webDir = path.join(desktopDir, '..', 'dist-desktop'), platform = process.platform } = {}) {
  // Process variables take precedence; local overrides take precedence over .env.
  dotenv.config({ path: [path.join(desktopDir, '.env.local'), path.join(desktopDir, '.env')], quiet: true })
  const address = process.env[policy.BASE_URL_ENV]?.trim()
  const baseUrl = address ? policy.normalizeBaseUrl(address) : ''
  const rootPackage = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  await mkdir(path.join(outputDir, 'assets'), { recursive: true })
  for (const file of ['main.cjs', 'policy.cjs', 'locales.cjs', 'connection.cjs',
    'preload.cjs', 'offline-preload.cjs', 'offline.html', 'offline.css', 'offline.js', 'updates.cjs', 'browser-auth.cjs',
    'server-config.cjs', 'server-preload.cjs', 'server.html', 'server.css', 'server.js', 'window-chrome.cjs', 'window-lifecycle.cjs', 'local-web.cjs', 'audio-socket.cjs', 'api-requests.cjs', 'reply-notifications.cjs', 'agent-bridge.cjs', 'shell-env.cjs', 'user-data.cjs', 'work-providers.cjs', 'device-identity.cjs', 'web-preview.cjs']) {
    await copyFile(path.join(desktopDir, file), path.join(outputDir, file))
  }
  await rm(path.join(outputDir, 'agent'), { recursive: true, force: true })
  await mkdir(path.join(outputDir, 'agent'), { recursive: true })
  for (const file of ['host.mjs', 'projection.mjs', 'workspace-git.mjs', 'workspace-files.mjs',
    'terminals.mjs', 'credential-store.mjs', 'provider-login.mjs', 'tool-permissions.mjs', 'session-tree.mjs', 'sdk-identity.mjs', 'work-relay.mjs', 'chromium-fetch.mjs',
    'ask-user.mjs', 'work-tools.mjs', 'work-compaction.mjs', 'work-skills.mjs', 'work-builtins.mjs', 'work-memory.cjs', 'work-extensions.cjs', 'extension-ui.mjs', 'work-subagents.mjs', 'work-guard.mjs', 'work-plan.mjs', 'work-checkpoints.mjs', 'github-issues.mjs', 'work-codemode.mjs', 'work-mcp.mjs', 'work-mcp-auth.mjs', 'work-market.mjs', 'work-registry.mjs', 'work-featured-connectors.mjs', 'work-packages.mjs', 'package-worker.mjs', 'work-presets.mjs', 'work-handoff.mjs']) {
    await copyFile(path.join(desktopDir, 'agent', file), path.join(outputDir, 'agent', file))
  }
  // Subagent workflow prompts (/implement, /scout-and-plan, /implement-and-review).
  await cp(path.join(desktopDir, 'agent', 'prompts'), path.join(outputDir, 'agent', 'prompts'), { recursive: true })
  await cp(path.join(desktopDir, 'agent', 'bundled-skills'), path.join(outputDir, 'agent', 'bundled-skills'), { recursive: true })
  // Installers always carry the frontend. Never fall back to a server website.
  await readFile(path.join(webDir, 'index.html'))
  await rm(path.join(outputDir, 'web'), { recursive: true, force: true })
  await cp(webDir, path.join(outputDir, 'web'), { recursive: true })
  const iconSvg = await readFile(new URL('./assets/icon.svg', import.meta.url))
  await writeFile(path.join(outputDir, 'assets', 'icon.png'), new Resvg(iconSvg).render().asPng())
  const mark = await readFile(new URL('./assets/mark.svg', import.meta.url))
  await writeFile(path.join(outputDir, 'assets', 'trayTemplate.png'), new Resvg(mark, { fitTo: { mode: 'width', value: 22 } }).render().asPng())
  await writeFile(path.join(outputDir, 'assets', 'trayTemplate@2x.png'), new Resvg(mark, { fitTo: { mode: 'width', value: 44 } }).render().asPng())
  await copyFile(new URL('./assets/mark.svg', import.meta.url), path.join(outputDir, 'assets', 'mark.svg'))
  await copyFile(new URL('../src/assets/brand/aivory-wordmark.svg', import.meta.url), path.join(outputDir, 'assets', 'wordmark.svg'))
  await copyFile(new URL('../src/styles/tokens.css', import.meta.url), path.join(outputDir, 'assets', 'tokens.css'))
  for (const [name, nodes] of [['wifi-off', WifiOff], ['refresh-cw', RefreshCw], ['external-link', ExternalLink], ['arrow-right', ArrowRight], ['laptop', Laptop]]) {
    const shapes = nodes.map(([tag, attributes]) => `<${tag} ${Object.entries(attributes)
      .map(([key, value]) => `${key}="${value}"`).join(' ')}/>`).join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>\n`
    await writeFile(path.join(outputDir, 'assets', `${name}.svg`), svg)
  }
  const require = createRequire(import.meta.url)
  const dependencies = {}
  // Rebuilt every time so packages dropped from the closure never linger.
  await rm(path.join(outputDir, 'node_modules'), { recursive: true, force: true })
  for (const name of ['semver', 'ws']) {
    const directory = path.dirname(require.resolve(`${name}/package.json`))
    await cp(directory, path.join(outputDir, 'node_modules', name), { recursive: true })
    dependencies[name] = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')).version
  }
  const agentDependencies = [AGENT_SDK, AGENT_AI, PTY, 'yauzl']
  await copyDependencyClosure(agentDependencies, desktopDir, outputDir)
  for (const name of agentDependencies) {
    dependencies[name] = JSON.parse(await readFile(path.join(outputDir, 'node_modules', name, 'package.json'), 'utf8')).version
  }
  await prunePty(path.join(outputDir, 'node_modules', PTY), platform)
  await rm(path.join(outputDir, 'config.json'), { force: true })
  await writeFile(path.join(outputDir, 'server-origin.cjs'), `module.exports = ${JSON.stringify(baseUrl)}\n`)
  await writeFile(path.join(outputDir, 'package.json'), JSON.stringify({
    name: 'aivory-desktop',
    productName: 'Aivory',
    version: rootPackage.version,
    aivoryBuildId: randomBytes(8).toString('hex'),
    description: 'Aivory desktop client',
    homepage: 'https://github.com/hjxwz123/Aivory',
    author: 'Aivory contributors',
    license: 'Apache-2.0',
    main: 'main.cjs',
    dependencies,
    private: true,
  }, null, 2) + '\n')
  return { baseUrl, version: rootPackage.version }
}

async function prunePty(directory, platform) {
  if (platform === 'win32') {
    await copyFile(path.join(directory, 'deps', 'winpty', 'LICENSE'), path.join(directory, 'LICENSE.winpty'))
  }
  for (const name of ['deps', 'third_party', 'src', 'scripts']) {
    await rm(path.join(directory, name), { recursive: true, force: true })
  }
  const prebuilds = path.join(directory, 'prebuilds')
  for (const entry of await readdir(prebuilds, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })) {
    if (entry.isDirectory() && !entry.name.startsWith(platform + '-')) {
      await rm(path.join(prebuilds, entry.name), { recursive: true, force: true })
    }
  }
  for (const file of await readdir(directory, { recursive: true })) {
    const target = path.join(directory, file)
    if (file.endsWith('.pdb')) await rm(target, { force: true })
    if (platform === 'darwin' && path.basename(file) === 'spawn-helper') await chmod(target, 0o755)
  }
}
