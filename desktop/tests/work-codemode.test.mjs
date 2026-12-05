import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codemodeFactories, declaredTools, scriptSummary } from '../agent/work-codemode.mjs'
import { nestedCallsView, toolSummary } from '../agent/projection.mjs'

const tools = (entries) => entries.map(([name, exposure]) => ({ name, exposure }))

test('direct tools are declared, findable ones only once loaded, and tool search only when there is something to find', () => {
  const all = tools([
    ['read', 'direct'], ['write', 'direct'], ['codemode', 'model-only'], ['tool_search', 'model-only'],
    ['mcp__docs__search', 'deferred'], ['mcp__docs__fetch', 'codemode'], ['mcp__docs__delete', 'hidden'],
  ])
  const allowed = ['read', 'write', 'codemode', 'tool_search', 'mcp__docs__search', 'mcp__docs__fetch', 'mcp__docs__delete', 'missing']
  assert.deepEqual(declaredTools(all, [], allowed), ['read', 'write', 'codemode', 'tool_search'])
  // Loaded by tool_search: stays declared while the mode allows it.
  assert.deepEqual(declaredTools(all, ['read', 'mcp__docs__search'], allowed), ['read', 'write', 'codemode', 'tool_search', 'mcp__docs__search'])
  // Read-only mode leaves it out even though it was loaded.
  assert.deepEqual(declaredTools(all, ['mcp__docs__search'], ['read', 'codemode']), ['read', 'codemode'])
  // Nothing findable: no tool search, even if it was active.
  assert.deepEqual(declaredTools(tools([['read', 'direct'], ['tool_search', 'model-only']]), ['tool_search'], ['read', 'tool_search']), ['read'])
})

test('both extensions are registered when the SDK has them, and scripts get no models global', () => {
  const calls = []
  const sdk = {
    createCodemodeExtension: (options) => { calls.push(['codemode', options]); return 'codemode-factory' },
    createToolSearchExtension: () => { calls.push(['tool_search']); return 'search-factory' },
  }
  assert.deepEqual(codemodeFactories(sdk), ['codemode-factory', 'search-factory'])
  assert.deepEqual(calls, [['codemode', { mode: 'on', models: false }], ['tool_search']])
  assert.deepEqual(codemodeFactories({}), [])
})

test('a script is summarized by its first statement, and its calls by name and status', () => {
  assert.equal(scriptSummary('// @options: {"timeout_ms": 1000}\n\n/* note */\nconst a = await tools.read({ path: "x" })\nreturn a'), 'const a = await tools.read({ path: "x" })')
  assert.equal(scriptSummary(42), '')
  assert.equal(toolSummary({ code: 'return 1' }), 'return 1')
  assert.deepEqual(nestedCallsView(undefined), {})
  assert.deepEqual(nestedCallsView({ calls: [
    { id: 'c/1', name: 'read', arguments: { path: 'a.txt' }, status: 'ok', durationMs: 4 },
    { id: 'c/2', name: 'bash', argumentsBytes: 90_000, status: 'error', error: 'Tool execution was not approved.' },
    { id: 'c/3', name: 'grep', status: 'unfinished' },
  ], complete: false }), {
    calls: [
      { id: 'c/1', toolName: 'read', status: 'done', summary: 'a.txt' },
      { id: 'c/2', toolName: 'bash', status: 'error', summary: '', error: 'Tool execution was not approved.' },
      { id: 'c/3', toolName: 'grep', status: 'running', summary: '' },
    ],
    callsIncomplete: true,
  })
})
