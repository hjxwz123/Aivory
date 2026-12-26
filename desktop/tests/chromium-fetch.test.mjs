import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromiumFetch, useChromiumNetwork } from '../agent/chromium-fetch.mjs'

function recorder() {
  const calls = { net: [], node: [] }
  const net = async (url, options) => { calls.net.push({ url, options }); return new Response('net') }
  const node = async (input, init) => { calls.node.push({ input, init }); return new Response('node') }
  return { calls, net, node }
}

test('http requests go through Chromium without the headers it sets itself', async () => {
  const { calls, net, node } = recorder()
  const fetch = chromiumFetch(net, node)
  const signal = new AbortController().signal
  const reply = await fetch(new URL('https://aivory.chat/v1/chat/completions'), {
    method: 'POST', body: '{"a":1}', signal, dispatcher: {},
    headers: { authorization: 'Bearer k', 'content-type': 'application/json', 'content-length': '7', host: 'x', connection: 'keep-alive' },
  })
  assert.equal(await reply.text(), 'net')
  assert.equal(calls.node.length, 0)
  const [{ url, options }] = calls.net
  assert.equal(url, 'https://aivory.chat/v1/chat/completions')
  assert.equal(options.method, 'POST')
  assert.equal(options.body, '{"a":1}')
  assert.equal(options.signal, signal)
  assert.equal('dispatcher' in options, false)
  assert.deepEqual([...options.headers.keys()].sort(), ['authorization', 'content-type'])
})

test('a bodiless Request keeps its method, headers and signal', async () => {
  const { calls, net, node } = recorder()
  const controller = new AbortController()
  await chromiumFetch(net, node)(new Request('http://127.0.0.1:9/mcp', { method: 'DELETE', headers: { 'mcp-session-id': 's1' }, signal: controller.signal }))
  const [{ url, options }] = calls.net
  assert.equal(url, 'http://127.0.0.1:9/mcp')
  assert.equal(options.method, 'DELETE')
  assert.equal(options.headers.get('mcp-session-id'), 's1')
  assert.equal(options.signal.aborted, false)
  controller.abort()
  assert.equal(options.signal.aborted, true)
})

test('other schemes, streamed uploads and Requests with bodies stay on Node fetch', async () => {
  const { calls, net, node } = recorder()
  const fetch = chromiumFetch(net, node)
  await fetch('data:text/plain,hi')
  await fetch('https://example.com/upload', { method: 'POST', body: new ReadableStream(), duplex: 'half' })
  await fetch(new Request('https://example.com/x', { method: 'POST', body: 'payload' }))
  assert.equal(calls.net.length, 0)
  assert.equal(calls.node.length, 3)
})

test('a request Chromium refuses before sending goes through Node; network failures and cancellations do not', async () => {
  const node = []
  const nodeFetch = async (input) => { node.push(String(input)); return new Response('node') }
  const fallbacks = []
  const refusing = chromiumFetch(async () => { throw new TypeError('Unsupported option') }, nodeFetch, { onFallback: (error) => fallbacks.push(error.message) })
  assert.equal(await (await refusing('https://example.com/a')).text(), 'node')
  assert.deepEqual(fallbacks, ['Unsupported option'])

  const offline = chromiumFetch(async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED') }, nodeFetch)
  await assert.rejects(offline('https://example.com/b'), /ERR_INTERNET_DISCONNECTED/)
  const controller = new AbortController()
  controller.abort()
  const cancelled = chromiumFetch(async () => { throw new DOMException('aborted', 'AbortError') }, nodeFetch)
  await assert.rejects(cancelled('https://example.com/c', { signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(node, ['https://example.com/a'], 'a request that may have been sent is never sent twice')
})

test('a signed Work request never falls back after Chromium was called', async () => {
  const { calls, node } = recorder()
  const unavailable = new TypeError('fetch failed after dispatch')
  let attempts = 0
  const fetch = chromiumFetch(async () => { attempts++; throw unavailable }, node)
  await assert.rejects(fetch('https://example.com/api/work/v1/responses', {
    method: 'POST', body: '{}', headers: { 'X-Aivory-Work-Proof': 'test-proof' },
  }), (error) => error === unavailable)
  assert.equal(attempts, 1)
  assert.equal(calls.node.length, 0)
})

test('only an Electron utility process switches the global fetch', () => {
  const before = globalThis.fetch
  assert.equal(useChromiumNetwork({ env: {}, versions: { node: '24' }, parentPort: {} }), false)
  assert.equal(useChromiumNetwork({ env: {}, versions: { electron: '44' }, parentPort: undefined }), false)
  assert.equal(useChromiumNetwork({ env: { AIVORY_NODE_FETCH: '1' }, versions: { electron: '44' }, parentPort: {} }), false)
  // Plain Node has no electron module to load.
  assert.equal(useChromiumNetwork({ env: {}, versions: { electron: '44' }, parentPort: {} }), false)
  assert.equal(globalThis.fetch, before)
})
