import { normalizeLanguage } from '@/i18n/language'
import { agentCall, type WorkMarketItem, type WorkMarketKind, type WorkMarketPage, type WorkMcpDraft, type WorkMcpView, type WorkSkillEntry } from '@/lib/desktop-agent'

/**
 * Work mode's public catalog: ModelScope, requested by the desktop agent on
 * this computer (desktop/agent/work-market.mjs). Nothing here goes through
 * the Aivory server.
 */

export const MODELSCOPE_HOME = 'https://www.modelscope.cn'
export const modelScopeCatalogUrl = (kind: WorkMarketKind) => `${MODELSCOPE_HOME}/${kind === 'skill' ? 'skills' : 'mcp'}`
/** An installed item's page on ModelScope, from its catalog id. */
export const marketItemUrl = (kind: WorkMarketKind, id: string) => `${MODELSCOPE_HOME}/${kind === 'skill' ? 'skills' : 'mcp/servers'}/${id}`
export const MODELSCOPE_TOKEN_URL = 'https://modelscope.cn/my/myaccesstoken'

/** ModelScope describes items in Chinese and English. */
export function marketLocale(language: string | undefined): 'zh' | 'en' {
  return (normalizeLanguage(language) ?? 'en').startsWith('zh') ? 'zh' : 'en'
}

export function listMarket(kind: WorkMarketKind, { search, page, language }: { search: string; page: number; language?: string }) {
  return agentCall<WorkMarketPage>('market.list', { kind, search, page, locale: marketLocale(language) })
}

export function workSkillDescription(skill: WorkSkillEntry, language?: string) {
  return skill.descriptions?.[normalizeLanguage(language) ?? 'en'] ?? skill.descriptions?.en ?? skill.description
}

export function marketMcpDraft(id: string, language?: string) {
  return agentCall<WorkMcpDraft>('market.mcpDraft', { id, locale: marketLocale(language) })
}

export function installMarketSkill(item: WorkMarketItem) {
  return agentCall<WorkSkillEntry[]>('market.installSkill', { id: item.id, title: item.name, logo: item.logo })
}

export function installMarketMcp(item: WorkMarketItem, input: { name: string; config: Record<string, unknown>; values: Record<string, string> }) {
  return agentCall<WorkMcpView>('market.installMcp', {
    id: item.id, title: item.name, logo: item.logo, description: item.description, ...input,
  })
}

export type MarketTokenState = 'none' | 'saved' | 'environment'

export function marketSettings() {
  return agentCall<{ token: MarketTokenState }>('market.settings')
}

export function setMarketToken(token: string) {
  return agentCall<{ token: MarketTokenState }>('market.setToken', { token })
}

/** 1.2万 / 12K: download and view counts on catalog cards. */
export function compactCount(value: number, language?: string) {
  try {
    return new Intl.NumberFormat(normalizeLanguage(language) ?? 'en', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
  } catch {
    return String(value)
  }
}

/** A stable hue for an item without a logo, so its letter tile is told apart from its neighbours. */
export function logoHue(seed: string) {
  let hash = 0
  for (const char of seed) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return hash % 360
}

/** The first character of a name, for a letter tile. */
export function logoLetter(name: string) {
  const first = [...name.replace(/^[@\s]+/, '')][0] ?? '?'
  return first.toLocaleUpperCase()
}

/** The command or address a connector config runs, as one line. */
export function configSummary(config: Record<string, unknown> | null): { kind: 'command' | 'url'; text: string } | null {
  if (!config) return null
  if (typeof config.command === 'string') {
    const args = Array.isArray(config.args) ? config.args.filter((arg): arg is string => typeof arg === 'string') : []
    return { kind: 'command', text: [config.command, ...args].join(' ') }
  }
  return typeof config.url === 'string' ? { kind: 'url', text: config.url } : null
}
