import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { MemoryCredentialStore } from '../agent/credential-store.mjs'
import { ProviderLoginController } from '../agent/provider-login.mjs'

const oauth = { type: 'oauth', access: 'private', refresh: 'secret', expires: 123 }

test('credential mutations serialize by provider and expose metadata only when listed', async () => {
  const changes = []
  const store = new MemoryCredentialStore((...change) => changes.push(change))
  store.restore([{ providerId: 'codex', credential: oauth }])
  assert.deepEqual(changes, [])
  let release
  const blocked = new Promise((resolve) => { release = resolve })
  const refresh = store.modify('codex', async (current) => {
    assert.equal(current.access, 'private')
    await blocked
    return { ...current, access: 'rotated' }
  })
  const next = store.modify('codex', async (current) => {
    assert.equal(current.access, 'rotated')
    return undefined
  })
  await store.modify('other', async () => ({ type: 'api_key', key: 'other-key' }))
  assert.equal(changes.length, 1, 'a different provider does not wait for refresh')
  release()
  await refresh
  assert.equal((await next).access, 'rotated')
  assert.deepEqual(await store.list(), [{ providerId: 'codex', type: 'oauth' }, { providerId: 'other', type: 'api_key' }])
  await store.delete('codex')
  assert.equal(await store.read('codex'), undefined)
  assert.deepEqual(changes.slice(1), [['codex', { ...oauth, access: 'rotated' }], ['codex', null]])
})

test('Codex chooses browser, emits the authorization and accepts a manual response', async () => {
  const events = []
  const login = new ProviderLoginController((view) => events.push(view))
  const flow = login.start('openai-codex', 'oauth', async ({ prompt, notify }) => {
    assert.equal(await prompt({ type: 'select', options: [{ id: 'browser' }, { id: 'device_code' }] }), 'browser')
    notify({ type: 'auth_url', url: 'https://example.test' })
    assert.equal(await prompt({ type: 'manual_code', message: 'Enter code' }), 'manual')
  })
  await tick()
  assert.equal(events.at(-1).status, 'waiting')
  assert.equal(events.at(-1).authorization.url, 'https://example.test')
  assert.throws(() => login.start('other', 'oauth', async () => {}), { code: 'login_busy' })
  assert.equal(login.respond(flow.id, 'manual'), true)
  await tick()
  assert.equal(events.at(-1).status, 'done')
  assert.equal(events.at(-1).authorization, undefined)
})

test('cancellation rejects a pending secret prompt and ignores its late completion', async () => {
  const events = []
  const login = new ProviderLoginController((view) => events.push(view))
  const flow = login.start('provider', 'oauth', ({ prompt }) => prompt({ type: 'secret', message: 'Enter secret' }))
  await tick()
  assert.equal(events.at(-1).status, 'waiting')
  assert.equal(login.cancel(flow.id), true)
  await tick()
  assert.equal(events.at(-1).status, 'cancelled')
  assert.equal(login.respond(flow.id, 'late-secret'), false)
  assert.equal(login.cancel(flow.id), false)
})
