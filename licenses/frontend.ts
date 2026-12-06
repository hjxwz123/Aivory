import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(path.join(root, 'package.json'))
const mathSource = 'mathml2omml-0.5.0-source.tar.gz'

export function distributionLicenses(desktop: boolean): Plugin {
  const modules = new Set<string>()

  function files() {
    const assets = new Map<string, string | Buffer>()
    const addFile = (name: string, source: string) => assets.set(name, readFileSync(source))
    const addProjectFile = (name: string) => addFile(name, path.join(root, 'licenses', name))
    addFile('Aivory-Apache-2.0.txt', path.join(root, 'LICENSE'))
    addProjectFile('Aurelia-MIT.txt')
    if (desktop) {
      addProjectFile('Pi-MIT.txt')
      addFile('Pi-subagent-NOTICE.txt', path.join(root, 'desktop/agent/prompts/NOTICE'))
      addFile('Lucide-LICENSE.txt', path.join(root, 'desktop/node_modules/lucide/LICENSE'))
    }
    addProjectFile('KaTeX-fonts-OFL.txt')
    addProjectFile('GPL-3.0.txt')
    addProjectFile('entities-BSD-2-Clause.txt')
    addProjectFile(mathSource)
    const converter = require.resolve('mathml2omml')
    const converterRoot = path.resolve(path.dirname(converter), '..')
    const { version } = JSON.parse(readFileSync(path.join(converterRoot, 'package.json'), 'utf8'))
    if (`mathml2omml-${version}-source.tar.gz` !== mathSource) {
      throw new Error('Update the corresponding mathml2omml source archive before building')
    }
    addFile('mathml2omml-LGPL-3.0.txt', path.join(converterRoot, 'LICENSE'))
    addFile('mathml2omml.mjs', converter)
    addFile('index.js.map', converter + '.map')
    const fontPackages = ['fraunces', 'geist', 'geist-mono'].map((name) => `@fontsource-variable/${name}`)
    const directories = new Set([...fontPackages, 'katex', '@mingcute/react', '@tailwindcss/browser'].map((name) =>
      path.join(root, 'node_modules', name),
    ))
    for (const id of modules) {
      if (!path.isAbsolute(id)) continue
      const parts = id.split(path.sep)
      const index = parts.lastIndexOf('node_modules')
      if (index < 0 || !parts[index + 1] || parts[index + 1].startsWith('.')) continue
      const end = index + (parts[index + 1].startsWith('@') ? 3 : 2)
      directories.add(parts.slice(0, end).join(path.sep))
    }
    const entries: string[] = []
    for (const dir of [...directories].sort()) {
      const manifest = path.join(dir, 'package.json')
      if (!existsSync(manifest)) continue
      const { name, version, license } = JSON.parse(readFileSync(manifest, 'utf8'))
      if (!name || !version) continue
      const prefix = `${name.replace(/[^a-zA-Z0-9_.-]/g, '_')}-${version}`
      const notices = readdirSync(dir).filter((file) => /^(?:licen[sc]e|notice|copying|ofl)(?:[._-].+)?$/i.test(file))
      for (const notice of notices) {
        const file = path.join(dir, notice)
        if (statSync(file).isFile()) addFile(`${prefix}-${notice}.txt`, file)
      }
      entries.push(`${name}@${version} — ${license || 'see accompanying notices'}`)
    }
    const escape = (text: string) => text.replace(/[&<>"']/g, (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
    )
    assets.set('notices.html', `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Aivory · Third-party licenses</title>
<style>body{color-scheme:light dark;font:1rem/1.6 system-ui;margin:2rem auto;max-width:54rem;padding:0 1rem;overflow-wrap:anywhere}ul{padding-inline-start:1.5rem}</style>
<h1>Third-party licenses / 第三方许可</h1>
<p>Aivory uses the Apache License 2.0. The original Aurelia MIT notice is retained for earlier code. Distributed third-party components retain their own terms.</p>
${desktop ? '<p>Work mode includes the Pi SDK and prompts from Pi’s subagent examples.</p><p>Electron and Chromium notices are also in the installed app’s Electron and Chromium license files.</p>' : ''}
<p>KaTeX code uses MIT. Its font files and the Fraunces, Geist and Geist Mono font files use SIL OFL 1.1.</p>
<p>GSAP and @gsap/react are subject to the <a href="https://gsap.com/standard-license/">GSAP Standard License</a>.</p>
<p>Aivory uses mathml2omml for Word equation export under the GNU LGPL 3.0 or later. The module can be replaced with a compatible ES module exporting <code>mml2omml(string): string</code>. The corresponding source is included below. Modification and reverse engineering for debugging changes to this library are allowed under the LGPL. See the <a href="https://github.com/hjxwz123/Aivory/tree/main/licenses">source and replacement instructions</a>.</p>
<ul>${[...assets.keys()].filter((file) => !file.endsWith('.mjs') && !file.endsWith('.map')).sort().map((file) => `<li><a href="${encodeURIComponent(file)}">${escape(file)}</a></li>`).join('')}</ul>
<details><summary>Bundled frontend packages</summary><ul>${entries.map((entry) => `<li>${escape(entry)}</li>`).join('')}</ul></details>
</html>`)
    return assets
  }

  return {
    name: 'aivory-distribution-licenses',
    configureServer(server) {
      let notices: ReturnType<typeof files> | undefined
      server.middlewares.use('/licenses', (request, response, next) => {
        const name = (request.url ?? '').split('?')[0].slice(1) || 'notices.html'
        const asset = (notices ??= files()).get(name)
        if (asset === undefined) return next()
        response.setHeader('Content-Type', name.endsWith('.html') ? 'text/html; charset=utf-8' :
          name.endsWith('.txt') ? 'text/plain; charset=utf-8' :
          name.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : 'application/octet-stream')
        response.end(asset)
      })
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') for (const id of Object.keys(output.modules)) modules.add(id)
      }
      for (const [name, source] of files()) this.emitFile({ type: 'asset', fileName: `licenses/${name}`, source })
    },
  }
}
