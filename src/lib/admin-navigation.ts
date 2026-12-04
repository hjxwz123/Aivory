export interface AdminNavItem {
  to: string
  labelKey: string
  defaultLabel: string
  /** Drill-down routes that should keep this item selected. */
  also?: readonly string[]
  /**
   * Extra search terms for the sidebar search: features that live on the page
   * but are not in its name. Kept language-neutral (English + Chinese) since
   * the translated label and English default label are matched as well.
   */
  keywords?: readonly string[]
}

export type AdminNavGroupKey =
  | 'ai'
  | 'assistant'
  | 'capabilities'
  | 'creative'
  | 'access'
  | 'billing'
  | 'operations'
  | 'site'
  | 'platform'
  | 'logs'

export type AdminNavSectionKey = 'intelligence' | 'business' | 'system'

export interface AdminNavGroup {
  key: AdminNavGroupKey
  /** Stable destination for the group entry, independent of tab ordering. */
  to: string
  labelKey: string
  defaultLabel: string
  section: AdminNavSectionKey
  items: readonly AdminNavItem[]
}

export interface AdminNavSection {
  key: AdminNavSectionKey
  labelKey: string
  defaultLabel: string
}

export const ADMIN_NAV_SECTIONS: readonly AdminNavSection[] = [
  { key: 'intelligence', labelKey: 'admin:menu.sectionIntelligence', defaultLabel: 'AI' },
  { key: 'business', labelKey: 'admin:menu.sectionBusiness', defaultLabel: 'Business' },
  { key: 'system', labelKey: 'admin:menu.sectionSystem', defaultLabel: 'System' },
]

