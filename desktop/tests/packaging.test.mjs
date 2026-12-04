import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const agentDir = path.join(desktopDir, 'agent')

// prepare.mjs copies the agent host file by file: a new module missing from
// its list ships a broken work mode, which no other test notices.
test('every module the agent host imports is copied into the app', () => {
  const prepare = readFileSync(path.join(desktopDir, 'prepare.mjs'), 'utf8')
  const listed = new Set([...prepare.matchAll(/'([\w.-]+\.(?:mjs|cjs))'/g)].map((match) => match[1]))
  const seen = new Set()
  const visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = readFileSync(path.join(agentDir, file), 'utf8')
    for (const match of source.matchAll(/(?:from\s+|require\(|import\()\s*['"](\.\.?\/[^'"]+)['"]/g)) {
      const target = path.relative(agentDir, path.resolve(agentDir, path.dirname(file), match[1]))
      if (!target.startsWith('..')) visit(target)
      else assert.ok(listed.has(path.basename(target)), `${file} imports ${match[1]}, which prepare.mjs does not copy`)
    }
  }
  visit('host.mjs')
  for (const file of seen) assert.ok(listed.has(file), `agent/${file} is imported by the host but missing from prepare.mjs`)
  assert.match(prepare, /'agent', 'prompts'/, 'the subagent workflow prompts are copied')
})
