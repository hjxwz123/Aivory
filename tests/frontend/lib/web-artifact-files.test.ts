import { describe, expect, it } from 'vitest'
import { htmlReferences, htmlTitle, inlineHtmlAssets, isHtmlCode, matchHtmlAssets } from '@/lib/web-artifact-files'

const page = `<!doctype html><html><head><title> Pomodoro  timer </title>
<link rel="stylesheet" href="./style.css"><link rel="stylesheet" href="https://cdn.example.com/x.css">
</head><body><script type="module" src="app.js?v=2"></script><script src="/root.js"></script><script src="../up.js"></script></body></html>`

describe('web artifact files', () => {
  it('lists only the stylesheets and scripts beside the page', () => {
    expect(htmlReferences(page)).toEqual({ css: ['style.css'], js: ['app.js'] })
    expect(htmlTitle(page)).toBe('Pomodoro timer')
    expect(isHtmlCode(page)).toBe(true)
    expect(isHtmlCode('body{}', 'css')).toBe(false)
  })

  it('matches named blocks first, then unnamed blocks of the same language in order', () => {
    const assets = matchHtmlAssets(page, [
      { lang: 'html', code: page },
      { lang: 'javascript', code: '// app.js\nstart()' },
      { lang: 'css', code: 'body{margin:0}' },
      { lang: 'python', code: 'print(1)' },
    ])
    expect(assets).toEqual([
      { path: 'style.css', kind: 'css', content: 'body{margin:0}' },
      { path: 'app.js', kind: 'js', content: '// app.js\nstart()' },
    ])
    const named = matchHtmlAssets('<link rel="stylesheet" href="css/theme.css">', [
      { lang: 'css', code: 'a{}' },
      { lang: 'css', code: '/* theme.css */\nb{}' },
    ])
    expect(named).toEqual([{ path: 'css/theme.css', kind: 'css', content: '/* theme.css */\nb{}' }])
    expect(matchHtmlAssets('<p>no files</p>', [{ lang: 'css', code: 'a{}' }])).toEqual([])
  })

  it('inlines the files for the in-app preview and keeps the rest untouched', () => {
    const html = inlineHtmlAssets(page, [
      { path: 'style.css', kind: 'css', content: 'body{}' },
      { path: 'app.js', kind: 'js', content: 'if (a) document.write("</script>")' },
    ])
    expect(html).toContain('<style data-aivory-file="style.css">\nbody{}\n</style>')
    expect(html).toContain('<script type="module" data-aivory-file="app.js">\nif (a) document.write("<\\/script>")\n</script>')
    expect(html).toContain('href="https://cdn.example.com/x.css"')
    expect(html).toContain('<script src="/root.js"></script>')
  })
})
