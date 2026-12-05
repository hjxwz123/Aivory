import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ARTIFACT_RELAY, builtinDefinitions, collectArtifact, GENERATE_IMAGE_TOOL, IMAGE_INPUT_LIMITS, IMAGE_RELAY, PUBLISH_ARTIFACT_TOOL } from '../agent/work-builtins.mjs'
import { WorkTools } from '../agent/work-tools.mjs'

function workspace(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'aivory-builtins-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, ...file.split('/'))
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return root
}

const decode = (collected) => Object.fromEntries(collected.files.map((file) => [file.path, Buffer.from(file.data, 'base64').toString('utf8')]))

test('a page folder publishes its web files and skips hidden, dependency and unknown files', async (t) => {
  const root = workspace(t, {
    'site/index.html': '<title>Launch  page</title><link rel="stylesheet" href="css/style.css"><script src="js/app.js"></script>',
    'site/css/style.css': 'body{background:url(../img/bg.png)}',
    'site/js/app.js': 'console.log(1)',
    'site/img/bg.png': 'png',
    'site/.env': 'SECRET=1',
    'site/node_modules/lib/index.js': 'x',
    'site/tool.exe': 'x',
  })
  const collected = await collectArtifact(root, { path: 'site' })
  assert.equal(collected.entry, 'index.html')
  assert.equal(collected.title, 'Launch page')
  assert.equal(collected.root, 'site')
  assert.deepEqual(Object.keys(decode(collected)), ['css/style.css', 'img/bg.png', 'index.html', 'js/app.js'])
})

test('the workspace folder or a single HTML file publishes only what the page loads', async (t) => {
  const root = workspace(t, {
    'index.html': `<!doctype html><link href="style.css" rel="stylesheet"><img srcset="a.png 1x, b.png 2x">
      <script type="module" src="./src/main.js"></script><a href="about.html">About</a><a href="https://example.com">x</a>
      <link rel="icon" href="/favicon.ico">`,
    'style.css': '@import "theme.css"; .x{background:url("img/x.svg")}',
    'theme.css': ':root{}', 'img/x.svg': '<svg/>', 'a.png': 'a', 'b.png': 'b', 'about.html': '<p>about</p>',
    'src/main.js': "import { util } from './util.js'\nconst data = await fetch('../data.json')",
    'src/util.js': 'export const util = 1', 'data.json': '{}',
    'secret.json': '{"key":"do not publish"}', 'README.md': '# private',
  })
  const collected = await collectArtifact(root, { path: '.' })
  assert.deepEqual(Object.keys(decode(collected)).sort(), [
    'a.png', 'about.html', 'b.png', 'data.json', 'img/x.svg', 'index.html', 'src/main.js', 'src/util.js', 'style.css', 'theme.css',
  ])
  assert.deepEqual(collected.outside, ['/favicon.ico'])

  const nested = workspace(t, { 'pages/demo.html': '<link rel="stylesheet" href="../shared.css"><script src="demo.js"></script>', 'pages/demo.js': '1', 'shared.css': 'x' })
  const single = await collectArtifact(nested, { path: 'pages/demo.html', title: 'Demo' })
  assert.equal(single.entry, 'demo.html')
  assert.equal(single.title, 'Demo')
  assert.deepEqual(single.files.map((file) => file.path), ['demo.html', 'demo.js'])
  assert.deepEqual(single.outside, ['../shared.css'])
})

test('paths outside the workspace and folders without a page are refused', async (t) => {
  const root = workspace(t, { 'assets/a.css': 'x', 'notes.txt': 'x' })
  await assert.rejects(collectArtifact(root, { path: '../' }), /inside the workspace/)
  await assert.rejects(collectArtifact(root, { path: '/etc' }), /inside the workspace/)
  await assert.rejects(collectArtifact(root, { path: 'missing' }), /Not found/)
  await assert.rejects(collectArtifact(root, { path: 'assets' }), /HTML entry page/)
  await assert.rejects(collectArtifact(root, { path: 'notes.txt' }), /\.html file/)
  await assert.rejects(collectArtifact(root, { path: '.' }), /No index\.html/)
})

