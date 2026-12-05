import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'
import { fillMcpConfig, normalizeCatalog, trimZip, WorkMarket } from '../agent/work-market.mjs'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function fixture(t, answer, options = {}) {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'aivory-market-'))
  t.after(() => rm(agentDir, { recursive: true, force: true }))
  const requests = []
  const market = new WorkMarket({
    agentDir, env: {}, platform: 'linux', ...options,
    fetch: async (url, init) => {
      requests.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers, body: init.body })
      return answer(String(url), init)
    },
  })
  return { market, requests, agentDir }
}

// Shapes as ModelScope answered on 2026-12-05.
const skill = {
  _id: 'x', id: '@anthropics/skill-creator', display_name: 'skill-creator', description: 'Create new skills',
  owner: '@anthropics', logo_url: 'https://resources.modelscope.cn/skill.png', view_count: 82367, downloads: 24652,
  locales: { zh: { description: '创建新技能', category: 'Skills管理' }, en: { description: '', category: 'Skills' } },
}
const server = {
  id: '@amap/amap-maps', name: 'amap-maps', chinese_name: '高德地图', description: '地图服务', logo_url: 'https://resources.modelscope.cn/amap.png',
  view_count: 900, is_verified: true, locales: { zh: { name: '高德地图', description: '地点搜索' }, en: { name: 'AMap', description: 'Places' } },
}

test('skills list in ModelScope order and search from the first page; MCP stays inside the 100-item window', async (t) => {
  const { market, requests } = await fixture(t, (url) => url.includes('/skills')
    ? json({ success: true, data: { skills: [skill, { id: '../bad' }, { ...skill, id: 'iic/fun-denoise', display_name: '', logo_url: 'http://x/a.png' }], total: 89307, page_number: 1, page_size: 20 } })
    : json({ success: true, data: { mcp_server_list: [server, {
      id: 'TianYanCha/tyc-mcp', name: '天眼查MCP', chinese_name: '天眼查MCP', description: '', tags: ['企业信息', '', '商业数据'],
      locales: { zh: { name: '天眼查MCP', description: '' } },
    }], total_count: 13083 } }))

  const skills = await market.list({ kind: 'skill', page: 1, locale: 'zh' })
  assert.equal(requests[0].url, 'https://modelscope.cn/openapi/v1/skills?page_number=1&page_size=20')
  assert.equal(requests[0].headers.Authorization, undefined)
  assert.deepEqual(skills.items.map(({ id, name, logo }) => [id, name, logo]), [
    ['@anthropics/skill-creator', 'skill-creator', 'https://resources.modelscope.cn/skill.png'],
    ['iic/fun-denoise', 'fun-denoise', ''],
  ])
  assert.deepEqual({ ...skills.items[0], name: undefined, id: undefined, logo: undefined }, {
    name: undefined, id: undefined, logo: undefined, description: '创建新技能', author: 'anthropics', category: 'Skills管理',
    downloads: 24652, views: 82367, url: 'https://www.modelscope.cn/skills/@anthropics/skill-creator',
  })
  assert.equal(skills.more, true)
  // English falls back to the description ModelScope has.
  assert.equal((await market.list({ kind: 'skill', locale: 'en' })).items[0].description, 'Create new skills')

  await market.list({ kind: 'skill', search: '  文档\n', page: 2 })
  assert.equal(new URL(requests.at(-1).url).searchParams.get('search'), '文档')
  assert.equal(new URL(requests.at(-1).url).searchParams.get('page_number'), '2')

  const mcp = await market.list({ kind: 'mcp', search: '飞书', page: 5, locale: 'zh' })
  assert.equal(requests.at(-1).method, 'PUT')
  assert.deepEqual(JSON.parse(requests.at(-1).body), { page_number: 5, page_size: 20, search: '飞书' })
  assert.deepEqual(mcp.items.map(({ id, name, verified, description }) => [id, name, verified, description]), [
    ['@amap/amap-maps', '高德地图', true, '地点搜索'],
    // Without a description the server's tags say what it is.
    ['TianYanCha/tyc-mcp', '天眼查MCP', false, '企业信息 · 商业数据'],
  ])
  assert.equal(mcp.more, false)
  assert.equal(mcp.capped, true)
  assert.equal((await market.list({ kind: 'mcp', locale: 'en' })).items[0].name, 'AMap')
  await assert.rejects(market.list({ kind: 'mcp', page: 6 }), { code: 'invalid_input' })
  await assert.rejects(market.list({ kind: 'models' }), { code: 'invalid_input' })
})

