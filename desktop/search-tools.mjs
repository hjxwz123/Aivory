import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import yauzl from 'yauzl'

/**
 * fd and ripgrep ship inside the installer: work mode's find and grep tools
 * run them, and the agent never downloads programs at run time. Each archive
 * is pinned to a release and its SHA-256, and fetched once into a cache when
 * the installer is built.
 */
export const SEARCH_TOOLS = {
  fd: {
    version: '10.5.2',
    binary: 'fd',
    url: (target) => `https://github.com/sharkdp/fd/releases/download/v10.5.2/fd-v10.5.2-${target}`,
    licenses: ['LICENSE-MIT', 'LICENSE-APACHE'],
    sha256: {
      'aarch64-apple-darwin.tar.gz': '81bf98a16d3d7230e4a9123fcede243d71ea31a577113476ed43f1cdf4773162',
      'x86_64-apple-darwin.tar.gz': '0f02e6000a8c896cd254cf4dccc7da1e604e77a32c6783609eed5e4cb07785e3',
      'aarch64-unknown-linux-musl.tar.gz': '63ea52cb31586e6d98efa2f06d73d542f16c7d0c4af0f07b579aaf9714cf907a',
      'x86_64-unknown-linux-musl.tar.gz': '7e2d07fa2b8807642aaec67b7e2972a9fbe4db26fcb340a7372392db42b26694',
      'aarch64-pc-windows-msvc.zip': '0ee570ad513e6e1909642dbd79bf7177cf3457652e912c27726582c0f49df86e',
      'x86_64-pc-windows-msvc.zip': '7edac75ef96b7e9a01ebb251a21ee86ea365a09adcfb865f1ec3346a906153b6',
    },
  },
  rg: {
    version: '16.0.0',
    binary: 'rg',
    url: (target) => `https://github.com/BurntSushi/ripgrep/releases/download/16.0.0/ripgrep-16.0.0-${target}`,
    licenses: ['LICENSE-MIT', 'UNLICENSE', 'COPYING'],
    sha256: {
      'aarch64-apple-darwin.tar.gz': '5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1',
      'x86_64-apple-darwin.tar.gz': 'aa9183b0e0bfac03c5818895ad18b75001c402d230063898abfe5a58cd413caa',
      'aarch64-unknown-linux-musl.tar.gz': '374f1886be881e8e8683d7107278f7af1b6017fda75eb97de71f5783f42b0110',
      'x86_64-unknown-linux-musl.tar.gz': '54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0',
      'aarch64-pc-windows-msvc.zip': '3302ede09745d33ca2b287bf3c6434c54cb35c3b408a7d3a265939961add5a1a',
      'x86_64-pc-windows-msvc.zip': 'f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931',
    },
  },
}

/** The release asset suffix both projects use; the same mapping the agent SDK uses. */
export function releaseTarget(platform, arch) {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  if (!cpu) return null
  if (platform === 'darwin') return `${cpu}-apple-darwin.tar.gz`
  if (platform === 'linux') return `${cpu}-unknown-linux-musl.tar.gz`
  if (platform === 'win32') return `${cpu}-pc-windows-msvc.zip`
  return null
}

/** The architecture an electron-builder command line targets. */
export function builderArch(args, fallback = process.arch) {
  if (args.includes('--arm64')) return 'arm64'
  if (args.includes('--x64')) return 'x64'
  return fallback
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Files of a .tar.gz archive by path (regular files only). */
export function readTarGz(archive) {
  const data = gunzipSync(archive)
  const files = new Map()
  let longName = null
  let paxPath = null
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = data.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '')
    const size = Number.parseInt(field(124, 12).trim() || '0', 8)
    const type = field(156, 1)
    const prefix = field(345, 155)
    const body = data.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'L') { longName = body.toString('utf8').replace(/\0.*$/s, ''); continue }
    if (type === 'x') { paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1] ?? null; continue }
    const name = paxPath ?? longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
    longName = paxPath = null
    if (type === '0' || type === '' || type === '7') files.set(name, Buffer.from(body))
  }
  return files
}

/** Files of a .zip archive by path. */
export function readZip(archive) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(archive, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error)
      const files = new Map()
      zip.on('error', reject)
      zip.on('end', () => resolve(files))
      zip.on('entry', (entry) => {
        if (entry.fileName.endsWith('/')) return zip.readEntry()
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError)
          const chunks = []
          stream.on('data', (chunk) => chunks.push(chunk))
          stream.on('error', reject)
          stream.on('end', () => { files.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry() })
        })
      })
      zip.readEntry()
    })
  })
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`Downloading ${url} failed: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/**
 * Puts fd and rg for one platform into `outDir` (with their licences under
 * `licenses/`) and returns the folder. Archives are cached in `cacheDir`; a
 * cached or downloaded archive whose checksum differs is refused.
 */
export async function prepareSearchTools({ platform, arch, outDir, cacheDir, fetchArchive = download, tools = SEARCH_TOOLS }) {
  const target = releaseTarget(platform, arch)
  if (!target) throw new Error(`fd and ripgrep are not available for ${platform}-${arch}`)
  const exe = platform === 'win32' ? '.exe' : ''
  await rm(outDir, { recursive: true, force: true })
  await mkdir(path.join(outDir, 'licenses'), { recursive: true })
  await mkdir(cacheDir, { recursive: true })
  for (const [name, tool] of Object.entries(tools)) {
    const expected = tool.sha256[target]
    const url = tool.url(target)
    const cached = path.join(cacheDir, path.basename(new URL(url).pathname))
    let archive = await readFile(cached).catch(() => null)
    if (!archive || sha256(archive) !== expected) {
      archive = await fetchArchive(url)
      const actual = sha256(archive)
      if (actual !== expected) throw new Error(`${path.basename(cached)}: checksum ${actual} does not match the pinned ${expected}`)
      await writeFile(`${cached}.partial`, archive)
      await rename(`${cached}.partial`, cached)
    }
    const files = target.endsWith('.zip') ? await readZip(archive) : readTarGz(archive)
    const byBase = new Map([...files].map(([file, bytes]) => [path.posix.basename(file), bytes]))
    const binary = byBase.get(tool.binary + exe)
    if (!binary) throw new Error(`${path.basename(cached)} has no ${tool.binary}${exe}`)
    const destination = path.join(outDir, tool.binary + exe)
    await writeFile(destination, binary)
    await chmod(destination, 0o755)
    for (const license of tool.licenses) {
      const text = byBase.get(license)
      if (!text) throw new Error(`${path.basename(cached)} has no ${license}`)
      await writeFile(path.join(outDir, 'licenses', `${name}-${license}`), text)
    }
  }
  return outDir
}
