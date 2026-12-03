import { describe, expect, it } from 'vitest'
import {
  ADMIN_NAV_GROUPS,
  ADMIN_NAV_SECTIONS,
  adminNavGroupActive,
  adminNavGroupForPath,
  adminNavItemActive,
  searchAdminNav,
  underAdminPath,
} from '@/lib/admin-navigation'

function activeItemPath(path: string): string | undefined {
  return adminNavGroupForPath(path)?.items.find((item) => adminNavItemActive(path, item))?.to
}

describe('administrator navigation', () => {
  it('keeps stable group destinations and unique tab routes', () => {
    const itemPaths = ADMIN_NAV_GROUPS.flatMap((group) => group.items.map((item) => item.to))

    expect(ADMIN_NAV_GROUPS.map((group) => [group.key, group.to])).toEqual([
      ['ai', '/admin/channels'],
      ['assistant', '/admin/settings/system-prompts'],
      ['capabilities', '/admin/skills'],
      ['creative', '/admin/image-styles'],
      ['access', '/admin/users'],
      ['billing', '/admin/user-groups'],
      ['operations', '/admin/analytics'],
      ['site', '/admin/announcement'],
      ['platform', '/admin/storage'],
      ['logs', '/admin/logs/usage'],
    ])
    expect(new Set(itemPaths).size).toBe(itemPaths.length)
    for (const group of ADMIN_NAV_GROUPS) {
      expect(group.items.some((item) => item.to === group.to)).toBe(true)
    }
  })

  it.each([
    ['/admin/settings/model-policy', 'ai'],
    ['/admin/settings/context-memory', 'assistant'],
    ['/admin/moderation', 'assistant'],
    ['/admin/mcp', 'capabilities'],
    ['/admin/ai-ppt', 'creative'],
    ['/admin/audio', 'creative'],
    ['/admin/settings/registration', 'access'],
    ['/admin/credits', 'billing'],
    ['/admin/payment-channels', 'billing'],
    ['/admin/payment-methods', 'billing'],
    ['/admin/payment-orders', 'billing'],
    ['/admin/files', 'operations'],
    ['/admin/conversation-shares', 'operations'],
    ['/admin/logs/usage', 'logs'],
    ['/admin/logs/audit', 'logs'],
    ['/admin/settings/email', 'site'],
    ['/admin/settings/legal', 'site'],
    ['/admin/settings/desktop', 'site'],
    ['/admin/storage', 'platform'],
    ['/admin/settings/logging', 'platform'],
    ['/admin/backup', 'platform'],
  ])('maps %s to the %s group', (path, groupKey) => {
    expect(adminNavGroupForPath(path)?.key).toBe(groupKey)
  })

  it('keeps model and user drill-down routes on their parent tabs', () => {
    expect(adminNavGroupForPath('/admin/models/model-1')?.key).toBe('ai')
    expect(activeItemPath('/admin/ai-ppt')).toBe('/admin/ai-ppt')
    expect(activeItemPath('/admin/models/model-1')).toBe('/admin/models')

    expect(adminNavGroupForPath('/admin/model-tags')?.key).toBe('ai')
    expect(activeItemPath('/admin/model-tags')).toBe('/admin/models')

    expect(adminNavGroupForPath('/admin/users/user-1/conversations/chat-1')?.key).toBe('access')
    expect(activeItemPath('/admin/users/user-1/conversations/chat-1')).toBe('/admin/users')
  })

  it('groups notifications, popup messages and website access under one destination', () => {
    for (const path of ['/admin/announcement', '/admin/notifications', '/admin/settings/site']) {
      expect(activeItemPath(path)).toBe('/admin/announcement')
    }
  })

  it('matches path segment boundaries instead of similarly prefixed routes', () => {
    const access = ADMIN_NAV_GROUPS.find((group) => group.key === 'access')

    expect(underAdminPath('/admin/users/user-1', '/admin/users')).toBe(true)
    expect(underAdminPath('/admin/user-groups', '/admin/users')).toBe(false)
    expect(access && adminNavGroupActive('/admin/user-groups', access)).toBe(false)
    expect(adminNavGroupForPath('/admin/user-groups')?.key).toBe('billing')
  })

  it('does not invent tabs for overview, unknown, or compatibility-only routes', () => {
    expect(adminNavGroupForPath('/admin/overview')).toBeUndefined()
    expect(adminNavGroupForPath('/admin/not-a-route')).toBeUndefined()
    // App.tsx owns this legacy redirect; it is intentionally not a visible tab.
    expect(adminNavGroupForPath('/admin/settings')).toBeUndefined()
  })

  it('places every group in a declared rail section', () => {
    const sections = new Set(ADMIN_NAV_SECTIONS.map((section) => section.key))
    for (const group of ADMIN_NAV_GROUPS) expect(sections.has(group.section)).toBe(true)
    for (const section of ADMIN_NAV_SECTIONS) {
      expect(ADMIN_NAV_GROUPS.some((group) => group.section === section.key)).toBe(true)
    }
  })
})

describe('administrator sidebar search', () => {
  const zh: Record<string, string> = {
    'admin:menu.emailService': '邮件服务',
    'admin:menu.site': '站点设置',
    'admin:siteAccess.groupTitle': '网站与通知',
    'admin:oauth.title': '登录方式',
  }
  const translate = (key: string, defaultValue: string) => zh[key] ?? defaultValue
  const destinations = (query: string) => searchAdminNav(query, translate).map((entry) => entry.item.to)

  it('returns nothing for a blank query', () => {
    expect(destinations('   ')).toEqual([])
  })

  it('matches translated labels, English labels and keywords case-insensitively', () => {
    expect(destinations('邮件')[0]).toBe('/admin/settings/email')
    expect(destinations('SMTP')).toEqual(['/admin/settings/email'])
    expect(destinations('公告')[0]).toBe('/admin/announcement')
    expect(destinations('github')).toContain('/admin/oauth')
    expect(destinations('payment')).toEqual(expect.arrayContaining([
      '/admin/payment-orders',
      '/admin/payment-channels',
      '/admin/payment-methods',
    ]))
  })

  it('ranks label hits above keyword-only hits and requires every term', () => {
    const results = destinations('model')
    expect(results.indexOf('/admin/models')).toBeLessThan(results.indexOf('/admin/channels'))
    expect(destinations('payment refund')).toEqual(['/admin/payment-orders'])
    expect(destinations('zzzz-no-such-feature')).toEqual([])
  })

  it('reports the owning group for each result', () => {
    const [email] = searchAdminNav('smtp', translate)
    expect(email?.group?.key).toBe('site')
    expect(email?.groupLabel).toBe('站点设置')
  })
})
