import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEATURED_CONNECTORS } from '../agent/work-featured-connectors.mjs'
import { McpRegistry, registryItem, remoteConfig, remoteFields, suggestedName } from '../agent/work-registry.mjs'

const active = { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } }
const entry = (server, meta = active) => ({ server, _meta: meta })
const notion = entry({
  name: 'com.notion/mcp', description: 'Search and update your Notion workspace.', version: '1.2.0',
  remotes: [{ type: 'sse', url: 'https://mcp.notion.com/sse' }, { type: 'streamable-http', url: 'https://mcp.notion.com/mcp' }],
})
const keyed = entry({
  name: 'com.logokit/brand-data', title: 'LogoKit', description: 'Brand logos.', websiteUrl: 'https://logokit.com',
  icons: [{ src: 'http://insecure.example/icon.png' }, { src: 'https://logokit.com/icon.png' }],
  remotes: [{ type: 'streamable-http', url: 'https://mcp.logokit.com/mcp', headers: [{ name: 'Authorization', description: 'Bearer sk_…', isRequired: true, isSecret: true }] }],
})
const templated = entry({
  name: 'io.github.someone/weather',
  remotes: [{
    type: 'streamable-http', url: 'https://{region}.weather.example/mcp',
    variables: { region: { description: 'Region', default: 'eu', isRequired: true } },
    headers: [
      { name: 'X-Api-Key', value: '{api_key}', isRequired: true, variables: { api_key: { description: 'Key', isSecret: true } } },
      { name: 'X-Units', description: 'Optional units' },
    ],
  }],
})

test('every connector with a streamable HTTP address is listed; local packages, legacy SSE and removed entries are not', () => {
  const item = registryItem(notion)
  assert.equal(item.name, 'Notion', 'a generic last part is named after the publisher')
  assert.equal(item.author, 'notion.com')
  assert.equal(item.verified, true, 'the verified domain serves the connector itself')
  assert.equal(item.url, 'https://mcp.notion.com')
  assert.equal(item.needsValues, false)
  assert.equal(item.source, 'registry')

  const logokit = registryItem(keyed)
  assert.equal(logokit.name, 'LogoKit')
  assert.equal(logokit.logo, 'https://logokit.com/icon.png', 'only https icons')
  assert.equal(logokit.needsValues, true)

  const weather = registryItem(templated)
  assert.equal(weather.author, 'someone')
  assert.equal(weather.verified, false)
  assert.equal(weather.name, 'Weather')

  assert.equal(registryItem(entry({ name: 'com.x/local', packages: [{ registryType: 'npm', identifier: 'x' }] })), null)
  assert.equal(registryItem(entry({ name: 'com.x/old', remotes: [{ type: 'sse', url: 'https://x.com/sse' }] })), null)
  assert.equal(registryItem(entry({ name: 'com.x/plain', remotes: [{ type: 'streamable-http', url: 'http://x.com/mcp' }] })), null)
  assert.equal(registryItem(entry({ name: 'com.x/unknown', remotes: [{ type: 'streamable-http', url: 'https://x.com/{tenant}/mcp' }] })), null)
  assert.equal(registryItem(entry(notion.server, { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } })), null)
  assert.equal(registryItem(entry({ ...notion.server, name: '../../etc' })), null)
})

