import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { workspacePath } from './workspace-files.mjs'

/**
 * Work-mode tools backed by the Aivory server rather than by an MCP service:
 *
 * - publish_artifact: a web page in the workspace (HTML with separate CSS,
 *   scripts and assets) becomes an Artifact — a public link served by Aivory,
 *   with the files saved in the member's file space.
 * - generate_image: chat mode's image generation (same model, limits and
 *   credits), with the images saved into the workspace.
 *
 * Both go through the renderer, which holds the session, like connector calls.
 */

export const PUBLISH_ARTIFACT_TOOL = 'publish_artifact'
export const GENERATE_IMAGE_TOOL = 'generate_image'
export const ARTIFACT_RELAY = 'aivory:publish_artifact'
export const IMAGE_RELAY = 'aivory:generate_image'

// Mirrors the server's limits and allowlist (web_artifact_handlers.go).
export const ARTIFACT_LIMITS = Object.freeze({ files: 200, fileBytes: 10 * 1024 * 1024, totalBytes: 25 * 1024 * 1024 })
const WEB_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.json', '.map', '.webmanifest', '.txt', '.md', '.csv', '.xml', '.svg',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp', '.woff', '.woff2', '.ttf', '.otf',
  '.mp3', '.wav', '.ogg', '.m4a', '.mp4', '.webm', '.wasm', '.glb', '.gltf', '.pdf',
])
const TEXT_EXTENSIONS = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs'])
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__'])
const MAX_WALK = 5000
const IMAGE_DIR = 'generated-images'
const IMAGE_TIMEOUT_MS = 330_000

const isHtml = (file) => /\.html?$/i.test(file)
const extension = (file) => path.posix.extname(file).toLowerCase()

export class BuiltinError extends Error {}

function inside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** A workspace path the agent wrote: relative, or absolute inside the workspace. */
async function resolveInWorkspace(cwd, requested) {
  if (typeof requested !== 'string' || !requested.trim()) throw new BuiltinError('path is required')
  const root = await realpath(cwd)
  const value = requested.trim().replace(/^file:\/\//i, '')
  const relative = path.isAbsolute(value) ? path.relative(root, path.resolve(value)) : value
  const posix = relative.split(path.sep).join('/').replace(/^\.\/+/, '') || '.'
  try {
    return { root, absolute: await workspacePath(cwd, posix === '.' ? '' : posix) }
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new BuiltinError(`Not found in the workspace: ${requested}`)
    throw new BuiltinError(`The path must be inside the workspace: ${requested}`)
  }
}

async function readBytes(file, limit) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) return null
    if (info.size > limit) throw new BuiltinError(`File too large to publish (${Math.ceil(info.size / 1024 / 1024)} MB): ${path.basename(file)}`)
    const buffer = Buffer.alloc(info.size)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    return buffer.subarray(0, length)
  } finally {
    await handle.close()
  }
}

/** Every publishable file under dir (hidden files and dependency folders skipped). */
async function walk(root, dir) {
  const result = []
  const queue = [dir]
  let seen = 0
  while (queue.length) {
    const current = queue.shift()
    for await (const entry of await opendir(current)) {
      if (++seen > MAX_WALK) throw new BuiltinError('The folder has too many files; publish a folder that holds only the page.')
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) queue.push(absolute)
      } else if (entry.isFile() && WEB_EXTENSIONS.has(extension(entry.name))) {
        result.push(path.relative(root, absolute).split(path.sep).join('/'))
      }
    }
  }
  return result.sort()
}

