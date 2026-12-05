import { Fragment, Suspense, useEffect, useRef, type ComponentType } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useTranslation } from 'react-i18next'
import { User, Wand2, Palette, Bell, Laptop, Blocks, Sparkles, Brain, Puzzle, ShieldCheck, Keyboard, Info, X } from '@/components/icons'
import { DialogOverlay, DialogTitle } from '@/components/ui/dialog'
import { useSettingsModal, type SettingsTab } from '@/store/settings-modal'
import { useAuth } from '@/store/auth'
import { RouteFade } from '@/components/ui/route-fade'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { RouteErrorBoundary } from '@/components/ui/route-error-boundary'
import { lazyWithPreload, type PreloadableLazy } from '@/lib/lazy-preload'
import { cn } from '@/lib/utils'
import { QuietSurfaceContext } from '@/contexts/quiet-surface'
import { ButtonDensityContext } from '@/contexts/button-density'
import { useSurfaceViewport } from '@/hooks/use-app-viewport'
import { useMobileLayout } from '@/hooks/use-mobile-layout'
import { MobilePanelSurface } from '@/components/ui/mobile-panel'
import { SceneOrnament } from '@/components/chat/home-scene'
import styles from './settings-layout.module.css'

const DIVIDER_BEFORE = new Set<SettingsTab>(['models', 'privacy', 'about'])

const allTabDefs = [
  { key: 'account', icon: User },
  { key: 'personalization', icon: Wand2 },
  { key: 'appearance', icon: Palette },
  { key: 'notifications', icon: Bell },
  { key: 'devices', icon: Laptop },
  { key: 'connectors', icon: Blocks },
  { key: 'models', icon: Sparkles },
  { key: 'memory', icon: Brain },
  { key: 'extensions', icon: Puzzle },
  { key: 'privacy', icon: ShieldCheck },
  { key: 'shortcuts', icon: Keyboard },
  { key: 'about', icon: Info },
] as const satisfies readonly { key: SettingsTab; icon: ComponentType<{ size?: number | string }> }[]

// Work-mode memory and extensions live on the computer, so their tabs are desktop-only.
const tabDefs = allTabDefs.filter((def) => (def.key !== 'memory' && def.key !== 'extensions') || __AIVORY_DESKTOP_AGENT__)

// Tab bodies stay lazy so the settings chunks load only on first open — the
// dialog shell itself ships in the main bundle (it's mounted app-wide).
// The dynamic-import cycle with the tab pages (they import SettingsSection/
// SettingsRow back from this module) is fine: this module is fully evaluated
// long before a tab chunk resolves.
const tabPages: Record<SettingsTab, PreloadableLazy<ComponentType>> = {
  account: lazyWithPreload(() => import('./Account')),
  personalization: lazyWithPreload(() => import('./Personalization')),
  appearance: lazyWithPreload(() => import('./Appearance')),
  notifications: lazyWithPreload(() => import('./Notifications')),
  devices: lazyWithPreload(() => import('./Devices')),
  connectors: lazyWithPreload(() => import('./Connectors')),
  models: lazyWithPreload(() => import('./Models')),
  memory: lazyWithPreload(() => import('./WorkMemory')),
  extensions: lazyWithPreload(() => import('./WorkExtensions')),
  privacy: lazyWithPreload(() => import('./Privacy')),
  shortcuts: lazyWithPreload(() => import('./Shortcuts')),
  about: lazyWithPreload(() => import('./About')),
}

function preloadSettingsTabs(): Promise<PromiseSettledResult<{ default: ComponentType }>[]> {
  return Promise.allSettled(tabDefs.map(({ key }) => tabPages[key].preload()))
}

// Settings is a high-frequency global surface. Start its small page chunks as
// soon as the shell module is evaluated, rather than making the first click on
// each tab pay a network round-trip. The imports remain split from the initial
// bundle and lazy() consumes these same memoized promises.
void preloadSettingsTabs()

