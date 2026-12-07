import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { builderArch, prepareSearchTools, readTarGz, releaseTarget, SEARCH_TOOLS } from '../search-tools.mjs'

// A ustar archive with the given files (enough for the reader: name, size, type).
function tarGz(files) {
  const blocks = []
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write('0000755\0', 100)
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
    header.write('0', 156)
    header.write('ustar\0', 257)
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

test('every installer target has a pinned archive for fd and rg', () => {
  for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64']]) {
    const target = releaseTarget(platform, arch)
    for (const tool of Object.values(SEARCH_TOOLS)) assert.match(tool.sha256[target] ?? '', /^[0-9a-f]{64}$/, `${tool.binary} ${target}`)
  }
  assert.equal(releaseTarget('linux', 'ia32'), null, 'never an x86-64 binary for another architecture')
  assert.equal(builderArch(['--mac', '--arm64'], 'x64'), 'arm64')
  assert.equal(builderArch(['--win', '--x64'], 'arm64'), 'x64')
  assert.equal(builderArch(['--linux'], 'x64'), 'x64')
})

test('the tar reader finds files, including long names', () => {
  const files = readTarGz(tarGz({ 'fd-v1-x86_64-unknown-linux-musl/fd': 'binary', 'fd-v1-x86_64-unknown-linux-musl/LICENSE-MIT': 'mit' }))
  assert.equal(files.get('fd-v1-x86_64-unknown-linux-musl/fd').toString(), 'binary')
  assert.equal(files.get('fd-v1-x86_64-unknown-linux-musl/LICENSE-MIT').toString(), 'mit')
})

test('tools are extracted with their licences, cached, and refused when the checksum differs', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aivory-search-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const archive = tarGz({ 'tool-1.0-x86_64-unknown-linux-musl/tool': '#!/bin/sh\necho tool\n', 'tool-1.0-x86_64-unknown-linux-musl/LICENSE': 'licence text' })
  const tools = {
    tool: {
      binary: 'tool', licenses: ['LICENSE'], url: (target) => `https://downloads.example/tool-1.0-${target}`,
      sha256: { 'x86_64-unknown-linux-musl.tar.gz': sha(archive) },
    },
  }
  const fetched = []
  const fetchArchive = async (url) => { fetched.push(url); return archive }
  const options = { platform: 'linux', arch: 'x64', outDir: path.join(dir, 'out'), cacheDir: path.join(dir, 'cache'), tools, fetchArchive }
  const out = await prepareSearchTools(options)
  assert.deepEqual(fetched, ['https://downloads.example/tool-1.0-x86_64-unknown-linux-musl.tar.gz'])
  assert.equal(readFileSync(path.join(out, 'tool'), 'utf8'), '#!/bin/sh\necho tool\n')
  if (process.platform !== 'win32') assert.equal(statSync(path.join(out, 'tool')).mode & 0o111, 0o111)
  assert.deepEqual(readdirSync(path.join(out, 'licenses')), ['tool-LICENSE'])

  await prepareSearchTools(options)
  assert.equal(fetched.length, 1, 'a verified archive in the cache is not downloaded again')

  // A tampered cache is downloaded again; a tampered download is refused.
  writeFileSync(path.join(dir, 'cache', 'tool-1.0-x86_64-unknown-linux-musl.tar.gz'), 'tampered')
  await prepareSearchTools(options)
  assert.equal(fetched.length, 2)
  await assert.rejects(prepareSearchTools({ ...options, fetchArchive: async () => Buffer.from('tampered'), cacheDir: path.join(dir, 'empty-cache') }), /does not match the pinned/)
  await assert.rejects(prepareSearchTools({ ...options, arch: 'ia32' }), /not available for linux-ia32/)
})