const ATTRIBUTE_REF = /\b(?:src|href|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
const SRCSET_REF = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
const CSS_REF = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi
const JS_REF = /(?:\bimport\s*(?:[\w*{}\s,$]+\s*from\s*)?|\bexport\s*[\w*{}\s,$]+\s*from\s*|\bimport\s*\(\s*|\bfetch\s*\(\s*|new\s+URL\s*\(\s*|new\s+Worker\s*\(\s*)(?:"([^"]+)"|'([^']+)'|`([^`$]+)`)/g

function references(file, text) {
  const found = []
  const ext = extension(file)
  const add = (value) => { if (value) found.push(value) }
  if (ext === '.html' || ext === '.htm') {
    for (const match of text.matchAll(ATTRIBUTE_REF)) add(match[1] ?? match[2])
    for (const match of text.matchAll(SRCSET_REF)) {
      for (const candidate of (match[1] ?? match[2]).split(',')) add(candidate.trim().split(/\s+/)[0])
    }
    for (const match of text.matchAll(CSS_REF)) add(match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5])
    for (const match of text.matchAll(JS_REF)) add(match[1] ?? match[2] ?? match[3])
  } else if (ext === '.css') {
    for (const match of text.matchAll(CSS_REF)) add(match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5])
  } else {
    for (const match of text.matchAll(JS_REF)) add(match[1] ?? match[2] ?? match[3])
  }
  return found
}

/** A page-relative reference → its path from the publish root, or null. */
function localTarget(from, reference) {
  const value = reference.trim()
  if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) return null
  // A root-relative URL would point at the server, not at the page's folder.
  if (value.startsWith('/')) return { outside: value }
  const clean = value.split(/[?#]/)[0]
  if (!clean) return null
  let decoded = clean
  try { decoded = decodeURIComponent(clean) } catch { /* keep as written */ }
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), decoded))
  if (target.startsWith('../') || target === '..' || target.startsWith('/')) return { outside: value }
  return { target: target.endsWith('/') ? `${target}index.html` : target }
}

/**
 * The files of a page: the entry and everything it loads by relative path
 * (stylesheets, scripts, modules, images, fonts), followed transitively.
 */
async function crawl(root, entry) {
  const included = new Set([entry])
  const queue = [entry]
  const outside = new Set()
  while (queue.length) {
    const file = queue.shift()
    if (!TEXT_EXTENSIONS.has(extension(file))) continue
    let text
    try {
      text = (await readBytes(path.join(root, ...file.split('/')), ARTIFACT_LIMITS.fileBytes))?.toString('utf8') ?? ''
    } catch { continue }
    for (const reference of references(file, text)) {
      const resolved = localTarget(file, reference)
      if (!resolved) continue
      if (resolved.outside) { outside.add(resolved.outside); continue }
      const target = resolved.target
      if (included.has(target) || !WEB_EXTENSIONS.has(extension(target)) || target.split('/').some((part) => part.startsWith('.'))) continue
      try {
        const info = await lstat(path.join(root, ...target.split('/')))
        if (!info.isFile()) continue
      } catch { continue }
      included.add(target)
      if (included.size > ARTIFACT_LIMITS.files) throw new BuiltinError(`The page loads more than ${ARTIFACT_LIMITS.files} files.`)
      queue.push(target)
    }
  }
  return { files: [...included].sort(), outside: [...outside] }
}

/**
 * Collects what publish_artifact uploads. A folder publishes all of its web
 * files; the workspace folder itself, or a single HTML file, publishes the
 * page and only the files it references (so unrelated project files stay
 * private).
 */