export const ADMIN_OVERVIEW: AdminNavItem = {
  to: '/admin/overview',
  labelKey: 'admin:menu.overview',
  defaultLabel: 'Overview',
  keywords: ['dashboard', 'setup', 'checklist', '仪表盘', '引导'],
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroup[] = [
  {
    key: 'ai',
    to: '/admin/channels',
    labelKey: 'admin:menu.aiModels',
    defaultLabel: 'Models & channels',
    section: 'intelligence',
    items: [
      {
        to: '/admin/channels',
        labelKey: 'admin:channels.title',
        defaultLabel: 'Channels',
        keywords: ['provider', 'api key', 'endpoint', 'openai', 'anthropic', 'gemini', '供应商', '密钥', '接口'],
      },
      {
        to: '/admin/models',
        labelKey: 'admin:models.title',
        defaultLabel: 'Models',
        also: ['/admin/model-tags'],
        keywords: ['tags', 'pricing', 'price', 'visibility', 'feedback', '标签', '价格', '定价', '可见'],
      },
      {
        to: '/admin/work-models',
        labelKey: 'admin:workModels.title',
        defaultLabel: 'Work mode models',
        keywords: ['work mode', 'desktop', 'agent', 'relay', 'responses', 'messages', 'context window', '工作模式', '桌面', '转发', '上下文', '分时'],
      },
      {
        to: '/admin/settings/model-policy',
        labelKey: 'admin:menu.modelPolicy',
        defaultLabel: 'Model policy',
        keywords: ['default model', 'routing', 'router', 'title model', 'embedding', 'fallback', '默认模型', '路由', '标题', '向量', '嵌入'],
      },
    ],
  },
  {
    key: 'assistant',
    to: '/admin/settings/system-prompts',
    labelKey: 'admin:menu.assistant',
    defaultLabel: 'Assistant behavior',
    section: 'intelligence',
    items: [
      {
        to: '/admin/settings/system-prompts',
        labelKey: 'admin:systemPrompts.title',
        defaultLabel: 'System prompts',
        keywords: ['system prompt', 'instructions', 'persona', '系统提示词', '指令'],
      },
      {
        to: '/admin/settings/context-memory',
        labelKey: 'admin:menu.contextMemory',
        defaultLabel: 'Context & memory',
        keywords: ['compression', 'compaction', 'history', 'long term memory', '压缩', '历史', '长期记忆'],
      },
      {
        to: '/admin/moderation',
        labelKey: 'admin:moderation.title',
        defaultLabel: 'Moderation',
        keywords: ['safety', 'filter', 'sensitive', 'review', '安全', '过滤', '敏感词', '审查'],
      },
    ],
  },
  {
    key: 'capabilities',
    to: '/admin/skills',
    labelKey: 'admin:menu.capabilities',
    defaultLabel: 'Skills & tools',
    section: 'intelligence',
    items: [
      { to: '/admin/skills', labelKey: 'admin:skills.title', defaultLabel: 'Skills', keywords: ['agent', 'skill', '智能体'] },
      { to: '/admin/prompts', labelKey: 'admin:prompts.title', defaultLabel: 'Prompt library', keywords: ['templates', '模板', '提示词库'] },
      {
        to: '/admin/tools',
        labelKey: 'admin:tools.title',
        defaultLabel: 'Tools',
        keywords: ['web search', 'code', 'function calling', '联网', '搜索', '代码', '函数调用'],
      },
      { to: '/admin/mcp', labelKey: 'admin:mcp.title', defaultLabel: 'MCP services', keywords: ['mcp', 'server', 'integration', '集成'] },
      { to: '/admin/connectors', labelKey: 'admin:connectors.title', defaultLabel: 'Connectors', keywords: ['connector', 'mcp', '连接器', '腾讯文档', '钉钉', '飞书', '企业微信'] },
      {
        to: '/admin/documents',
        labelKey: 'admin:documents.title',
        defaultLabel: 'Documents & knowledge',
        keywords: ['rag', 'knowledge base', 'index', 'parse', '知识库', '索引', '解析'],
      },
    ],
  },
  {
    key: 'creative',
    to: '/admin/image-styles',
    labelKey: 'admin:menu.creative',
    defaultLabel: 'Creative tools',
    section: 'intelligence',
    items: [
      {
        to: '/admin/image-styles',
        labelKey: 'admin:imageStyles.title',
        defaultLabel: 'Image generation',
        keywords: ['image', 'style', 'drawing', 'picture', '图片', '画图', '绘图', '生图'],
      },
      {
        to: '/admin/audio',
        labelKey: 'admin:audio.title',
        defaultLabel: 'Speech',
        keywords: ['voice', 'transcription', 'tts', 'stt', 'whisper', '语音识别', '转写', '朗读'],
      },
      { to: '/admin/ai-ppt', labelKey: 'admin:menu.aiPpt', defaultLabel: 'AI PPT', keywords: ['slides', 'presentation', 'deck', '幻灯片', '演示'] },
    ],
  },
  {
    key: 'access',
    to: '/admin/users',
    labelKey: 'admin:menu.usersAccess',
    defaultLabel: 'Users & access',
    section: 'business',
    items: [
      {
        to: '/admin/users',
        labelKey: 'admin:users.title',
        defaultLabel: 'Users',
        keywords: ['account', 'ban', 'role', 'admin', 'login history', '账号', '封禁', '角色', '管理员', '登录记录'],
      },
      { to: '/admin/workspaces', labelKey: 'admin:workspaces.title', defaultLabel: 'Workspaces', keywords: ['team', 'organization', '团队', '组织'] },
      {
        to: '/admin/settings/registration',
        labelKey: 'admin:menu.registrationPolicy',
        defaultLabel: 'Registration policy',
        keywords: ['sign up', 'invite', 'captcha', 'verification', '注册', '邀请', '验证码', '验证'],
      },
      {
        to: '/admin/oauth',
        labelKey: 'admin:oauth.title',
        defaultLabel: 'Login providers',
        keywords: ['oauth', 'sso', 'github', 'google', 'wechat', 'oidc', '第三方登录', '单点登录', '微信'],
      },
      {
        to: '/admin/domains',
        labelKey: 'admin:domains.title',
        defaultLabel: 'Email domains',
        keywords: ['allowlist', 'blocklist', 'domain', '白名单', '黑名单', '邮箱域名'],
      },
    ],
  },
  {
    key: 'billing',
    to: '/admin/user-groups',
    labelKey: 'admin:menu.billing',
    defaultLabel: 'Billing & entitlements',
    section: 'business',
    items: [
      {
        to: '/admin/user-groups',
        labelKey: 'admin:groups.title',
        defaultLabel: 'Plans',
        keywords: ['plan', 'subscription', 'group', 'tier', '套餐', '订阅', '会员'],
      },
      {
        to: '/admin/credits',
        labelKey: 'admin:menu.creditsQuotas',
        defaultLabel: 'Credits & quotas',
        keywords: ['check in', 'daily', 'quota', 'limit', '签到', '额度', '限额'],
      },
      { to: '/admin/redeem-codes', labelKey: 'admin:redeemCodes.title', defaultLabel: 'Redeem codes', keywords: ['coupon', 'voucher', '卡密', '优惠'] },
      { to: '/admin/payment-orders', labelKey: 'admin:paymentOrders.title', defaultLabel: 'Payment orders', keywords: ['refund', 'invoice', '退款', '订单'] },
      {
        to: '/admin/payment-channels',
        labelKey: 'admin:paymentChannels.title',
        defaultLabel: 'Payment channels',
        keywords: ['alipay', 'stripe', 'wechat pay', 'gateway', '支付宝', '微信支付', '网关'],
      },
      { to: '/admin/payment-methods', labelKey: 'admin:paymentMethods.title', defaultLabel: 'Payment methods', keywords: ['checkout', '收银台'] },
    ],
  },
  {
    key: 'operations',
    to: '/admin/analytics',
    labelKey: 'admin:menu.operations',
    defaultLabel: 'Data & operations',
    section: 'business',
    items: [
      {
        to: '/admin/analytics',
        labelKey: 'admin:analytics.title',
        defaultLabel: 'Analytics',
        keywords: ['usage', 'statistics', 'revenue', 'cost', 'tokens', 'chart', '统计', '收入', '成本', '报表'],
      },
      { to: '/admin/feedback', labelKey: 'admin:menu.userFeedback', defaultLabel: 'User feedback', keywords: ['rating', 'thumbs', '评分', '点赞', '点踩'] },
      { to: '/admin/conversation-shares', labelKey: 'admin:conversationShares.title', defaultLabel: 'Shared conversations', keywords: ['share link', '分享链接'] },
      { to: '/admin/resources', labelKey: 'admin:resources.title', defaultLabel: 'Content resources', keywords: ['gallery', 'library', '图库', '资源库'] },
      { to: '/admin/files', labelKey: 'admin:files.title', defaultLabel: 'Files', keywords: ['uploads', 'attachments', '附件', '上传'] },
      { to: '/admin/html-previews', labelKey: 'admin:htmlPreviews.title', defaultLabel: 'Artifacts', keywords: ['artifact', 'html', 'preview', 'page', '网页', '预览'] },
    ],
  },
  {
    key: 'site',
    to: '/admin/announcement',
    labelKey: 'admin:menu.site',
    defaultLabel: 'Site settings',
    section: 'system',
    items: [
      {
        to: '/admin/announcement',
        labelKey: 'admin:siteAccess.groupTitle',
        defaultLabel: 'Website & notifications',
        also: ['/admin/notifications', '/admin/settings/site'],
        keywords: [
          'announcement', 'banner', 'popup', 'notification', 'site name', 'logo', 'maintenance', 'access',
          '公告', '横幅', '弹窗', '通知', '站点名称', '网站名称', '维护', '访问',
        ],
      },
      {
        to: '/admin/settings/email',
        labelKey: 'admin:menu.emailService',
        defaultLabel: 'Email service',
        keywords: ['smtp', 'mail', 'template', 'sender', '邮件', '邮箱', '模板', '发件人'],
      },
      {
        to: '/admin/settings/legal',
        labelKey: 'admin:menu.legalContact',
        defaultLabel: 'Legal & contact',
        keywords: ['terms', 'privacy policy', 'icp', 'support', '用户协议', '隐私政策', '备案', '客服'],
      },
      {
        to: '/admin/settings/desktop',
        labelKey: 'admin:desktop.title',
        defaultLabel: 'Desktop client',
        keywords: ['electron', 'app', 'update', 'download', '客户端', '更新', '下载'],
      },
    ],
  },
  {
    key: 'platform',
    to: '/admin/storage',
    labelKey: 'admin:menu.platform',
    defaultLabel: 'System maintenance',
    section: 'system',
    items: [
      {
        to: '/admin/storage',
        labelKey: 'admin:menu.storageUploads',
        defaultLabel: 'Storage & uploads',
        keywords: ['s3', 'oss', 'r2', 'upload limit', 'file size', '对象存储', '上传限制', '文件大小'],
      },
      {
        to: '/admin/settings/logging',
        labelKey: 'admin:menu.loggingPrivacy',
        defaultLabel: 'Logging & privacy',
        keywords: ['retention', 'cleanup', 'redact', '保留', '清理', '脱敏'],
      },
      {
        to: '/admin/backup',
        labelKey: 'admin:backup.title',
        defaultLabel: 'Backup & migration',
        keywords: ['export', 'import', 'restore', 'migrate', '导出', '导入', '恢复', '迁移'],
      },
    ],
  },
  {
    key: 'logs',
    to: '/admin/logs/usage',
    labelKey: 'admin:menu.logs',
    defaultLabel: 'Audit & logs',
    section: 'system',
    items: [
      { to: '/admin/logs/usage', labelKey: 'admin:logs.callLogs', defaultLabel: 'Call logs', keywords: ['request', 'usage log', 'error', '请求', '调用', '错误'] },
      { to: '/admin/logs/audit', labelKey: 'admin:logs.auditLogs', defaultLabel: 'Audit logs', keywords: ['operation', 'admin action', '操作记录'] },
      { to: '/admin/logs/tools', labelKey: 'admin:toolLogs.title', defaultLabel: 'Tool (MCP) calls', keywords: ['mcp', 'tool call', '工具调用'] },
      { to: '/admin/logs/work', labelKey: 'admin:workUsage.title', defaultLabel: 'Work mode usage', keywords: ['work mode', 'desktop', 'agent', 'relay', '工作模式', '桌面', '转发', '用量'] },
    ],
  },
]

export interface AdminNavSearchEntry {
  item: AdminNavItem
  group?: AdminNavGroup
  label: string
  groupLabel?: string
}

const normalizeSearch = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Rank navigation destinations for a sidebar query. Every whitespace-separated
 * term must match the label, group label, English default label or a keyword;
 * label hits rank above keyword hits so "邮件" finds Email service first.
 */
export function searchAdminNav(
  query: string,
  translate: (key: string, defaultValue: string) => string,
): AdminNavSearchEntry[] {
  const terms = normalizeSearch(query).split(' ').filter(Boolean)
  if (terms.length === 0) return []
  const entries: AdminNavSearchEntry[] = [
    { item: ADMIN_OVERVIEW, label: translate(ADMIN_OVERVIEW.labelKey, ADMIN_OVERVIEW.defaultLabel) },
    ...ADMIN_NAV_GROUPS.flatMap((group) => {
      const groupLabel = translate(group.labelKey, group.defaultLabel)
      return group.items.map((item) => ({ item, group, groupLabel, label: translate(item.labelKey, item.defaultLabel) }))
    }),
  ]
  const ranked: { entry: AdminNavSearchEntry; score: number; index: number }[] = []
  entries.forEach((entry, index) => {
    const label = normalizeSearch(`${entry.label} ${entry.item.defaultLabel}`)
    const group = normalizeSearch(`${entry.groupLabel ?? ''} ${entry.group?.defaultLabel ?? ''}`)
    const keywords = normalizeSearch((entry.item.keywords ?? []).join(' | '))
    let score = 0
    for (const term of terms) {
      if (label.startsWith(term)) score += 4
      else if (label.includes(term)) score += 3
      else if (keywords.includes(term)) score += 2
      else if (group.includes(term)) score += 1
      else return
    }
    ranked.push({ entry, score, index })
  })
  return ranked.sort((a, b) => b.score - a.score || a.index - b.index).map(({ entry }) => entry)
}

export function underAdminPath(path: string, to: string): boolean {
  return path === to || path.startsWith(to.endsWith('/') ? to : `${to}/`)
}

export function adminNavItemActive(path: string, item: AdminNavItem): boolean {
  return underAdminPath(path, item.to)
    || (item.also ?? []).some((prefix) => underAdminPath(path, prefix))
}

export function adminNavGroupActive(path: string, group: AdminNavGroup): boolean {
  return group.items.some((item) => adminNavItemActive(path, item))
}

export function adminNavGroupForPath(path: string): AdminNavGroup | undefined {
  return ADMIN_NAV_GROUPS.find((group) => adminNavGroupActive(path, group))
}
