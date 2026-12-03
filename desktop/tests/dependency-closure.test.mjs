import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { copyDependencyClosure, dependencyClosure } from '../dependency-closure.mjs'

function pkg(dir, manifest, files = {}) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest))
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content)
}

test('copies a package with hoisted, nested, optional and peer dependencies, and nothing else', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'closure-'))
  const out = mkdtempSync(path.join(tmpdir(), 'closure-out-'))
  try {
    const nm = path.join(root, 'node_modules')
    pkg(path.join(nm, 'app-sdk'), { name: 'app-sdk', dependencies: { shared: '1', inner: '1' }, optionalDependencies: { missing: '1' }, peerDependencies: { peer: '1', absentPeer: '1' } }, { 'index.js': 'sdk' })
    pkg(path.join(nm, 'app-sdk', 'node_modules', 'inner'), { name: 'inner', dependencies: { shared: '1' } }, { 'index.js': 'inner' })
    pkg(path.join(nm, 'shared'), { name: 'shared' }, { 'index.js': 'shared' })
    pkg(path.join(nm, 'peer'), { name: 'peer' })
    pkg(path.join(nm, 'unrelated'), { name: 'unrelated' })
    pkg(path.join(nm, '@scope', 'tool'), { name: '@scope/tool' })

    const copied = await copyDependencyClosure(['app-sdk'], root, out)
    assert.deepEqual(copied.map((dir) => path.relative(root, dir)).sort(), [
      'node_modules/app-sdk', 'node_modules/app-sdk/node_modules/inner', 'node_modules/peer', 'node_modules/shared',
    ].map((item) => item.split('/').join(path.sep)).sort())
    assert.ok(existsSync(path.join(out, 'node_modules', 'app-sdk', 'index.js')))
    assert.ok(existsSync(path.join(out, 'node_modules', 'app-sdk', 'node_modules', 'inner', 'index.js')))
    assert.ok(!existsSync(path.join(out, 'node_modules', 'unrelated')))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})

test('a missing required dependency fails the build instead of shipping a broken app', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'closure-'))
  try {
    pkg(path.join(root, 'node_modules', 'a'), { name: 'a', dependencies: { gone: '1' } })
    await assert.rejects(dependencyClosure(['a'], root), /Missing dependency gone/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
