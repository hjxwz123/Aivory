// Drawing home regression: the illustrated theme stays put while the page
// scrolls to the gallery; gallery tiles keep their place from skeleton to
// loaded image and when the next page arrives; tiles load thumbnails, never
// the originals.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'vite'
import puppeteer from 'puppeteer-core'

const executablePath = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path))
if (!executablePath) throw new Error('Set CHROME_PATH')
const output = process.env.OUTPUT_DIR || '/tmp/aivory-draw-gallery-check'
await mkdir(output, { recursive: true })

const SHAPES = [[1024, 1024], [1024, 1536], [1536, 1024], [896, 1152]]
const images = Array.from({ length: 45 }, (_, i) => {
  const [width, height] = SHAPES[i % SHAPES.length]
  const id = `img${String(i).padStart(2, '0')}`
  // img07 is an older file the server cannot measure: no size, no thumbnail.
  const measured = i !== 7
  return {
    id, conversation_id: `c${i}`, conversation_title: `Picture ${i}`, message_id: `m${i}`, filename: `${id}.png`,
    mime_type: 'image/png', size_bytes: 2_000_000, created_at: 1_780_000_000 - i * 60, url: `/api/artifacts/${id}`,
    ...(measured ? { width, height, thumb_url: `/api/artifacts/${id}/thumb` } : {}),
  }
})
const byId = new Map(images.map(img => [img.id, img]))
const svg = (img, label) => {
  const [w, h] = img.width ? [img.width, img.height] : [1200, 900]
  const hue = (Number(img.id.slice(3)) * 47) % 360
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="hsl(${hue} 45% 62%)"/><text x="40" y="120" font-family="sans-serif" font-size="90" fill="#102">${img.id} ${label}</text></svg>`
}

const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'warn' })
const requests = []
const errors = []
let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-background-networking', '--disable-dev-shm-usage'] })
  const page = await browser.newPage()
  page.setDefaultTimeout(180_000)
  page.on('pageerror', error => { errors.push(String(error)); console.error('pageerror:', String(error)) })
  page.on('console', message => { if (message.type() === 'error') console.error('console:', message.text()) })
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url())
    if (!url.pathname.startsWith('/api/')) return request.continue()
    requests.push(url.pathname + url.search)
    if (url.pathname === '/api/me/images') {
      const limit = Number(url.searchParams.get('limit')), offset = Number(url.searchParams.get('offset'))
      return setTimeout(() => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(images.slice(offset, offset + limit)) }), 400)
    }
    const thumb = /^\/api\/artifacts\/([^/]+)\/thumb$/.exec(url.pathname)
    const original = /^\/api\/artifacts\/([^/]+)$/.exec(url.pathname)
    const img = byId.get((thumb || original)?.[1])
    if (img) {
      const tiny = url.searchParams.get('w') === '32'
      const label = thumb ? (tiny ? 'tiny' : 'tile') : 'original'
      return setTimeout(() => request.respond({ status: 200, contentType: 'image/svg+xml', body: svg(img, label) }), tiny ? 150 : 1500)
    }
    request.respond({ status: 200, contentType: 'application/json', body: '{}' })
  })
  await page.setCacheEnabled(false)
  // The tiles' entrance rises 12px; measure layout without it.
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])

  for (const [width, height, columns] of [[1280, 860, 4], [390, 844, 2]]) {
    requests.length = 0
    await page.setViewport({ width, height })
    await page.goto(`${origin}/tests/browser/draw-gallery-harness.html?scene=observatory`, { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await page.waitForSelector('canvas[data-scene-art="observatory"]')
    // Measured against the home root, which does not scroll; the content
    // scrolls inside it.
    const scene = () => page.evaluate(() => {
      const r = document.querySelector('canvas[data-scene-art]').getBoundingClientRect()
      const root = document.querySelector('[data-window-home]').getBoundingClientRect()
      return { top: Math.round(r.top - root.top), height: Math.round(r.height), rootHeight: Math.round(root.height) }
    })
    const before = await scene()

    // Scroll down to the gallery; it loads once it is in view.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-home-scroll]')
      scroller.scrollTop = document.querySelector('[data-my-gallery]').offsetTop - 40
    })
    await page.waitForFunction(() => document.querySelectorAll('[data-gallery-tile]').length > 0)
    const rects = () => page.evaluate(() => {
      const scroller = document.querySelector('[data-home-scroll]')
      return Object.fromEntries([...document.querySelectorAll('[data-gallery-tile]')].map(el => {
        const r = el.getBoundingClientRect()
        return [el.dataset.galleryTile, [Math.round(r.left), Math.round(r.top + scroller.scrollTop), Math.round(r.width), Math.round(r.height)]]
      }))
    })
    const early = await rects()
    await page.screenshot({ path: `${output}/draw-${width}-early.png` })
    const after = await scene()
    assert.ok(await page.evaluate(() => document.querySelector('[data-home-scroll]').scrollTop > 200), 'the content scrolled')
    assert.deepEqual(after, before, `the theme illustration must stay in place while scrolling (${width}px)`)
    assert.equal(after.height, after.rootHeight, 'the illustration fills the home screen')

    // Let the visible tiles finish loading, then compare their boxes.
    await page.waitForFunction(() => [...document.querySelectorAll('[data-gallery-tile]')].slice(0, 8)
      .every(el => [...el.querySelectorAll('img')].some(img => img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity === '1')))
    await new Promise(resolve => setTimeout(resolve, 700))
    const loaded = await rects()
    for (const [id, box] of Object.entries(early)) {
      assert.deepEqual(loaded[id], box, `${id} moved while loading (${width}px)`)
    }
    await page.screenshot({ path: `${output}/draw-${width}-loaded.png` })
    await new Promise(resolve => setTimeout(resolve, 2500))
    await page.screenshot({ path: `${output}/draw-${width}-sharp.png` })
    const columnLefts = new Set(Object.values(loaded).map(box => box[0]))
    assert.equal(columnLefts.size, columns, `${columns} columns at ${width}px`)

    // The next page must not move tiles that are already there.
    const firstPage = await rects()
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-home-scroll]')
      scroller.scrollTop = scroller.scrollHeight
    })
    await page.waitForFunction(count => document.querySelectorAll('[data-gallery-tile]').length > count, {}, Object.keys(firstPage).length)
    const secondPage = await rects()
    for (const [id, box] of Object.entries(firstPage)) {
      assert.deepEqual(secondPage[id], box, `${id} moved when the next page loaded (${width}px)`)
    }

    const originals = requests.filter(path => /^\/api\/artifacts\/[^/]+$/.test(path))
    assert.deepEqual([...new Set(originals)], ['/api/artifacts/img07'], 'only the unmeasured file loads its original')
    assert.ok(requests.some(path => path.endsWith('/thumb?w=32')), 'tiny previews are requested')
    assert.ok(requests.some(path => path.endsWith('/thumb?w=512')), 'tile thumbnails are requested')
    console.log(`${width}px: scene fixed, ${Object.keys(secondPage).length} tiles stable in ${columns} columns`)
  }
  assert.deepEqual(errors, [])
  console.log(`draw gallery check passed; screenshots in ${output}`)
} finally {
  await browser?.close()
  await server.close()
}