export async function collectArtifact(cwd, params) {
  const { root: workspaceRoot, absolute } = await resolveInWorkspace(cwd, params?.path)
  const info = await stat(absolute)
  let root
  let entry
  let files
  let outside = []
  if (info.isFile()) {
    if (!isHtml(absolute)) throw new BuiltinError('Publish an .html file or the folder that holds the page.')
    root = path.dirname(absolute)
    entry = path.basename(absolute)
    ;({ files, outside } = await crawl(root, entry))
  } else if (info.isDirectory()) {
    root = absolute
    const requestedEntry = typeof params?.entry === 'string' && params.entry.trim() ? params.entry.trim().replace(/^\.\/+/, '') : ''
    if (absolute === workspaceRoot) {
      entry = requestedEntry || 'index.html'
      try {
        if (!(await stat(path.join(root, ...entry.split('/')))).isFile()) throw new Error('not a file')
      } catch {
        throw new BuiltinError(`No ${entry} in the workspace folder. Pass the page's HTML file or its folder.`)
      }
      ;({ files, outside } = await crawl(root, entry))
    } else {
      files = await walk(root, root)
      entry = requestedEntry || files.find((file) => file === 'index.html' || file === 'index.htm') || files.find(isHtml) || ''
    }
  } else {
    throw new BuiltinError('Publish an .html file or a folder.')
  }
  if (!entry || !isHtml(entry) || !files.includes(entry)) throw new BuiltinError('The folder needs an HTML entry page (index.html, or pass entry).')
  if (files.length > ARTIFACT_LIMITS.files) throw new BuiltinError(`Too many files (${files.length}); at most ${ARTIFACT_LIMITS.files} can be published.`)
  if (!inside(workspaceRoot, root)) throw new BuiltinError('The page must be inside the workspace.')

  let total = 0
  const payload = []
  for (const file of files) {
    const data = await readBytes(path.join(root, ...file.split('/')), ARTIFACT_LIMITS.fileBytes)
    if (!data) continue
    total += data.length
    if (total > ARTIFACT_LIMITS.totalBytes) throw new BuiltinError(`The page is larger than ${ARTIFACT_LIMITS.totalBytes / 1024 / 1024} MB.`)
    payload.push({ path: file, data: data.toString('base64') })
  }
  const folderName = path.basename(root)
  const title = typeof params?.title === 'string' && params.title.trim()
    ? params.title.trim().slice(0, 120)
    : (await pageTitle(root, entry)) || (absolute === workspaceRoot || info.isFile() ? entry.replace(/\.html?$/i, '') : folderName)
  return { title, entry, files: payload, total, outside, root: path.relative(workspaceRoot, root).split(path.sep).join('/') || '.' }
}

async function pageTitle(root, entry) {
  try {
    const html = (await readBytes(path.join(root, ...entry.split('/')), 512 * 1024))?.toString('utf8') ?? ''
    const match = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html)
    return match ? match[1].replace(/\s+/g, ' ').trim() : ''
  } catch {
    return ''
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const ARTIFACT_DESCRIPTION = [
  'Publish a web page from the workspace as an Aivory Artifact: a public link that serves an HTML entry page together with its',
  'CSS, JavaScript, images and fonts, so separate files work (reference them by relative paths, not absolute ones or file://).',
  'The files are also saved in the user\'s Aivory file space. Use it when the user asks for a link, preview or something to share,',
  'or when a finished web page is best seen in a browser — not for intermediate drafts. Pass the page\'s folder (all of its web files',
  'are published) or its HTML file (the file and everything it loads). Anyone with the link can open the page, so never publish',
  'secrets. Returns the URL; give it to the user.',
].join(' ')

const IMAGE_DESCRIPTION = [
  'Generate images with the image model configured in Aivory — the same one chat mode uses; it may use the user\'s credits and',
  'daily image limit. Use it when the work needs new artwork (illustrations, hero images, icons, textures, mockup photos), not for',
  'charts or diagrams you can draw in code. Write a detailed visual prompt. The images are saved into the workspace (save_dir,',
  `default "${IMAGE_DIR}") and in the user's Aivory file space; the result lists their paths.`,
].join(' ')

export function builtinDefinitions({ features, cwd, relay }) {
  const result = []
  if (features?.artifacts) {
    result.push({
      name: PUBLISH_ARTIFACT_TOOL,
      label: 'Publish Artifact',
      description: ARTIFACT_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'The page\'s folder or its .html file, relative to the workspace.' },
          entry: { type: 'string', description: 'When path is a folder: the entry HTML file inside it. Defaults to index.html.' },
          title: { type: 'string', description: 'A short title for the link. Defaults to the page\'s <title>.' },
        },
        required: ['path'],
      },
      executionMode: 'sequential',
      execute: async (_toolCallId, params, signal) => {
        const collected = await collectArtifact(cwd(), params)
        const answer = await relay(ARTIFACT_RELAY, { title: collected.title, entry: collected.entry, files: collected.files }, signal)
        const artifact = answer.result && typeof answer.result === 'object' ? answer.result : {}
        const url = typeof artifact.url === 'string' ? artifact.url : ''
        if (!url) throw new BuiltinError('The Artifact was not created.')
        const summary = {
          id: String(artifact.id ?? ''), url, title: String(artifact.title ?? collected.title), entry: collected.entry,
          files: collected.files.length, size: collected.total, folder: typeof artifact.folder === 'string' ? artifact.folder : '', root: collected.root,
        }
        const lines = [
          `Published "${summary.title}": ${url}`,
          `${summary.files} file${summary.files === 1 ? '' : 's'} (${formatBytes(summary.size)}), entry ${summary.entry}.`,
          summary.folder ? `The files are also in the user's Aivory files under ${summary.folder}.` : '',
          collected.outside.length ? `Not included (outside the published folder): ${collected.outside.slice(0, 10).join(', ')}` : '',
        ].filter(Boolean)
        return { content: [{ type: 'text', text: lines.join('\n') }], details: { artifact: summary } }
      },
    })
  }
  if (features?.imageGeneration) {
    result.push({
      name: GENERATE_IMAGE_TOOL,
      label: 'Generate image',
      description: IMAGE_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What to draw: subject, style, composition, colors, text to include.' },
          n: { type: 'integer', minimum: 1, maximum: 4, description: 'How many images (default: the user\'s image setting).' },
          size: { type: 'string', description: 'Optional size or aspect ratio, e.g. 1024x1024, 1536x1024, 16:9.' },
          save_dir: { type: 'string', description: `Workspace folder for the images. Defaults to ${IMAGE_DIR}.` },
        },
        required: ['prompt'],
      },
      executionMode: 'sequential',
      execute: async (_toolCallId, params, signal) => {
        const prompt = typeof params?.prompt === 'string' ? params.prompt.trim() : ''
        if (!prompt) throw new BuiltinError('prompt is required')
        const dir = await imageDirectory(cwd(), params?.save_dir)
        const request = { prompt: prompt.slice(0, 8000) }
        if (Number.isInteger(params?.n)) request.n = Math.min(4, Math.max(1, params.n))
        if (typeof params?.size === 'string' && params.size.trim()) request.size = params.size.trim().slice(0, 40)
        const answer = await relay(IMAGE_RELAY, request, signal, IMAGE_TIMEOUT_MS)
        const images = Array.isArray(answer.result?.images) ? answer.result.images : []
        if (!images.length) throw new BuiltinError('No image was generated.')
        const saved = await saveImages(dir, images)
        const credits = Number(answer.result?.credits) || 0
        const lines = [
          `Generated ${saved.length} image${saved.length === 1 ? '' : 's'}:`,
          ...saved.map((image) => `- ${image.path}`),
          credits > 0 ? `Used ${Number(credits.toFixed(4))} credits.` : '',
        ].filter(Boolean)
        return { content: [{ type: 'text', text: lines.join('\n') }], details: { images: saved, credits } }
      },
    })
  }
  return result
}