test('values a connector asks for become fields, and its address and headers are filled with them', () => {
  const remote = { url: templated.server.remotes[0].url, variables: templated.server.remotes[0].variables, headers: templated.server.remotes[0].headers }
  assert.deepEqual(remoteFields(remote).map(({ key, required, secret, value }) => ({ key, required, secret, value })), [
    { key: 'region', required: true, secret: false, value: 'eu' },
    { key: 'api_key', required: true, secret: true, value: '' },
    { key: 'X_Units', required: false, secret: false, value: '' },
  ])
  assert.throws(() => remoteConfig(remote, {}), { code: 'values_required', message: /api_key/ })
  assert.deepEqual(remoteConfig(remote, { api_key: 'k-1' }), { url: 'https://eu.weather.example/mcp', headers: { 'X-Api-Key': 'k-1' } })
  assert.deepEqual(remoteConfig(remote, { api_key: 'k-1', region: 'us', X_Units: 'metric' }),
    { url: 'https://us.weather.example/mcp', headers: { 'X-Api-Key': 'k-1', 'X-Units': 'metric' } })
  assert.throws(() => remoteConfig(remote, { api_key: 'a\nb' }), { code: 'invalid_input' })
  assert.deepEqual(remoteConfig({ url: 'https://mcp.notion.com/mcp', variables: {}, headers: [] }), { url: 'https://mcp.notion.com/mcp' })
})

test('names for mcp.json come from the registry name and never clash', () => {
  assert.equal(suggestedName('com.notion/mcp'), 'notion')
  assert.equal(suggestedName('com.figma.mcp/mcp'), 'figma')
  assert.equal(suggestedName('com.logokit/brand-data'), 'brand-data')
  assert.equal(suggestedName('io.github.someone/remote'), 'someone')
  assert.equal(suggestedName('com.notion/mcp', new Set(['notion', 'notion-2'])), 'notion-3')
})

test('a page reads on until it has enough connectors, follows the cursor, and searches', async () => {
  const calls = []
  const pages = {
    '': { servers: [notion, entry({ name: 'com.x/local', packages: [{}] })], metadata: { nextCursor: 'c1' } },
    c1: { servers: [keyed], metadata: { nextCursor: 'c2' } },
    c2: { servers: [templated], metadata: {} },
  }
  const fetch = async (url) => {
    const parsed = new URL(url)
    calls.push(Object.fromEntries(parsed.searchParams))
    if (parsed.pathname.endsWith('/versions/latest')) {
      return new Response(JSON.stringify(decodeURIComponent(parsed.pathname).includes('com.notion/mcp') ? notion : {}), { status: decodeURIComponent(parsed.pathname).includes('com.notion/mcp') ? 200 : 404 })
    }
    return new Response(JSON.stringify(pages[parsed.searchParams.get('cursor') ?? '']))
  }
  const registry = new McpRegistry({ fetch, baseUrl: 'https://registry.test/v0.1', featured: [] })
  const first = await registry.list({})
  assert.deepEqual(first.items.map((item) => item.id), ['com.notion/mcp', 'com.logokit/brand-data', 'io.github.someone/weather'])
  assert.equal(first.more, false)
  assert.deepEqual(calls.map((call) => call.cursor ?? ''), ['', 'c1', 'c2'])
  assert.ok(calls.every((call) => call.version === 'latest' && call.limit === '100'))

  calls.length = 0
  await registry.list({ search: ' notion ', cursor: 'c2' })
  assert.deepEqual(calls[0], { limit: '100', version: 'latest', search: 'notion', cursor: 'c2' })

  // A gateway's copy is listed after the service's own connector.
  const gateway = entry({ name: 'ai.gateway/notion', remotes: [{ type: 'streamable-http', url: 'https://server.gateway.ai/notion/mcp' }] })
  const searching = new McpRegistry({ featured: [], fetch: async () => new Response(JSON.stringify({ servers: [gateway, keyed, notion], metadata: {} })) })
  assert.deepEqual((await searching.list({ search: 'Notion' })).items.map((item) => item.id), ['com.notion/mcp', 'ai.gateway/notion', 'com.logokit/brand-data'])

  const draft = await registry.draft('com.notion/mcp', new Set(['notion']))
  assert.equal(draft.name, 'notion-2')
  assert.deepEqual(draft.config, { url: 'https://mcp.notion.com/mcp' })
  assert.deepEqual(draft.fields, [])
  await assert.rejects(registry.entry('com.gone/mcp'), { code: 'not_found' })
  await assert.rejects(registry.entry('not a name'), { code: 'invalid_input' })

  const offline = new McpRegistry({ featured: [], fetch: async () => { throw new Error('ENOTFOUND') } })
  await assert.rejects(offline.list({}), { code: 'registry_unreachable' })
  const broken = new McpRegistry({ featured: [], fetch: async () => new Response('nope', { status: 502 }) })
  await assert.rejects(broken.list({}), { code: 'registry_failed' })
})

