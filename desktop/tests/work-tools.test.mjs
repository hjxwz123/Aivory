import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkTools } from '../agent/work-tools.mjs'

test('feature sync leaves the old catalog and cached skills intact and relays server tools', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacySkill = path.join(dir, 'skills', 'legacy', 'SKILL.md')
  mkdirSync(path.dirname(legacySkill), { recursive: true })
  writeFileSync(legacySkill, '# Legacy skill')
  writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify({
    skills: [{ id: 'legacy' }], features: { memory: false },
  }))
  const events = []
  const tools = new WorkTools({ dir, emit: (event, data) => events.push({ event, data }), timeoutMs: 200 })
  await tools.load()
  assert.equal(tools.features.memory, false)
  await tools.sync({ skills: [{ id: 'cloud' }], features: { memory: true } })
  assert.ok(existsSync(legacySkill))
  assert.ok(!existsSync(path.join(dir, 'skills', 'cloud')))

  const reloaded = new WorkTools({ dir, emit: () => {} })
  await reloaded.load()
  assert.equal(reloaded.features.memory, true)
  assert.deepEqual(reloaded.definitions('/w'), [])
  assert.deepEqual([...tools.labels().keys()], [])

  const pending = tools.relay('aivory:publish_artifact', { path: 'site' })
  const [{ event, data }] = events.splice(0)
  assert.equal(event, 'tool.call')
  assert.deepEqual(data.arguments, { path: 'site' })
  assert.equal(tools.respond({ requestId: data.requestId, ok: true, output: 'Published', result: { url: 'u' } }), true)
  assert.deepEqual(await pending, { ok: true, output: 'Published', result: { url: 'u' } })
  assert.equal(tools.respond({ requestId: data.requestId, ok: true, output: 'late' }), false)

  const failing = tools.relay('aivory:publish_artifact', {})
  tools.respond({ requestId: events.splice(0)[0].data.requestId, ok: false, error: 'quota exceeded' })
  await assert.rejects(failing, /quota exceeded/)
  await assert.rejects(tools.relay('aivory:publish_artifact', {}), /did not answer in time/)
  const controller = new AbortController()
  const aborted = tools.relay('aivory:publish_artifact', {}, controller.signal)
  controller.abort()
  await assert.rejects(aborted, /cancelled/)
})

test('the compaction limit persists with the features and an invalid one follows the model', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const tools = new WorkTools({ dir, emit: () => {} })
  await tools.load()
  assert.equal(tools.features.compactionLimit, null)
  await tools.sync({ features: { compactionLimit: 128_000 } })
  assert.equal(tools.features.compactionLimit, 128_000)

  const reloaded = new WorkTools({ dir, emit: () => {} })
  await reloaded.load()
  assert.equal(reloaded.features.compactionLimit, 128_000)
  await reloaded.sync({ features: { compactionLimit: 1_000 } })
  assert.equal(reloaded.features.compactionLimit, null)
  await reloaded.sync({ features: {} })
  assert.equal(reloaded.features.compactionLimit, null)
})