async function imageDirectory(cwd, requested) {
  const root = await realpath(cwd)
  const value = typeof requested === 'string' && requested.trim() ? requested.trim() : IMAGE_DIR
  const target = path.resolve(root, path.isAbsolute(value) ? path.relative(root, path.resolve(value)) : value)
  if (!inside(root, target)) throw new BuiltinError('save_dir must be inside the workspace.')
  await mkdir(target, { recursive: true })
  const canonical = await realpath(target)
  if (!inside(root, canonical)) throw new BuiltinError('save_dir must be inside the workspace.')
  return { root, absolute: canonical }
}

const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }

async function saveImages(dir, images) {
  const saved = []
  for (const image of images.slice(0, 8)) {
    if (typeof image?.data !== 'string') continue
    const mimeType = IMAGE_EXT[image.mimeType] ? image.mimeType : 'image/png'
    const base = (typeof image.name === 'string' ? path.basename(image.name) : '').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w.-]+/g, '-').slice(0, 80) || 'image'
    const data = Buffer.from(image.data, 'base64')
    let name = `${base}${IMAGE_EXT[mimeType]}`
    for (let attempt = 2; ; attempt++) {
      try {
        await writeFile(path.join(dir.absolute, name), data, { flag: 'wx' })
        break
      } catch (error) {
        if (error?.code !== 'EEXIST' || attempt > 99) throw error
        name = `${base}-${attempt}${IMAGE_EXT[mimeType]}`
      }
    }
    saved.push({ path: path.relative(dir.root, path.join(dir.absolute, name)).split(path.sep).join('/'), mimeType, size: data.length })
  }
  return saved
}