// Settings render as a MODAL over the app (§ settings modal, § 设置-去路由化):
// the current page stays dimmed behind the overlay. The shell is a Radix
// dialog with a left nav rail (vertical on desktop, a top scroll-row on
// mobile) and a scrolling right pane hosting the active tab. It is driven
// entirely by the useSettingsModal store — opening/switching tabs/closing
// never touches the URL, so the page behind keeps its route, state and
// scroll. Old /settings/:tab links and the OAuth ?linked callback still work
// via the redirect route in App.tsx. Radix plays the exit animation on close
// (state-driven now, no route-unmount hack needed). The file keeps its
// pages/settings home because the tab pages and their shared SettingsSection/
// SettingsRow helpers live here.
export default function SettingsDialog({ inDesktopWork = false }: { inDesktopWork?: boolean }) {
  const open = useSettingsModal((s) => s.open)
  const requestedTab = useSettingsModal((s) => s.tab)
  const tab = inDesktopWork && requestedTab === 'connectors' ? 'account' : requestedTab
  const visibleTabs = inDesktopWork ? tabDefs.filter(({ key }) => key !== 'connectors') : tabDefs
  const setTab = useSettingsModal((s) => s.setTab)
  const close = useSettingsModal((s) => s.close)
  const { t } = useTranslation(['settings', 'common'])
  const viewport = useSurfaceViewport()
  const mobile = useMobileLayout()
  const compact = viewport.height < 240
  const dialogRef = useRef<HTMLDivElement>(null)

  // Auth latch. Signing out INSIDE the dialog (change password / delete
  // account → navigate('/login')) makes AuthGate remount this whole subtree —
  // an effect watching the route here would lose its ref across that remount
  // and leave the dialog floating over the login page (App-level
  // CloseSettingsOnNavigate handles route changes; it can't win this race
  // because the remount happens in the same commit). Gating the Radix `open`
  // on auth hides the dialog synchronously in that very render — no ghost
  // frame — and the effect then settles the store for the next session.
  const authed = useAuth((s) => Boolean(s.user))
  useEffect(() => {
    if (!authed) close()
  }, [authed, close])


  const navRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open || !authed) return
    let observer: ResizeObserver | undefined
    const frame = requestAnimationFrame(() => {
      const nav = navRef.current
      if (!nav) return
      const revealActiveTab = () => {
        const active = nav.querySelector<HTMLElement>('[aria-current="page"]')
        if (!active || nav.scrollWidth <= nav.clientWidth) return
        const left = active.offsetLeft
        const right = left + active.offsetWidth
        if (left < nav.scrollLeft) nav.scrollLeft = left
        else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth
      }
      revealActiveTab()
      observer = new ResizeObserver(revealActiveTab)
      observer.observe(nav)
    })
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [open, authed, tab])

  // Each tab starts reading from the top rather than keeping the previous offset.
  const paneRef = useRef<HTMLDivElement>(null)
  // Keep tab bodies mounted after their first visit while this dialog instance
  // remains open. Switching back then preserves local form state and avoids
  // re-running page-level data effects.
  const visitedTabsRef = useRef<Set<SettingsTab>>(new Set([tab]))
  visitedTabsRef.current.add(tab)
  useEffect(() => {
    paneRef.current?.scrollTo({ top: 0 })
    if (compact) dialogRef.current?.scrollTo({ top: 0 })
  }, [tab, compact])

  return (
    <ButtonDensityContext.Provider value="compact">
      <QuietSurfaceContext.Provider value>
        <DialogPrimitive.Root
          open={open && authed}
          onOpenChange={(o) => {
            if (!o) close()
          }}
        >
          <DialogPrimitive.Portal>
            <DialogOverlay />
            <MobilePanelSurface
              ref={dialogRef}
              mobilePresentation={mobile ? 'fullscreen' : undefined}
              aria-describedby={undefined}
              // Start on the dialog itself: the first rail button would otherwise
              // take focus and look selected next to the real current tab.
              onOpenAutoFocus={(event) => {
                event.preventDefault()
                dialogRef.current?.focus({ preventScroll: true })
              }}
              data-settings-dialog=""
              data-settings-compact={compact ? 'true' : undefined}
              className={cn(
                styles.dialog,
                'fixed z-[60] bg-[var(--color-surface)] text-[var(--color-fg)] overflow-hidden',
                'focus-visible:outline-none',
                'sm:rounded-popup sm:shadow-[var(--shadow-xl)]',
                'data-[state=open]:animate-[pop-in_220ms_var(--ease-out)]',
                'data-[state=closed]:animate-[fade-out_140ms_var(--ease-in)]',
              )}
            >
              {/* ===== Left rail ===== */}
              <div
                className={cn(
                  styles.rail,
                  'shrink-0 flex flex-col bg-[var(--color-bg-muted)]/50',
                  'sm:w-48',
                )}
              >
                <div data-scene-settings-header className={cn(styles.railHeader, 'relative flex items-center justify-between gap-2 px-4 pb-2 pt-4 sm:pb-3')}>
                  <SceneOrnament surface="dialog" />
                  <DialogTitle>{t('settings:title')}</DialogTitle>
                  <DialogPrimitive.Close
                    aria-label={t('common:aria.close', { defaultValue: 'Close' })}
                    className={cn(
                      styles.mobileClose,
                      'sm:hidden inline-flex items-center justify-center size-8 rounded-[8px]',
                      'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)]',
                      'transition-colors duration-150',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                    )}
                  >
                    <X size={18} aria-hidden />
                  </DialogPrimitive.Close>
                </div>
                <nav
                  ref={navRef}
                  data-settings-nav=""
                  className={cn(
                    styles.nav,
                    'relative flex gap-1 px-2 pb-2 sm:pb-3',
                    'flex-row overflow-x-auto scrollbar-none',
                    'sm:flex-col sm:overflow-y-auto sm:flex-1',
                  )}
                  aria-label={t('settings:title')}
                >
                  {visibleTabs.map((def) => {
                    const active = def.key === tab
                    // Rail groups: personal → features → data → about. The divider is
                    // decorative; screen readers hear the same flat list as before.
                    const divider = !__AIVORY_DESKTOP_AGENT__ && DIVIDER_BEFORE.has(def.key) ? (
                      <span
                        key={`divider-${def.key}`}
                        aria-hidden
                        className="shrink-0 self-center bg-[var(--color-border-subtle)] max-sm:h-5 max-sm:w-px sm:mx-2.5 sm:my-2 sm:h-px sm:self-stretch"
                      />
                    ) : null
                    return (
                      <Fragment key={def.key}>
                      {divider}
                      <button
                        key={def.key}
                        type="button"
                        data-settings-tab={def.key}
                        onClick={() => setTab(def.key)}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'inline-flex items-center gap-2 rounded-[8px] whitespace-nowrap interactive',
                          'px-2.5 py-1.5 text-sm font-medium',
                          'sm:w-full',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                          active
                            ? 'bg-[var(--color-surface)] font-semibold text-[var(--color-fg)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-border-subtle)]'
                            : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)]/60',
                        )}
                      >
                        <def.icon size={15} aria-hidden className="shrink-0" />
                        {t(`settings:tabs.${def.key}`)}
                      </button>
                      </Fragment>
                    )
                  })}
                </nav>
              </div>

              {/* ===== Right pane ===== */}
              {/* The close button sits OUTSIDE the scrolling pane (anchored to the
                  dialog frame) so it stays pinned top-right while the pane scrolls. */}
              <DialogPrimitive.Close
                aria-label={t('common:aria.close', { defaultValue: 'Close' })}
                className={cn(
                  styles.desktopClose,
                  'max-sm:hidden absolute right-3 top-3 z-20 inline-flex items-center justify-center size-8 rounded-[8px]',
                  'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)]',
                  'transition-colors duration-150',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                )}
              >
                <X size={16} aria-hidden />
              </DialogPrimitive.Close>
              {/* scroll-padding clears the pinned page header, so focus/anchor
                  auto-scrolls land visible instead of underneath it. */}
              <div
                ref={paneRef}
                data-settings-pane=""
                className={cn(styles.pane, 'relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin [scroll-padding-top:6rem]')}
              >
                <div
                  className={cn(
                    styles.paneContent,
                    // No top padding here — the pinned header carries it instead.
                    // With wrapper padding above it, the header would first travel
                    // that distance before sticking; owning the padding makes it
                    // pinned from the very first scrolled pixel.
                    'flex min-h-full flex-col px-5 pb-5 sm:px-6 sm:pb-6',
                    // Pin each settings page's <header> (title + lead) while the
                    // body scrolls under it. About has no header and pads itself.
                    '[&_header]:sticky [&_header]:top-0 [&_header]:z-10',
                    '[&_header]:pt-5 sm:[&_header]:pt-6',
                    '[&_header]:bg-[var(--color-surface)] [&_header]:pb-3',
                  )}
                >
                  <RouteFade dep={tab} className="flex min-h-full flex-1 flex-col">
                    {Array.from(visitedTabsRef.current, (visitedTab) => {
                      if (inDesktopWork && visitedTab === 'connectors') return null
                      const TabPage = tabPages[visitedTab]
                      const active = visitedTab === tab
                      return (
                        <div
                          key={visitedTab}
                          hidden={!active}
                          aria-hidden={!active || undefined}
                          // Tab pages use auto side margins with a max-width. Once
                          // this wrapper became flex, those roots started
                          // shrink-wrapping unless their width was explicit.
                          className={active ? 'flex min-h-full flex-1 flex-col [&>*]:w-full' : undefined}
                        >
                          {/* Each first visit owns a fresh local boundary. Its chunk
                              is normally warm from preload; on a slow connection the
                              fallback replaces only this right pane. Visited pages
                              stay mounted so returning never repeats initialization. */}
                          <RouteErrorBoundary size="panel" resetKey={visitedTab}>
                            <Suspense fallback={<PanelFallback />}>
                              <TabPage />
                            </Suspense>
                          </RouteErrorBoundary>
                        </div>
                      )
                    })}
                  </RouteFade>
                </div>
              </div>
            </MobilePanelSurface>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
      </QuietSurfaceContext.Provider>
    </ButtonDensityContext.Provider>
  )
}

// The section/row primitives are shared with the admin console so both
// settings surfaces render the same groups.
export { SettingsRow, SettingsSection } from '@/components/settings/settings-section'
