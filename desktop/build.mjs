import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { desktopDir, prepareApp } from './prepare.mjs'
import { buildFrontend } from './frontend.mjs'
import { builderArch, prepareSearchTools } from './search-tools.mjs'

const require = createRequire(import.meta.url)

try {
  await buildFrontend()
  const args = process.argv.slice(2)
  const platform = args.includes('--win') ? 'win32' : args.includes('--mac') ? 'darwin'
    : args.includes('--linux') ? 'linux' : process.platform
  const { baseUrl, version } = await prepareApp(undefined, { platform })
  const arch = builderArch(args)
  const searchTools = await prepareSearchTools({
    platform, arch,
    outDir: path.join(desktopDir, 'generated', 'tools', `${platform}-${arch}`),
    cacheDir: path.join(desktopDir, 'generated', 'tool-cache'),
  })
  console.log(`Building Aivory ${version} desktop for ${baseUrl || 'first-launch server setup'}`)
  const child = spawn(process.execPath, [
    require.resolve('electron-builder/cli.js'),
    '--config', path.join(desktopDir, 'electron-builder.cjs'),
    ...args,
    '--publish', 'never',
  ], { cwd: desktopDir, stdio: 'inherit', env: { ...process.env, AIVORY_SEARCH_TOOLS: searchTools } })
  child.on('error', (error) => { console.error(error.message); process.exitCode = 1 })
  child.on('exit', (code, signal) => { process.exitCode = signal ? 1 : code ?? 1 })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
