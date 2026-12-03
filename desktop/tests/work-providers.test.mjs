import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import providerOptions from '../work-providers.cjs'

const { modelOptions, savedModelOptions } = providerOptions
const runtime = { getModel: () => undefined }
const proxy = 'https://model-proxy.example/v1'

test('custom OpenAI reasoning uses the selected levels and preserves disabled models', () => {
  for (const api of ['openai-completions', 'openai-responses']) {
    const model = modelOptions(api, { id: 'custom-model', thinkingLevels: ['off', 'medium', 'xhigh'] }, runtime, proxy)
    assert.deepEqual(getSupportedThinkingLevels(model), ['off', 'medium', 'xhigh'])
    assert.equal(model.thinkingLevelMap.off, 'none')
    assert.equal(model.thinkingLevelMap.medium, 'medium')
    assert.equal(model.thinkingLevelMap.xhigh, 'xhigh')
    assert.deepEqual(getSupportedThinkingLevels(modelOptions(api, { id: 'gpt-5', reasoning: false }, runtime, proxy)), ['off'])
  }
})

test('Claude adaptive effort and DeepSeek proxy aliases use their provider-specific settings', () => {
  const claude = modelOptions('anthropic-messages', { id: 'claude-opus-4-6' }, runtime, proxy)
  assert.equal(claude.compat.forceAdaptiveThinking, true)
  assert.equal(claude.thinkingLevelMap.max, 'max')
  const deepseek = modelOptions('openai-completions', { id: 'hjx/deepseek-flash' }, runtime, proxy)
  assert.equal(deepseek.compat.thinkingFormat, 'deepseek')
  assert.equal(deepseek.compat.requiresReasoningContentOnAssistantMessages, true)
  assert.deepEqual(getSupportedThinkingLevels(deepseek), ['off', 'low', 'high', 'max'])
  assert.equal(deepseek.thinkingLevelMap.max, 'max')
})

test('saved custom model settings keep valid levels, context and explicit opt-out', () => {
  assert.deepEqual(savedModelOptions({ contextWindow: 65536, thinkingLevels: ['high', 'off', 'high', 'unsupported'] }),
    { contextWindow: 65536, thinkingLevels: ['off', 'high'] })
  assert.deepEqual(savedModelOptions({ reasoning: false }), { reasoning: false })
})
