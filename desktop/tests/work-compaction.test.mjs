import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compactionReserve, effectiveCompactionLimit, limitedContextUsage, MIN_COMPACTION_LIMIT, normalizeCompactionLimit,
} from '../agent/work-compaction.mjs'

test('a saved limit is a whole number of tokens within range, else it follows the model', () => {
  assert.equal(normalizeCompactionLimit(128_000), 128_000)
  assert.equal(normalizeCompactionLimit(MIN_COMPACTION_LIMIT), MIN_COMPACTION_LIMIT)
  for (const value of [null, undefined, 0, -1, MIN_COMPACTION_LIMIT - 1, 128_000.5, '128000', Number.NaN, Infinity, 20_000_000]) {
    assert.equal(normalizeCompactionLimit(value), null, String(value))
  }
})

test('the limit applies only below the model window', () => {
  assert.equal(effectiveCompactionLimit(1_000_000, 128_000), 128_000)
  assert.equal(effectiveCompactionLimit(128_000, 128_000), null)
  assert.equal(effectiveCompactionLimit(64_000, 128_000), null)
  assert.equal(effectiveCompactionLimit(0, 128_000), null)
  assert.equal(effectiveCompactionLimit(undefined, 128_000), null)
  assert.equal(effectiveCompactionLimit(1_000_000, null), null)
})

test('the reserve moves the threshold to the limit minus the ordinary reserve', () => {
  const window = 1_000_000
  const reserve = compactionReserve(window, 128_000, 16_384)
  assert.equal(window - reserve, 128_000 - 16_384)
  assert.equal(compactionReserve(window, null, 16_384), 16_384)
  // A smaller model window keeps the ordinary reserve: the limit never raises the threshold.
  assert.equal(compactionReserve(100_000, 128_000, 16_384), 16_384)
})

test('context usage reads against the limit when one applies', () => {
  const usage = { tokens: 32_000, contextWindow: 1_000_000, percent: 3.2 }
  assert.deepEqual(limitedContextUsage(usage, 128_000), { tokens: 32_000, contextWindow: 1_000_000, percent: 25, limit: 128_000 })
  assert.deepEqual(limitedContextUsage(usage, null), { ...usage, limit: null })
  assert.deepEqual(limitedContextUsage({ tokens: null, contextWindow: 1_000_000, percent: null }, 128_000),
    { tokens: null, contextWindow: 1_000_000, percent: null, limit: 128_000 })
  assert.equal(limitedContextUsage(null, 128_000), null)
  assert.equal(limitedContextUsage(undefined, 128_000), null)
})