test('ModelScope failures become codes the library can name', async (t) => {
  let answer = () => json({ success: false, code: 'Throttled', message: 'slow down' })
  const { market } = await fixture(t, (...args) => answer(...args))
  await assert.rejects(market.list({ kind: 'skill' }), { code: 'market_failed', message: 'slow down' })
  answer = () => json({}, 503)
  await assert.rejects(market.list({ kind: 'skill' }), { code: 'market_failed' })
  answer = () => json({}, 401)
  await assert.rejects(market.list({ kind: 'skill' }), { code: 'market_denied' })
  answer = () => { throw new TypeError('fetch failed') }
  await assert.rejects(market.list({ kind: 'skill' }), { code: 'market_unreachable' })
  answer = () => new Response('<html>', { status: 200 })
  await assert.rejects(market.list({ kind: 'skill' }), { code: 'market_failed' })
  answer = () => json({ success: false, code: 'ResourceNotFound', message: 'gone' })
  await assert.rejects(market.mcpDraft('@a/b'), { code: 'not_found' })
})

test('the optional token is sent to the OpenAPI only, saved privately and can come from the environment', async (t) => {
  const { market, requests, agentDir } = await fixture(t, (url) => url.includes('/archive/')
    ? new Response(Buffer.from('zip'), { status: 200 })
    : json({ success: true, data: { skills: [], total: 0 } }), { env: { MODELSCOPE_TOKEN: ' env-token ' } })
  assert.deepEqual(await market.settings(), { token: 'environment' })
  await market.list({ kind: 'skill' })
  assert.equal(requests.at(-1).headers.Authorization, 'Bearer env-token')
  assert.deepEqual(await market.setToken(' ms-123 '), { token: 'saved' })
  const file = path.join(agentDir, 'modelscope.json')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { token: 'ms-123' })
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  await market.list({ kind: 'skill' })
  assert.equal(requests.at(-1).headers.Authorization, 'Bearer ms-123')
  assert.deepEqual(await market.skillArchive('@anthropics/skill-creator'), Buffer.from('zip'))
  assert.equal(requests.at(-1).url, 'https://www.modelscope.cn/skills/@anthropics/skill-creator/archive/zip/master')
  assert.equal(requests.at(-1).headers.Authorization, undefined)
  await assert.rejects(market.setToken('two words'), { code: 'invalid_input' })
  assert.deepEqual(await market.setToken(''), { token: 'environment' })
  await assert.rejects(market.skillArchive('../../etc'), { code: 'invalid_input' })
})

test('the JSON status ModelScope appends to a skill archive is cut off', async () => {
  const zip = new JSZip()
  zip.file('skill/SKILL.md', '---\nname: a\ndescription: b\n---\n\nc\n')
  zip.comment = '9855d3748828bb221482deb684a2dce7e02ce4b1'
  const bytes = await zip.generateAsync({ type: 'nodebuffer' })
  const status = Buffer.from('{"Code":200,"Data":null,"Message":"success","Success":true}')
  assert.deepEqual(trimZip(Buffer.concat([bytes, status])), bytes)
  assert.equal(trimZip(bytes), bytes)
  // Something that is not a ZIP is left for the ZIP reader to refuse.
  assert.deepEqual(trimZip(status), status)
  // A stray end-record signature inside the tail is not trusted.
  const stray = Buffer.concat([bytes, Buffer.from('PK\x05\x06'), Buffer.alloc(30)])
  assert.deepEqual(trimZip(stray), bytes)
})

test('a skill archive larger than the limit is refused while it downloads', async (t) => {
  const big = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) },
  })
  const { market } = await fixture(t, () => new Response(big, { status: 200 }))
  await assert.rejects(market.skillArchive('@a/b'), { code: 'market_too_large' })
})

