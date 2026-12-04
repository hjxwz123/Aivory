/**
 * Chat replies often split a page into separate code blocks — the HTML, a
 * stylesheet and a script it loads by name. These helpers find the blocks an
 * HTML block references, so the page can be published as a multi-file
 * Artifact and previewed in the app (where the files are inlined).
 */

export interface CodeSibling {
  lang?: string
  code: string
}

export interface WebArtifactAsset {
  path: string
  kind: 'css' | 'js'
  content: string
}

const CSS_LANGS = new Set(['css'])
const JS_LANGS = new Set(['js', 'javascript', 'mjs', 'jsx'])
const STYLESHEET = /<link\b[^>]*?\brel\s*=\s*["']?stylesheet["']?[^>]*>/gi
const SCRIPT = /<script\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>\s*<\/script>/gi
const HREF = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i
/** `/* style.css *\/`, `// app.js`, `<!-- x -->` naming the file on the first line. */
const NAME_COMMENT = /^\s*(?:\/\*+|\/\/+|<!--)\s*(?:file(?:name)?\s*[:：]\s*)?([\w./-]+\.(?:css|m?js|jsx))\s*(?:\*+\/|-->)?\s*$/i

function isLocal(reference: string): boolean {
  if (!reference || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#|data:)/i.test(reference)) return false
  // Only files beside the page or below it can be published with it.
  return !cleanPath(reference).split('/').some((segment) => segment === '..' || segment === '' || segment.startsWith('.'))
}

const HTML_LANGS = new Set(['html', 'htm', 'xhtml'])

/** A fenced block is HTML when tagged so, or (untagged) when it reads like a document. */
export function isHtmlCode(code: string, lang?: string): boolean {
  if (lang) return HTML_LANGS.has(lang.toLowerCase())
  return /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(code)
}

/** Whether two asset lists carry the same files (for memo boundaries). */
export function sameAssets(a: readonly WebArtifactAsset[] = [], b: readonly WebArtifactAsset[] = []): boolean {
  return a.length === b.length && a.every((asset, index) => asset.path === b[index].path && asset.content === b[index].content)
}

function cleanPath(reference: string): string {
  return reference.split(/[?#]/)[0].replace(/^\.\//, '')
}

function kindOf(lang?: string): 'css' | 'js' | null {
  const value = (lang ?? '').toLowerCase()
  if (CSS_LANGS.has(value) || value.endsWith('.css')) return 'css'
  if (JS_LANGS.has(value) || /\.m?jsx?$/.test(value)) return 'js'
  return null
}

/** The file name a block declares: its info string ("style.css") or a first-line comment. */
function declaredName(sibling: CodeSibling): string {
  const lang = sibling.lang ?? ''
  if (/\.(?:css|m?js|jsx)$/i.test(lang)) return cleanPath(lang)
  const first = sibling.code.split('\n', 1)[0]
  const match = NAME_COMMENT.exec(first)
  return match ? cleanPath(match[1]) : ''
}

const baseName = (value: string) => value.slice(value.lastIndexOf('/') + 1)

/** Local stylesheets and scripts the page loads, in document order. */
export function htmlReferences(html: string): { css: string[]; js: string[] } {
  const css: string[] = []
  const js: string[] = []
  for (const tag of html.matchAll(STYLESHEET)) {
    const href = HREF.exec(tag[0])
    const value = href ? href[1] ?? href[2] ?? href[3] : ''
    if (isLocal(value)) css.push(cleanPath(value))
  }
  for (const match of html.matchAll(SCRIPT)) {
    const value = match[1] ?? match[2] ?? match[3]
    if (isLocal(value)) js.push(cleanPath(value))
  }
  return { css: [...new Set(css)], js: [...new Set(js)] }
}

/**
 * The sibling blocks behind each reference: a block naming the file wins;
 * otherwise unnamed blocks of the right language are matched in order.
 */
export function matchHtmlAssets(html: string, siblings: readonly CodeSibling[]): WebArtifactAsset[] {
  const references = htmlReferences(html)
  if (!references.css.length && !references.js.length) return []
  const assets: WebArtifactAsset[] = []
  for (const kind of ['css', 'js'] as const) {
    const candidates = siblings.filter((sibling) => kindOf(sibling.lang) === kind && sibling.code.trim())
    const named = new Map<string, CodeSibling>()
    for (const candidate of candidates) {
      const name = declaredName(candidate)
      if (name && !named.has(name)) named.set(name, candidate)
    }
    const used = new Set<CodeSibling>()
    const pending: string[] = []
    for (const path of references[kind]) {
      const match = named.get(path) ?? [...named].find(([name]) => baseName(name) === baseName(path))?.[1]
      if (match && !used.has(match)) {
        used.add(match)
        assets.push({ path, kind, content: match.code })
      } else {
        pending.push(path)
      }
    }
    const unnamed = candidates.filter((candidate) => !used.has(candidate) && !declaredName(candidate))
    pending.forEach((path, index) => {
      if (unnamed[index]) assets.push({ path, kind, content: unnamed[index].code })
    })
  }
  return assets
}

/** For the in-app preview (a single srcdoc document): the referenced files inline. */
export function inlineHtmlAssets(html: string, assets: readonly WebArtifactAsset[]): string {
  if (!assets.length) return html
  const byPath = new Map(assets.map((asset) => [asset.path, asset]))
  const escapeStyle = (value: string) => value.replace(/<\/style/gi, '<\\/style')
  const escapeScript = (value: string) => value.replace(/<\/script/gi, '<\\/script')
  return html
    .replace(STYLESHEET, (tag) => {
      const href = HREF.exec(tag)
      const asset = byPath.get(cleanPath(href ? href[1] ?? href[2] ?? href[3] : ''))
      return asset ? `<style data-aivory-file="${asset.path}">\n${escapeStyle(asset.content)}\n</style>` : tag
    })
    .replace(SCRIPT, (tag, a?: string, b?: string, c?: string) => {
      const asset = byPath.get(cleanPath(a ?? b ?? c ?? ''))
      if (!asset) return tag
      const module = /\btype\s*=\s*["']?module/i.test(tag) ? ' type="module"' : ''
      return `<script${module} data-aivory-file="${asset.path}">\n${escapeScript(asset.content)}\n</script>`
    })
}

/** The page's <title>, for naming its Artifact. */
export function htmlTitle(html: string): string {
  const match = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html)
  return match ? match[1].replace(/\s+/g, ' ').trim() : ''
}