test('publish_artifact uploads through the renderer and generate_image saves images in the workspace', async (t) => {
  const root = workspace(t, { 'web/index.html': '<p>hi</p>', 'generated-images/fox.png': 'existing' })
  const calls = []
  const relay = async (name, payload) => {
    calls.push({ name, payload })
    if (name === ARTIFACT_RELAY) return { ok: true, result: { id: 'wa_1', url: 'https://aivory.test/api/public/web-artifacts/wa_1/', title: payload.title, folder: 'Artifacts/web (1)' } }
    return { ok: true, result: { credits: 0.5, images: [
      { name: 'fox.png', mimeType: 'image/png', data: Buffer.from('one').toString('base64') },
      { name: '../../evil.png', mimeType: 'image/png', data: Buffer.from('two').toString('base64') },
    ] } }
  }
  assert.deepEqual(builtinDefinitions({ features: {}, cwd: () => root, relay }), [])
  const definitions = builtinDefinitions({ features: { artifacts: true, imageGeneration: true }, cwd: () => root, relay })
  assert.deepEqual(definitions.map(({ name }) => name), [PUBLISH_ARTIFACT_TOOL, GENERATE_IMAGE_TOOL])

  const published = await definitions[0].execute('c1', { path: 'web' })
  assert.equal(calls[0].name, ARTIFACT_RELAY)
  assert.equal(calls[0].payload.entry, 'index.html')
  assert.deepEqual(calls[0].payload.files.map((file) => file.path), ['index.html'])
  assert.match(published.content[0].text, /Published "web": https:\/\/aivory\.test\/api\/public\/web-artifacts\/wa_1\//)
  assert.equal(published.details.artifact.url, 'https://aivory.test/api/public/web-artifacts/wa_1/')
  assert.equal(published.details.artifact.files, 1)

  const generated = await definitions[1].execute('c2', { prompt: 'a red fox', n: 9 })
  assert.equal(calls[1].name, IMAGE_RELAY)
  assert.deepEqual(calls[1].payload, { prompt: 'a red fox', action: 'generate', n: 4 })
  assert.deepEqual(generated.details.images.map((image) => image.path), ['generated-images/fox-2.png', 'generated-images/evil.png'])
  assert.equal(readFileSync(path.join(root, 'generated-images', 'fox.png'), 'utf8'), 'existing')
  assert.equal(readFileSync(path.join(root, 'generated-images', 'fox-2.png'), 'utf8'), 'one')
  assert.deepEqual(readdirSync(root).sort(), ['generated-images', 'web'])
  assert.match(generated.content[0].text, /Used 0\.5 credits/)
  await assert.rejects(definitions[1].execute('c3', { prompt: 'x', save_dir: '../out' }), /inside the workspace/)
})

test('generate_image edits workspace images and pasted attachments, checking every input', async (t) => {
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('png body')])
  const jpeg = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from('jpeg body')])
  const gif = Buffer.from('GIF89a gif body')
  const root = workspace(t, { 'art/logo.png': png, 'art/anim.gif': gif, 'art/fake.png': 'not really an image', 'big.png': Buffer.concat([png, Buffer.alloc(IMAGE_INPUT_LIMITS.bytes)]) })
  writeFileSync(path.join(path.dirname(root), `${path.basename(root)}-outside.png`), png)
  t.after(() => rmSync(path.join(path.dirname(root), `${path.basename(root)}-outside.png`), { force: true }))
  const calls = []
  let echo = true
  const relay = async (name, payload) => {
    calls.push(payload)
    const result = { credits: 0, images: [{ name: 'out.png', mimeType: 'image/png', data: png.toString('base64') }] }
    return { ok: true, result: echo ? { ...result, action: payload.action, inputs: payload.images?.length ?? 0 } : result }
  }
  const [tool] = builtinDefinitions({ features: { imageGeneration: true, imageInputs: true }, cwd: () => root, relay })
  // The pasted images come from the user's most recent message that has any.
  const sessionManager = { getBranch: () => [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'old' }, { type: 'image', data: gif.toString('base64'), mimeType: 'image/gif' }] } },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'make the logo blue' }, { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' }] } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'and keep the font' }] } },
  ] }

  const edited = await tool.execute('e1', { prompt: 'make it blue', action: 'edit', images: ['art/logo.png', 'attachment:1'] }, undefined, undefined, { sessionManager })
  assert.deepEqual(calls[0], {
    prompt: 'make it blue', action: 'edit',
    images: [{ data: png.toString('base64'), mimeType: 'image/png' }, { data: jpeg.toString('base64'), mimeType: 'image/jpeg' }],
  })
  assert.match(edited.content[0].text, /^Edited 1 image:\n- generated-images\/out\.png/)
  assert.equal(readFileSync(path.join(root, 'art', 'logo.png')).equals(png), true)

  // References for a new image are sent as-is with action=generate.
  await tool.execute('g1', { prompt: 'a poster in this style', images: ['art/logo.png'] }, undefined, undefined, { sessionManager })
  assert.equal(calls[1].action, 'generate')
  assert.equal(calls[1].images.length, 1)

  const refused = {
    'edit without images': [{ prompt: 'x', action: 'edit' }, /edit needs the image to change/],
    'unknown action': [{ prompt: 'x', action: 'redraw' }, /action must be generate or edit/],
    'gif input': [{ prompt: 'x', images: ['art/anim.gif'] }, /not a PNG, JPEG or WebP image \(it is image\/gif\)/],
    'wrong bytes': [{ prompt: 'x', images: ['art/fake.png'] }, /art\/fake\.png is not a PNG, JPEG or WebP image; convert/],
    'too large': [{ prompt: 'x', images: ['big.png'] }, /larger than 8 MB/],
    'outside the folder': [{ prompt: 'x', images: [`../${path.basename(root)}-outside.png`] }, /inside the workspace/],
    'absolute path': [{ prompt: 'x', images: ['/etc/passwd'] }, /inside the workspace/],
    'missing file': [{ prompt: 'x', images: ['art/none.png'] }, /not found in the workspace/],
    'missing attachment': [{ prompt: 'x', images: ['attachment:2'] }, /has 1\./],
    'too many': [{ prompt: 'x', images: Array(5).fill('art/logo.png') }, /at most 4 input images/],
    'not a list': [{ prompt: 'x', images: 'art/logo.png' }, /must be a list/],
  }
  for (const [name, [params, pattern]] of Object.entries(refused)) {
    await assert.rejects(tool.execute('r', params, undefined, undefined, { sessionManager }), pattern, name)
  }
  await assert.rejects(tool.execute('r', { prompt: 'x', images: ['attachment:1'] }, undefined, undefined, {}), /not attached any images/)
  assert.equal(calls.length, 2)

  // A server that does not advertise input images is refused before anything is generated or charged.
  const [legacy] = builtinDefinitions({ features: { imageGeneration: true }, cwd: () => root, relay })
  await assert.rejects(legacy.execute('l1', { prompt: 'x', action: 'edit', images: ['art/logo.png'] }, undefined, undefined, { sessionManager }), /needs to be updated/)
  await assert.rejects(legacy.execute('l2', { prompt: 'x', images: ['attachment:1'] }, undefined, undefined, { sessionManager }), /needs to be updated/)
  assert.equal(calls.length, 2)
  await legacy.execute('l3', { prompt: 'a plain new image' }, undefined, undefined, { sessionManager })
  assert.equal(calls.length, 3)

  // A server that advertises them but ignores them anyway is reported, not silently used.
  echo = false
  await assert.rejects(tool.execute('o', { prompt: 'x', action: 'edit', images: ['art/logo.png'] }, undefined, undefined, { sessionManager }), /needs to be updated/)
  await tool.execute('o2', { prompt: 'a plain new image' }, undefined, undefined, { sessionManager })
})

test('the work tools catalog turns the server-backed tools on per task folder', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const events = []
  const tools = new WorkTools({ dir, emit: (event, data) => events.push({ event, data }) })
  await tools.sync({ servers: [], skills: [], features: { artifacts: true, imageGeneration: false } })
  assert.deepEqual(tools.definitions().map(({ name }) => name), [])
  assert.deepEqual(tools.definitions('/tmp').map(({ name }) => name), [PUBLISH_ARTIFACT_TOOL])
  assert.deepEqual([...tools.labels()], [[PUBLISH_ARTIFACT_TOOL, 'Publish Artifact']])

  const pending = tools.relay(ARTIFACT_RELAY, { files: [] })
  const [{ data }] = events.splice(0)
  assert.equal(data.name, ARTIFACT_RELAY)
  tools.respond({ requestId: data.requestId, ok: true, result: { url: 'u' } })
  assert.deepEqual(await pending, { ok: true, output: '', result: { url: 'u' } })
  const reloaded = new WorkTools({ dir, emit: () => {} })
  await reloaded.load()
  assert.deepEqual(reloaded.definitions('/tmp').map(({ name }) => name), [PUBLISH_ARTIFACT_TOOL])
})