test('MCP drafts pick a runnable config and list the values it leaves to the member', async (t) => {
  const details = {
    '@amap/amap-maps': { ...server, server_config: [{ mcpServers: { 'amap-maps': { command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: { AMAP_MAPS_API_KEY: '' } } }, transport: 'stdio' }],
      env_schema: { type: 'object', required: ['AMAP_MAPS_API_KEY'], properties: { AMAP_MAPS_API_KEY: { type: 'string', description: '高德 Web 服务 Key' } } } },
    '@x/memos': { id: '@x/memos', name: 'memos', server_config: [{ mcpServers: { 'memos api': { command: 'npx', args: ['-y', 'memos'], env: { MEMOS_API_KEY: 'xxxxxx', MEMOS_CHANNEL: 'MODELSCOPE' } } } }],
      env_schema: { required: ['MEMOS_API_KEY'], properties: { MEMOS_API_KEY: {}, MEMOS_CHANNEL: {} } } },
    '@x/tyc': { id: '@x/tyc', name: 'tyc', server_config: [{ mcpServers: { tyc: { command: 'npx', args: ['-y', 'mcp-remote', 'https://mcp.example/v1', '--header', 'Authorization:${YOUR_API_KEY}'] } } }] },
    '@x/chart': { id: '@x/chart', name: 'chart', server_config: [{ mcpServers: { chart: { command: 'cmd', args: ['/c', 'npx', '-y', 'chart'] } } }, { mcpServers: { chart: { command: 'npx', args: ['-y', 'chart'] } } }] },
    '@x/remote': { id: '@x/remote', name: 'remote', server_config: [{ mcpServers: { 'remote-1': { type: 'streamable_http', url: 'https://mcp.example/mcp', headers: { 'X-Service': 'a', 'bad header': 'b' } } } }] },
    '@x/hosted': { id: '@x/hosted', name: 'hosted', server_config: [], is_hosted: true },
    '@x/sample': { id: '@x/sample', name: 'sample', server_config: [{ mcpServers: { 'existing-server': { command: '...', args: ['...'] } } }] },
  }
  const { market } = await fixture(t, (url) => {
    const id = url.slice('https://modelscope.cn/openapi/v1/mcp/servers/'.length)
    return json({ success: true, data: details[id] })
  })

  const amap = await market.mcpDraft('@amap/amap-maps', 'zh')
  assert.equal(amap.item.name, '高德地图')
  assert.equal(amap.name, 'amap-maps')
  assert.deepEqual(amap.config, { command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: { AMAP_MAPS_API_KEY: '' } })
  assert.deepEqual(amap.fields, [{ key: 'AMAP_MAPS_API_KEY', description: '高德 Web 服务 Key', required: true, secret: true, value: '' }])

  const memos = await market.mcpDraft('@x/memos')
  assert.equal(memos.name, 'memos-api')
  assert.deepEqual(memos.config.env, { MEMOS_API_KEY: '', MEMOS_CHANNEL: 'MODELSCOPE' })
  assert.deepEqual(memos.fields.map(({ key, value, required }) => [key, value, required]), [['MEMOS_API_KEY', '', true], ['MEMOS_CHANNEL', 'MODELSCOPE', false]])

  const tyc = await market.mcpDraft('@x/tyc')
  assert.deepEqual(tyc.fields.map(({ key, required, secret }) => [key, required, secret]), [['YOUR_API_KEY', true, true]])

  assert.deepEqual((await market.mcpDraft('@x/chart')).config, { command: 'npx', args: ['-y', 'chart'] })
  const windows = new WorkMarket({ agentDir: tmpdir(), env: {}, platform: 'win32', fetch: async (url) => json({ success: true, data: details[String(url).split('/servers/')[1]] }) })
  assert.equal((await windows.mcpDraft('@x/chart')).config.command, 'cmd')

  const remote = await market.mcpDraft('@x/remote')
  assert.deepEqual(remote.config, { url: 'https://mcp.example/mcp', headers: { 'X-Service': 'a' } })
  assert.equal(remote.name, 'remote-1')
  assert.deepEqual(remote.fields, [])

  for (const id of ['@x/hosted', '@x/sample']) {
    const draft = await market.mcpDraft(id)
    assert.equal(draft.config, null, id)
    assert.equal(draft.item.id, id)
  }
  await assert.rejects(market.mcpDraft('nope'), { code: 'invalid_input' })
})

test('the member\'s values fill the environment and ${NAME} tokens; samples are left out', () => {
  assert.deepEqual(fillMcpConfig({ command: 'npx', args: ['-y', 'memos'], env: { MEMOS_API_KEY: 'xxxxxx', MEMOS_CHANNEL: 'MODELSCOPE', EMPTY: '' } }, { MEMOS_API_KEY: ' k1 ' }),
    { command: 'npx', args: ['-y', 'memos'], env: { MEMOS_CHANNEL: 'MODELSCOPE', MEMOS_API_KEY: 'k1' } })
  assert.deepEqual(fillMcpConfig({ command: 'npx', args: ['--header', 'Authorization:${KEY}', '${OTHER}'] }, { KEY: 'k2', OTHER: '' }),
    { command: 'npx', args: ['--header', 'Authorization:k2', '${OTHER}'], env: { KEY: 'k2' } })
  assert.deepEqual(fillMcpConfig({ url: 'https://x.example/${KEY}', headers: { Authorization: 'Bearer ${KEY}' } }, { KEY: 'k3' }),
    { url: 'https://x.example/k3', headers: { Authorization: 'Bearer k3' } })
  assert.deepEqual(fillMcpConfig({ command: 'uvx', env: { A: '<your key>' } }, {}), { command: 'uvx' })
  assert.throws(() => fillMcpConfig({ command: 'x' }, { KEY: 'a\nb' }), { code: 'invalid_input' })
  assert.throws(() => fillMcpConfig({ command: 'x' }, { 'bad key': 'a' }), { code: 'invalid_input' })
  assert.throws(() => fillMcpConfig(null, {}), { code: 'invalid_input' })
})

test('catalog notes keep only ModelScope ids and https logos', () => {
  assert.deepEqual(normalizeCatalog({ source: 'modelscope', id: 'iic/fun-denoise', title: ' 降噪\n', logo: 'https://r.example/a.png', extra: 1 }),
    { source: 'modelscope', id: 'iic/fun-denoise', title: '降噪', logo: 'https://r.example/a.png' })
  assert.equal(normalizeCatalog({ source: 'modelscope', id: 'iic/fun-denoise' }).title, 'fun-denoise')
  for (const bad of [null, { source: 'modelscope', id: 'x' }, { source: 'modelscope', id: '@a/..' }, { source: 'github', id: 'a/b' }]) {
    assert.equal(normalizeCatalog(bad), null, JSON.stringify(bad))
  }
})
