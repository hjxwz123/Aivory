import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'vite'
import puppeteer from 'puppeteer-core'

const executablePath = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path))
if (!executablePath) throw new Error('Set CHROME_PATH')
const outputDirectory = process.env.AIVORY_SHARE_TEST_OUTPUT_DIR || 'node_modules/.cache/aivory-conversation-share'
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'warn' })
let browser
try {
  await server.listen()
  await mkdir(outputDirectory, { recursive: true })
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => { if (message.type() === 'error') console.log('Browser error:', message.text()) })
  page.setDefaultTimeout(60_000)
  await page.setRequestInterception(true)
  const shareRequests = []
  let printedHTML = ''
  let pdfRequests = 0
  const exportMetrics = []
  const nestedImage = await readFile(new URL('../../public/icon-512.png', import.meta.url))
  await page.exposeFunction('recordExportMetric', value => exportMetrics.push(value))
  await page.evaluateOnNewDocument(() => window.addEventListener('aivory:conversation-export', event => window.recordExportMetric(event.detail)))
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.hostname === 'images.example.test') return request.respond({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: nestedImage })
    if (!url.pathname.startsWith('/api/')) return request.continue()
    if (url.pathname.endsWith('/export/pdf')) {
      void (async () => {
        pdfRequests++
        printedHTML = JSON.parse(request.postData()).html
        const printPage = await browser.newPage()
        try {
          await printPage.setJavaScriptEnabled(false)
          await printPage.setRequestInterception(true)
          printPage.on('request', resource => resource.url().startsWith('data:') || resource.url() === 'about:blank' ? resource.continue() : resource.abort())
          await printPage.setContent(printedHTML, { waitUntil: 'load' })
          const bytes = await printPage.pdf({ format: 'A4', printBackground: true })
          await request.respond({ status: 200, contentType: 'application/pdf', body: Buffer.from(bytes) })
        } catch (error) { await request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: String(error) }) }) }
        finally { await printPage.close() }
      })()
      return
    }
    if (url.pathname.endsWith('/share')) {
      shareRequests.push(request.method())
      return request.respond({ status: 200, contentType: 'application/json', body: '{"share":null}' })
    }
    const body = url.pathname.startsWith('/api/notifications') ? '{"notifications":[],"total":0}' : '[]'
    request.respond({ status: 200, contentType: 'application/json', body })
  })
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${origin}/tests/browser/conversation-image-harness.html`)
  await page.waitForSelector('[data-message-id="first-assistant"]')
  const item = async (label, selector = '[role="menuitem"]') => {
    await page.waitForFunction((text, sel) => Array.from(document.querySelectorAll(sel)).some(node => node.textContent.trim() === text), {}, label, selector)
    const handle = await page.evaluateHandle((text, sel) => Array.from(document.querySelectorAll(sel)).find(node => node.textContent.trim() === text), label, selector)
    if (!handle.asElement()) console.log('Available actions', await page.$$eval(selector, nodes => nodes.map(node => node.textContent)))
    assert(handle.asElement(), `Missing action ${label}`)
    return handle.asElement()
  }
  const chooseShareOption = async (label, text) => {
    await page.click(`[data-image-share-toolbar] button[role="combobox"][aria-label="${label}"]`)
    await page.waitForSelector('[role="listbox"]')
    assert.equal(await page.$$eval('[role="option"]', options => options.filter(option => option.textContent.trim() === 'JSON').length), 0)
    await (await item(text, '[role="option"]')).click()
    await page.waitForFunction(() => !document.querySelector('[role="listbox"]'))
  }
  const openDesktopShare = async label => {
    await page.click('header button[aria-label="Conversation actions"]')
    await (await item('Share')).press('ArrowRight')
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="menuitem"]')).some(e => e.textContent.trim() === 'Share as image'))
    for (const format of ['PDF', 'TXT']) assert(await item(`Share as ${format}`))
    assert.equal(await page.$$eval('[role="menuitem"]', nodes => nodes.filter(node => node.textContent.trim() === 'Share as JSON').length), 0)
    // The submenu focuses its first item asynchronously after ArrowRight.
    // Target the selected action even if that focus change is still pending.
    await (await item(label)).evaluate(node => node.click())
    await page.waitForFunction(() => !document.querySelector('[role="menu"]'))
  }
  await openDesktopShare('Share as link')
  await page.waitForSelector('[role="dialog"]')
  assert(shareRequests.includes('GET'), 'link sharing must keep the existing API')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))
  const composer = '[data-vt-composer] [contenteditable="true"]'
  await page.type(composer, 'Keep this composer draft')
  await openDesktopShare('Share as image')
  await page.waitForSelector('[data-image-share-toolbar]')
  assert.equal(await page.$$eval('[data-image-share-toolbar] select', nodes => nodes.length), 0, 'sharing uses custom controls')
  await page.click('[data-image-share-toolbar] button[aria-label="File format"]')
  await page.waitForSelector('[role="listbox"] [role="option"]:focus')
  await page.$eval('[role="listbox"]', async node => { await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  await page.screenshot({ path: `${outputDirectory}/format-menu-desktop.png` })
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[role="listbox"]'))
  assert(await page.$('[data-image-share-toolbar]'), 'Escape closes the select before leaving selection mode')
  assert.equal(await page.$$eval('[data-image-share-row] > input[type="checkbox"]', nodes => nodes.length), 5)
  assert.equal(await page.$$eval('[data-image-share-row] > input:checked', nodes => nodes.length), 0)
  await page.click('[data-image-share-row="first-user"] > input')
  await page.click('[data-image-share-row="first-assistant"] > input')
  await page.evaluate(() => window.__IMAGE_SHARE__.failNextCapture())
  const generate = await item('Generate image', '[data-image-share-toolbar] button')
  await generate.click()
  await page.waitForFunction(() => document.body.textContent.includes('Could not generate the image.'), { timeout: 15000 }).catch(async error => { console.log('Export failure state:', await page.evaluate(() => document.body.innerText)); throw error })
  assert.equal(await page.$$eval('[data-image-share-row] > input:checked', nodes => nodes.length), 2, 'retain selection after failed encoding')
  assert.equal(await page.$$eval('[data-image-share-preview]', nodes => nodes.length), 0)
  await (await item('Generate image', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-image-share-preview] img')
  await page.waitForFunction(() => document.querySelector('[data-image-share-preview] img')?.naturalWidth > 0)
  const text = await page.evaluate(() => window.__IMAGE_EXPORT_TEXT__)
  assert.match(text, /帮我比较/)
  assert.match(text, /Selected answer/)
  assert.doesNotMatch(text, /EXCLUDED PRIVATE/)
  assert(text.indexOf('帮我比较') < text.indexOf('Selected answer'), 'selection must retain conversation order')
  const pixels = await page.$eval('[data-image-share-preview] img', image => {
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const bg = data.slice(0, 3)
    let content = 0, logo = 0
    for (let y = 64; y < canvas.height - 64; y += 3) for (let x = 64; x < canvas.width - 64; x += 3) {
      const i = (y * canvas.width + x) * 4
      if (Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) > 45) { content++; if (y < 128 && x < 330) logo++ }
    }
    return { width: canvas.width, height: canvas.height, content, logo }
  })
  assert.equal(pixels.width, 1140, 'standard quality is the faster default')
  assert(pixels.height > 600 && pixels.height < 11000)
  assert(pixels.content > 1000, JSON.stringify(pixels))
  assert(pixels.logo > 50, 'Logo and wordmark must appear in the actual PNG')
  await page.screenshot({ path: `${outputDirectory}/preview-light.png` })
  const downloadDir = `${outputDirectory}/download-${Date.now()}`
  await mkdir(downloadDir, { recursive: true })
  const session = await page.createCDPSession()
  await session.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
  await (await item('Save image', '[data-image-share-preview] button')).click()
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await readdir(downloadDir)).some(name => name.endsWith('.png'))) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  const png = (await readdir(downloadDir)).find(name => name.endsWith('.png'))
  assert(png, 'Save must download a PNG file')
  const bytes = await readFile(`${downloadDir}/${png}`)
  assert.deepEqual(Array.from(bytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10])
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-image-share-toolbar]'))
  assert.equal(await page.$eval(composer, node => node.textContent), 'Keep this composer draft')
  // Mobile uses a second level inside its action sheet, not a desktop hover menu.
  await page.setViewport({ width: 390, height: 844 })
  await page.waitForSelector('header button[aria-label="More"]')
  await page.click('header button[aria-label="More"]')
  await page.waitForSelector('[role="dialog"]')
  await page.$eval('[role="dialog"]', async node => { await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  await (await item('Share', '[role="dialog"] button')).click()
  for (const format of ['PDF', 'TXT']) assert(await item(`Share as ${format}`, '[role="dialog"] button'))
  assert.equal(await page.$$eval('[role="dialog"] button', nodes => nodes.filter(node => node.textContent.trim() === 'Share as JSON').length), 0)
  await (await item('Share as image', '[role="dialog"] button')).click()
  await page.waitForSelector('[data-image-share-toolbar]')
  for (const theme of ['light', 'dark']) for (const language of ['en', 'zh', 'zh-Hant', 'ja', 'fr']) {
    await page.evaluate((theme, language) => { window.__IMAGE_SHARE__.setTheme(theme); return window.__IMAGE_SHARE__.setLanguage(language) }, theme, language)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${theme}/${language} horizontal overflow`)
    assert(await page.$eval('[data-image-share-toolbar]', node => node.getBoundingClientRect().bottom <= innerHeight + 1), 'Toolbar must stay in viewport')
  }
  await page.evaluate(() => window.__IMAGE_SHARE__.setLanguage('en'))
  await page.screenshot({ path: `${outputDirectory}/select-mobile-dark.png` })
  await page.click('[data-image-share-row="visual-assistant"] > input')
  await chooseShareOption('Image quality', 'High definition')
  await (await item('Generate image', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-image-share-preview] img')
  await page.waitForFunction(() => document.querySelector('[data-image-share-preview] img')?.naturalWidth === 1520)
  const exportedTable = await page.evaluate(() => window.__TABLE_EXPORT__)
  assert(exportedTable, 'The shared PNG must include the complex table')
  assert(exportedTable.tableWidth <= exportedTable.parentWidth + 1, JSON.stringify(exportedTable))
  assert(exportedTable.nameWidth > exportedTable.scoreWidth * 3.5, JSON.stringify(exportedTable))
  assert.equal(exportedTable.columnSpan, 6)
  assert.equal(exportedTable.rowSpan, 2)
  assert.equal(exportedTable.columns, 6)
  assert.equal(exportedTable.expanded, true)
  assert.match(exportedTable.total, /全部通过/)
  const exportedSVG = await page.evaluate(() => window.__SVG_EXPORT__)
  assert(exportedSVG?.width > 0 && exportedSVG?.height > 0, 'The exported tree must include nested SVG drawings')
  const svgColorPixels = await page.$eval('[data-image-share-preview] img', (image, bounds) => {
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
    const scale = canvas.width / bounds.rootWidth
    const data = context.getImageData(Math.floor(bounds.x * scale), Math.floor(bounds.y * scale), Math.ceil(bounds.width * scale), Math.ceil(bounds.height * scale)).data
    let green = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 1] > data[i] + 10 && data[i + 1] > data[i + 2] + 5) green++
    return green
  }, exportedSVG)
  assert(svgColorPixels > 20, 'Nested SVG gradients and local references must survive actual PNG export')
  const complexPNG = await page.$eval('[data-image-share-preview] img', async image => Array.from(new Uint8Array(await (await fetch(image.src)).arrayBuffer())))
  await writeFile(`${outputDirectory}/export-complex-table.png`, Buffer.from(complexPNG))
  const chartColorPixels = await page.$eval('[data-image-share-preview] img', image => {
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    let accent = 0
    for (let index = 0; index < pixels.length; index += 4) if (pixels[index] > 100 && pixels[index + 2] > pixels[index] + 20 && pixels[index + 2] > pixels[index + 1] + 30) accent++
    return accent
  })
  assert(chartColorPixels > 3000, 'dark-theme SVG chart bars must retain the accent color')
  await page.$eval('[data-image-share-preview]', async node => { await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  await page.screenshot({ path: `${outputDirectory}/preview-dark.png` })
  await (await item('Change selection', '[data-image-share-preview] button')).click()
  assert.equal(await page.$eval('[data-image-share-row="visual-assistant"] > input', node => node.checked), true)
  await page.evaluate(() => window.__IMAGE_SHARE__.addLongMessage())
  await (await item('Clear', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-image-share-row="long-answer"] > input')
  const diagramSelector = '[data-message-id="long-answer"] .gui-markup-svg[aria-label="Career path"]'
  await page.waitForSelector(diagramSelector)
  for (const width of [1280, 390]) {
    await page.setViewport({ width, height: 844 })
    await page.$eval(diagramSelector, svg => svg.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const drawing = await page.$eval(diagramSelector, svg => {
      const box = svg.getBoundingClientRect()
      const parent = svg.parentElement.getBoundingClientRect()
      return { width: box.width, height: box.height, parent: parent.width, center: (box.left + box.right - parent.left - parent.right) / 2 }
    })
    assert(drawing.width > 200 && drawing.width <= drawing.parent && drawing.height <= 541, JSON.stringify(drawing))
    assert(Math.abs(drawing.center) <= 1 && Math.abs(drawing.width / drawing.height - 340 / 460) < .001, JSON.stringify(drawing))
    await (await page.$(diagramSelector)).screenshot({ path: `${outputDirectory}/career-${width}.png` })
  }
  await page.click('[data-image-share-row="first-user"] > input')
  await page.click('[data-image-share-row="long-answer"] > input')
  await (await item('Generate image', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-image-share-preview] img')
  await page.waitForFunction(() => document.querySelector('[data-image-share-preview] img')?.naturalHeight > 16384)
  assert.equal(await page.$$eval('[data-image-share-preview] img', nodes => nodes.length), 1, 'long replies must produce only one image')
  assert.equal(await page.$$eval('[data-image-share-preview] button[aria-label="Next image"]', nodes => nodes.length), 0)
  const layout = await page.evaluate(() => window.__LONG_EXPORT__)
  assert(layout.top > 16384, 'The generated diagram must be beyond the former canvas limit')
  assert(layout.panel?.height >= 140, 'The isolated HTML block must render both the HTML and canvas')
  assert.equal(await page.$$eval('body > iframe[sandbox]', frames => frames.length), 0, 'Temporary image sandboxes must be removed')
  const panelPixels = await page.$eval('[data-image-share-preview] img', (image, panel) => {
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = Math.ceil(panel.height)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, -Math.floor(panel.top))
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data
    let html = 0, drawing = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 10 && data[i + 1] > 210 && data[i + 2] > 110) html++
      if (data[i] > 220 && data[i + 1] < 85 && data[i + 2] < 20) drawing++
    }
    return { html, drawing }
  }, layout.panel)
  assert(panelPixels.html > 20000 && panelPixels.drawing > 12000, JSON.stringify(panelPixels))
  assert(await page.$eval('[data-image-share-preview] img', (image, height) => image.naturalWidth === 760 && image.naturalHeight === height, layout.height), 'PNG must match the full measured layout')
  const diagramPixels = await page.$eval('[data-image-share-preview] img', (image, layout) => {
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = Math.ceil(layout.bottom - layout.top)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, -Math.floor(layout.top))
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    const blue = [0, 0]
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 2] > 200 && pixels[i] < 60 && pixels[i + 1] < 130) blue[i < pixels.length / 2 ? 0 : 1]++
    }
    return blue
  }, layout)
  assert(diagramPixels.every(count => count > 1000), 'Both ends of the diagram must be visible in the decoded long PNG')
  assert.match(await page.evaluate(() => window.__IMAGE_EXPORT_TEXT__), /FINAL PARAGRAPH/, 'the final paragraph must be included')
  const bottomContent = await page.$eval('[data-image-share-preview] img', image => {
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth; canvas.height = 135
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, canvas.height - image.naturalHeight)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    let content = 0
    for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i] - pixels[0]) + Math.abs(pixels[i + 1] - pixels[1]) + Math.abs(pixels[i + 2] - pixels[2]) > 45) content++
    return content
  })
  assert(bottomContent > 400, 'the final paragraph below the diagram must be visible in the PNG')
  await page.screenshot({ path: `${outputDirectory}/preview-long.png` })
  // All formats reuse the same selection and never request a full message tree.
  await (await item('Change selection', '[data-image-share-preview] button')).click()
  await (await item('Clear', '[data-image-share-toolbar] button')).click()
  await page.click('[data-image-share-row="first-user"] > input')
  await page.click('[data-image-share-row="first-assistant"] > input')
  const waitForDownload = async extension => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const filename = (await readdir(downloadDir)).find(name => name.endsWith(extension))
      if (filename) return filename
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.fail(`Missing ${extension} download`)
  }
  await chooseShareOption('File format', 'TXT')
  await (await item('Generate file', '[data-image-share-toolbar] button')).click()
  await page.waitForFunction(() => document.querySelector('[data-share-text-preview]')?.textContent.includes('Selected answer'))
  const plainText = await page.$eval('[data-share-text-preview]', node => node.textContent)
  assert.match(plainText, /帮我比较/)
  assert.match(plainText, /const example/)
  assert.doesNotMatch(plainText, /EXCLUDED PRIVATE|```|\*\*bold/)
  await (await item('Save file', '[data-image-share-preview] button')).click()
  assert.match(await readFile(`${downloadDir}/${await waitForDownload('.txt')}`, 'utf8'), /帮我比较/)
  await (await item('Change selection', '[data-image-share-preview] button')).click()
  await page.click('[data-image-share-row="visual-assistant"] > input')
  await chooseShareOption('File format', 'PDF')
  await (await item('Generate file', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-share-format="pdf"] canvas')
  assert.equal(pdfRequests, 1)
  assert.match(printedHTML, /帮我比较/)
  assert.match(printedHTML, /Selected answer/)
  assert.match(printedHTML, /colspan="6"/)
  assert.match(printedHTML, /rowspan="2"/)
  assert.match(printedHTML, /课程成绩单/)
  const printedTable = await page.evaluate(html => {
    const table = new DOMParser().parseFromString(html, 'text/html').querySelector('.gui-markup-table > table')
    return { width: table.style.width, priority: table.style.getPropertyPriority('width'), firstColumnWidth: table.querySelector('col').style.width }
  }, printedHTML)
  assert.equal(printedTable.width, '100%')
  assert.equal(printedTable.priority, 'important')
  assert.match(printedTable.firstColumnWidth, /%$/)
  assert.doesNotMatch(printedHTML, /EXCLUDED PRIVATE|FINAL PARAGRAPH/)
  await (await item('Save file', '[data-image-share-preview] button')).click()
  const pdfFile = await waitForDownload('.pdf')
  assert.equal((await readFile(`${downloadDir}/${pdfFile}`)).subarray(0, 5).toString(), '%PDF-')
  // PDF.js extracts actual saved PDF bytes, including Chinese and code text.
  const savedPDF = Array.from(await readFile(`${downloadDir}/${pdfFile}`))
  const extracted = await page.evaluate(async bytes => {
    const pdfjs = await import('/node_modules/.vite/deps/pdfjs-dist.js')
    pdfjs.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/build/pdf.worker.min.mjs'
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise
    const pages = []
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index)
      const viewport = page.getViewport({ scale: 1.5 })
      const canvas = document.createElement('canvas'); canvas.width = viewport.width; canvas.height = viewport.height
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
      pages.push({ text: (await page.getTextContent()).items.map(item => item.str || '').join(' '), image: canvas.toDataURL('image/png') })
    }
    await pdf.destroy()
    return pages
  }, savedPDF)
  for (const [index, rendered] of extracted.entries()) await writeFile(`${outputDirectory}/pdf-page-${index + 1}.png`, Buffer.from(rendered.image.split(',')[1], 'base64'))
  const pdfText = extracted.map(page => page.text).join('\n')
  // PDF text items may split ligatures and CJK radicals across font subsets.
  const searchableText = pdfText.normalize('NFKC').replace(/\s+/g, '')
  assert.match(searchableText, /帮我比较/)
  assert.match(searchableText, /Selectedanswer/)
  assert.match(searchableText, /constexample/)
  assert.doesNotMatch(pdfText, /EXCLUDED PRIVATE/)
  await page.screenshot({ path: `${outputDirectory}/preview-pdf-mobile.png` })
  assert(exportMetrics.some(metric => metric.format === 'image' && metric.timings.total > 0))
  await (await item('Change selection', '[data-image-share-preview] button')).click()
  await chooseShareOption('File format', 'Image')
  await (await item('Generate image', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-image-share-preview] img')
  const capturesBefore = exportMetrics.filter(metric => metric.format === 'image').length
  await (await item('Change selection', '[data-image-share-preview] button')).click()
  await (await item('Generate image', '[data-image-share-toolbar] button')).click()
  await page.waitForSelector('[data-image-share-preview] img')
  assert.equal(exportMetrics.filter(metric => metric.format === 'image').length, capturesBefore, 'identical selection must reuse the generated PNG')
  console.log('Export metrics:', JSON.stringify(exportMetrics))
  await page.evaluate(() => window.__IMAGE_SHARE__.changeAccount())
  await page.waitForFunction(() => !document.querySelector('[data-image-share-preview]') && !document.querySelector('[data-image-share-toolbar]'))
  assert.deepEqual(errors, [])
  console.log('PASS: nested link/image menus, message selection/order/exclusion, failed encoding/retry, real PNG/logo/download, composer draft retention, charts/forms, complete single long image, custom format/quality selects, no JSON share option, TXT/PDF files and downloads, searchable Chinese PDF text, cached PNG, mobile and 10 theme/language combinations, account isolation')
} finally {
  await browser?.close()
  server.httpServer?.closeAllConnections()
  await server.close()
}
