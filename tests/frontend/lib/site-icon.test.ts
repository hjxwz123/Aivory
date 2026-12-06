import { describe, expect, it } from 'vitest'
import { siteFaviconURL, siteMonogram, siteName, siteShortName } from '@/lib/site-icon'

describe('site labels', () => {
  it('shortens hosts to a brand-like name', () => {
    expect(siteShortName('en.wikipedia.org')).toBe('wikipedia')
    expect(siteShortName('www.japan-guide.com')).toBe('japan-guide')
    expect(siteShortName('www.bbc.co.uk')).toBe('bbc')
    expect(siteShortName('news.sina.com.cn')).toBe('sina')
    expect(siteShortName('https://zhuanlan.zhihu.com/p/1')).toBe('zhihu')
    expect(siteShortName('localhost')).toBe('localhost')
    expect(siteShortName('10.0.0.1')).toBe('10.0.0.1')
  })

  it('derives icons, names and monograms safely', () => {
    expect(siteFaviconURL('http://example.test/a/b?c')).toBe('https://example.test/favicon.ico')
    expect(siteFaviconURL('javascript:alert(1)')).toBeNull()
    expect(siteFaviconURL(undefined)).toBeNull()
    expect(siteName('https://www.example.test/x')).toBe('example.test')
    expect(siteName('https://a.test', 'www.b.test')).toBe('b.test')
    expect(siteMonogram('www.zhihu.com').letter).toBe('Z')
    expect(siteMonogram('知乎.com').letter).toBe('知')
    expect(siteMonogram('a.test').hue).toBe(siteMonogram('a.test').hue)
  })
})
