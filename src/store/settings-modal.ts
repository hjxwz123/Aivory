import { create } from 'zustand'
import { isLocalDesktop } from '@/lib/desktop'

/**
 * The settings dialog is pure UI state — opening it never navigates, so the
 * URL stays on the page the user is reading (§设置-去路由化). The only
 * route-shaped entry left is the /settings/:tab redirect in App.tsx, kept for
 * old links and the OAuth ?linked callback.
 */
export const SETTINGS_TABS = [
  'account',
  'personalization',
  'appearance',
  'notifications',
  'devices',
  'models',
  // Work-mode memory, extensions and subagents (desktop app only).
  'memory',
  'extensions',
  'privacy',
  'shortcuts',
  'about',
] as const

export type SettingsTab = (typeof SETTINGS_TABS)[number]

/**
 * Local use has no account, chat or server: only this computer's appearance,
 * notifications, work models, memory, extensions, shortcuts and About.
 */
export const LOCAL_SETTINGS_TABS: readonly SettingsTab[] = ['appearance', 'notifications', 'models', 'memory', 'extensions', 'shortcuts', 'about']

/** Deep links / callers may hand us any string — fall back to the first tab. */
export function normalizeSettingsTab(tab: string | null | undefined): SettingsTab {
  if (isLocalDesktop()) return LOCAL_SETTINGS_TABS.includes(tab as SettingsTab) ? (tab as SettingsTab) : 'appearance'
  if (tab === 'conversations') return 'privacy'
  // Workspace membership moved into Account.
  if (tab === 'work') return 'account'
  if ((tab === 'memory' || tab === 'extensions') && !__AIVORY_DESKTOP_AGENT__) return 'account'
  return (SETTINGS_TABS as readonly string[]).includes(tab ?? '') ? (tab as SettingsTab) : 'account'
}

interface SettingsModalState {
  open: boolean
  tab: SettingsTab
  openSettings: (tab?: string) => void
  setTab: (tab: SettingsTab) => void
  close: () => void
}

export const useSettingsModal = create<SettingsModalState>((set) => ({
  open: false,
  // The first tab of this build (Appearance in local use, which has no Account tab).
  tab: normalizeSettingsTab(null),
  openSettings: (tab) => set({ open: true, tab: normalizeSettingsTab(tab) }),
  setTab: (tab) => set({ tab }),
  close: () => set({ open: false }),
}))