test('connectors no catalog lists come first, match searches in any language, and still show offline', async () => {
  assert.ok(FEATURED_CONNECTORS.length >= 15)
  for (const item of FEATURED_CONNECTORS) {
    assert.ok(registryItem({ server: { name: item.id, remotes: [{ type: 'streamable-http', url: item.url }] } }), item.id)
    assert.match(item.logo, /^https:\/\//, item.id)
    assert.match(item.name, /^[a-z0-9-]{1,64}$/, item.id)
    for (const locale of ['zh', 'zh-Hant', 'en', 'ja', 'fr']) assert.ok(item.names[locale] && item.descriptions[locale], `${item.id} ${locale}`)
  }
  assert.equal(new Set(FEATURED_CONNECTORS.map((item) => item.id)).size, FEATURED_CONNECTORS.length)
  assert.equal(new Set(FEATURED_CONNECTORS.map((item) => item.name)).size, FEATURED_CONNECTORS.length)

  const featured = FEATURED_CONNECTORS.filter((item) => ['com.qq.docs/mcp', 'cn.feishu/mcp'].includes(item.id))
  const requests = []
  const registry = new McpRegistry({ featured, fetch: async (url) => {
    requests.push(url)
    if (url.includes('/versions/latest')) return new Response('{}', { status: 404 })
    return new Response(JSON.stringify({ servers: [notion, entry({ ...notion.server, name: 'cn.feishu/mcp' })], metadata: { nextCursor: new URL(url).searchParams.get('cursor') ? '' : 'c1' } }))
  } })
  const first = await registry.list({ locale: 'zh' })
  assert.deepEqual(first.items.slice(0, 3).map((item) => [item.id, item.name]), [['com.qq.docs/mcp', '腾讯文档'], ['cn.feishu/mcp', '飞书'], ['com.notion/mcp', 'Notion']])
  assert.equal(first.items.filter((item) => item.id === 'cn.feishu/mcp').length, 1, 'a registry copy is not listed twice')
  assert.equal((await registry.list({ locale: 'en' })).items[0].name, 'Tencent Docs')
  assert.ok(!(await registry.list({ cursor: 'c1' })).items.some((item) => item.id === 'com.qq.docs/mcp'), 'only the first page')

  // Adding one never asks the registry: the shipped address is used.
  requests.length = 0
  const draft = await registry.draft('com.qq.docs/mcp', new Set())
  assert.deepEqual([draft.name, draft.config, draft.fields], ['tencent-docs', { url: 'https://docs.qq.com/openapi/mcp' }, []])
  assert.equal((await registry.draft('com.qq.docs/mcp', new Set(['tencent-docs']))).name, 'tencent-docs-2')
  assert.equal((await registry.entry('cn.feishu/mcp')).remote.url, 'https://mcp.feishu.cn/mcp')
  assert.deepEqual(requests, [])

  const offline = new McpRegistry({ featured, fetch: async () => { throw new Error('ENOTFOUND') } })
  const page = await offline.list({ locale: 'zh' })
  assert.deepEqual([page.items.map((item) => item.id), page.partial, page.more], [['com.qq.docs/mcp', 'cn.feishu/mcp'], true, false])
  assert.deepEqual((await offline.list({ search: '腾讯' })).items.map((item) => item.id), ['com.qq.docs/mcp'])
  assert.deepEqual((await offline.list({ search: 'Feishu' })).items.map((item) => item.id), ['cn.feishu/mcp'])
  await assert.rejects(offline.list({ search: 'notion' }), { code: 'registry_unreachable' })
})
