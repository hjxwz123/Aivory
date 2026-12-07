import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsRow, SettingsSection } from './SettingsLayout'
import { SettingsPageHeader } from '@/components/settings/settings-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useSettings } from '@/store/settings'
import { useTheme } from '@/store/theme'
import { useAccent } from '@/store/accent'
import { useLanguage } from '@/store/language'
import { SUPPORTED_LANGUAGES } from '@/i18n'
import { type AccentPref, ACCENT_PRESETS, HOME_SCENES, SCENE_ACCENTS, type ChatWidthPref, type FontPref, FONT_PRESETS } from '@/types/settings'
import { HomeSceneCanvas } from '@/components/chat/home-scene'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Check } from '@/components/icons'
import { cn } from '@/lib/utils'
import { toast } from '@/hooks/use-toast'
import { persistUserSettings } from '@/lib/user-settings'
import { useAuth } from '@/store/auth'
import { saveCodeBlockWrapPreference } from '@/lib/code-block-wrap-preference'
import { saveReplyAnimationPreference } from '@/lib/reply-animation-preference'
import { ReplyAnimationPicker } from '@/components/settings/reply-animation-picker'
import type { ReplyAnimationPref } from '@/types/settings'
import { isLocalDesktop } from '@/lib/desktop'

// Slider stops, narrow → full. Order defines the slider's left-to-right axis;
// widths live in tokens.css ([data-chat-width=…] → --layout-message-max-w).
const CHAT_WIDTH_STOPS: readonly ChatWidthPref[] = ['narrow', 'comfortable', 'wide', 'full', 'max']

/**
 * Static preview color per accent preset. Chosen at L≈58 / C≈0.18 so the
 * swatches read as the same hue family the user will actually see, without
 * inheriting whatever data-accent the document currently has. Keeps the
 * picker consistent under any light/dark + accent combination.
 */
const ACCENT_PREVIEW: Record<AccentPref, string> = {
  violet: 'oklch(58% 0.225 290)',
  lagoon: 'oklch(58% 0.130 230)',
  ember:  'oklch(62% 0.170 40)',
  moss:   'oklch(54% 0.125 275)',
  indigo: 'oklch(54% 0.180 260)',
  rose:   'oklch(60% 0.180 5)',
  // Split swatch: ink ↔ near-white, signalling the monochrome theme that
  // flips with light/dark.
  mono:   'linear-gradient(135deg, oklch(26% 0 0) 0 50%, oklch(96% 0 0) 50% 100%)',
}

// CSS family per typeface preset so each card previews in its own font,
// regardless of which font is currently applied to the document.
const FONT_PREVIEW: Record<FontPref, string> = {
  default: "'Geist Variable', 'Geist', 'PingFang SC', 'Microsoft YaHei', ui-sans-serif, sans-serif",
  humanist: "'Avenir Next', Avenir, 'Segoe UI', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
  rounded: "'SF Pro Rounded', 'Yuanti SC', 'STYuanti-SC-Regular', ui-rounded, 'Arial Rounded MT Bold', sans-serif",
  serif: "'Fraunces Variable', 'Fraunces', 'Songti SC', STSong, ui-serif, Georgia, serif",
}

export default function Appearance() {
  const pref = useTheme((s) => s.pref)
  const setPref = useTheme((s) => s.setPref)
  const syncSystem = useTheme((s) => s.syncSystem)
  const accent = useAccent((s) => s.accent)
  const scene = useAccent((s) => s.scene)
  const plainAccent = useAccent((s) => s.plainAccent)
  const setScene = useAccent((s) => s.setScene)
  const sceneSaving = useAccent((s) => s.pendingOwner !== null)
  const setAccent = useAccent((s) => s.setAccent)
  const appearance = useSettings((s) => s.appearance)
  const setAppearance = useSettings((s) => s.setAppearance)
  const codeBlockWrapSaving = useSettings((state) => state.codeBlockWrapPending !== null)
  const replyAnimationSaving = useSettings((state) => state.replyAnimationPending !== null)
  const lang = useLanguage((s) => s.lang)
  const setLang = useLanguage((s) => s.setLang)
  const { t } = useTranslation(['settings', 'common'])
  const chatWidthIndex = Math.max(0, CHAT_WIDTH_STOPS.indexOf(appearance.chatWidth))
  // Local use is work mode only: chat-only preferences stay hidden.
  const local = isLocalDesktop()

  useEffect(() => syncSystem(), [syncSystem])
  useEffect(() => {
    if (!isLocalDesktop() && !useSettings.getState().codeBlockWrapPending) void useAuth.getState().refreshProfile()
  }, [])
  function onToggleCodeBlockWrap(enabled: boolean) {
    void saveCodeBlockWrapPreference(enabled).catch((error) => {
      toast.error(t('common:actions.saveFailed'), error instanceof Error ? error.message : undefined)
    })
  }
  function onChangeReplyAnimation(value: ReplyAnimationPref) {
    void saveReplyAnimationPreference(value).catch((error) => {
      toast.error(t('common:actions.saveFailed'), error instanceof Error ? error.message : undefined)
    })
  }
  function onChangeAccent(preset: AccentPref) {
    setAccent(preset)
  }

  // Instant-apply settings: a failed save restores the previous value and says so.
  function onChangeFont(opt: FontPref) {
    const prev = appearance.font
    setAppearance({ font: opt })
    void persistUserSettings({ font_family: opt }).catch((e) => {
      setAppearance({ font: prev })
      toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
    })
  }

  function onChangeLanguage(v: string) {
    setLang(v as typeof lang)
  }

  function onChangeChatWidth(v: typeof appearance.chatWidth) {
    const prev = appearance.chatWidth
    setAppearance({ chatWidth: v })
    void persistUserSettings({ chat_width: v }).catch((e) => {
      setAppearance({ chatWidth: prev })
      toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
    })
  }

  const answerLayout = useAuth((state) => state.user?.settings?.answer_layout === 'simple' ? 'simple' : 'smart')
  function onChangeAnswerLayout(value: 'smart' | 'simple') {
    void persistUserSettings({ answer_layout: value }).catch((e) => {
      toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
    })
  }

  function onToggleUserMessageMarkdown(enabled: boolean) {
    setAppearance({ userMessageMarkdown: enabled })
    void persistUserSettings({ user_message_markdown: enabled })
      .catch((e) => {
        setAppearance({ userMessageMarkdown: !enabled })
        toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
      })
  }

  const themeOptions = [
    { value: 'light' as const, label: t('appearance.light') },
    { value: 'dark' as const, label: t('appearance.dark') },
    { value: 'system' as const, label: t('appearance.system') },
  ]
  const densityOptions = [
    { value: 'cozy' as const, label: t('appearance.cozy') },
    { value: 'comfortable' as const, label: t('appearance.comfortable') },
  ]
  const fontSizeOptions = [
    { value: 'sm' as const, label: 'S' },
    { value: 'md' as const, label: 'M' },
    { value: 'lg' as const, label: 'L' },
  ]
  // Work transcripts render code blocks too, so this row also shows in local use.
  const codeBlockWrapRow = (
    <SettingsRow label={t('appearance.codeBlockWrap.label')} description={t('appearance.codeBlockWrap.body')}>
      <Switch
        checked={appearance.codeBlockWrap}
        onCheckedChange={(value) => onToggleCodeBlockWrap(Boolean(value))}
        disabled={codeBlockWrapSaving}
        aria-label={t('appearance.codeBlockWrap.label')}
        aria-busy={codeBlockWrapSaving}
      />
    </SettingsRow>
  )

  return (
    <div className="mx-auto max-w-[60rem]">
      <SettingsPageHeader title={t('appearance.title')} />

      <SettingsSection title={t('appearance.theme')}>
        <SettingsRow label={t('appearance.colorTheme')}>
          <SegmentedControl label={t('appearance.colorTheme')} value={pref} options={themeOptions} onChange={setPref} />
        </SettingsRow>
        <SettingsRow label={t('appearance.accentColor')}>
          {scene !== 'plain' ? <div className="flex items-center gap-2 text-sm text-[var(--color-fg-muted)]">
            <span className="size-3 rounded-full" style={{ background: ACCENT_PREVIEW[accent] }} />{t('appearance.homeScene.paired', { color: t(`appearance.accent.${accent}`) })}
          </div> : (
          <div className="flex items-center gap-2 flex-wrap">
            {ACCENT_PRESETS.map((preset) => (
              <AccentSwatch
                key={preset}
                preset={preset}
                active={accent === preset}
                onClick={() => onChangeAccent(preset)}
                label={t(`appearance.accent.${preset}`)}
                color={ACCENT_PREVIEW[preset]}
              />
            ))}
          </div>)}
        </SettingsRow>
        <fieldset disabled={sceneSaving} className="min-w-0 py-3.5">
          <legend className="float-left mb-3 w-full text-sm font-medium text-[var(--color-fg)]">{t('appearance.homeScene.title')}</legend>
          <div className="clear-both grid grid-cols-2 gap-2 sm:grid-cols-4">
            {HOME_SCENES.map((option) => {
              const selected = scene === option
              const color = ACCENT_PREVIEW[option === 'plain' ? plainAccent : SCENE_ACCENTS[option]]
              return <label key={option} className="group relative min-w-0 cursor-pointer">
                <input type="radio" name="home-scene" value={option} checked={selected}
                  onChange={() => void setScene(option).catch(() => toast.error(t('common:actions.saveFailed')))}
                  className="peer sr-only" />
                <span className={cn('relative block aspect-[1.65] overflow-hidden rounded-[10px] border bg-[var(--color-bg)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-ring)]',
                  selected ? 'border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]' : 'border-[var(--color-border)] group-hover:border-[var(--color-border-strong)]')}>
                  {option === 'plain'
                    ? <span aria-hidden className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
                        <span className="h-1 w-[36%] rounded-full bg-[var(--color-fg-muted)] opacity-45" />
                        <span className="h-[18%] w-3/5 rounded border border-[var(--color-border)] bg-[var(--color-surface)]" />
                      </span>
                    : <HomeSceneCanvas scene={option} preview />}
                  {selected && <span className="absolute right-1.5 top-1.5 grid size-4 place-items-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-fg)]"><Check size={11} strokeWidth={3} aria-hidden /></span>}
                </span>
                <span className="mt-1.5 flex items-center justify-center gap-1.5 text-xs text-[var(--color-fg)]">
                  <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />{t(`appearance.homeScene.${option}`)}
                </span>
              </label>
            })}
          </div>
        </fieldset>
      </SettingsSection>

      <SettingsSection title={t('appearance.layout')}>
        <SettingsRow label={t('appearance.language')}>
          <Select value={lang} onValueChange={onChangeLanguage}>
            <SelectTrigger className="w-48" aria-label={t('appearance.language')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_LANGUAGES.map((l) => (
                <SelectItem key={l.code} value={l.code}>
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={t('appearance.fontSize')} description={t('appearance.fontSizeBody')}>
          <SegmentedControl label={t('appearance.fontSize')} value={appearance.fontSize} options={fontSizeOptions} onChange={(fontSize) => setAppearance({ fontSize })} />
        </SettingsRow>
        <SettingsRow label={t('appearance.spacing')}>
          <SegmentedControl label={t('appearance.spacing')} value={appearance.density} options={densityOptions} onChange={(density) => setAppearance({ density })} />
        </SettingsRow>
        <SettingsRow label={t(local ? 'appearance.chatWidth.localLabel' : 'appearance.chatWidth.label')}>
          {/* w-56 (not 64): the row's control slot can't shrink, and at the sm
              breakpoint's narrowest dialog a 256px control overflows the card. */}
          <div className="w-56">
            <div className="relative">
              <div className="pointer-events-none absolute inset-x-[10%] top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--color-border-strong)]">
                <div
                  className="h-full rounded-full bg-[var(--color-accent)]"
                  style={{ width: `${(chatWidthIndex / (CHAT_WIDTH_STOPS.length - 1)) * 100}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={CHAT_WIDTH_STOPS.length - 1}
                step={1}
                value={chatWidthIndex}
                onChange={(e) => onChangeChatWidth(CHAT_WIDTH_STOPS[Number(e.target.value)])}
                aria-label={t(local ? 'appearance.chatWidth.localLabel' : 'appearance.chatWidth.label')}
                aria-valuetext={t(`appearance.chatWidth.${appearance.chatWidth}`)}
                className="chat-width-range focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] rounded-full"
              />
            </div>
            <div className="mt-1 grid grid-cols-5">
              {CHAT_WIDTH_STOPS.map((stop) => (
                <button
                  key={stop}
                  type="button"
                  onClick={() => onChangeChatWidth(stop)}
                  aria-pressed={appearance.chatWidth === stop}
                  className={cn(
                    'min-w-0 text-center text-[11px] leading-tight interactive rounded-[4px] px-0.5',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                    appearance.chatWidth === stop
                      ? 'text-[var(--color-fg)] font-medium'
                      : 'text-[var(--color-fg-subtle)] hover:text-[var(--color-fg-muted)]',
                  )}
                >
                  {t(`appearance.chatWidth.${stop}`)}
                </button>
              ))}
            </div>
          </div>
        </SettingsRow>
        <div className="py-3.5">
          <div className="text-sm font-medium text-[var(--color-fg)]">{t('appearance.font.title')}</div>
          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
            {FONT_PRESETS.map((opt) => {
              const active = appearance.font === opt
              return (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeFont(opt)}
                  style={{ fontFamily: FONT_PREVIEW[opt] }}
                  className={cn(
                    'flex min-w-0 flex-col items-start gap-1.5 rounded-[10px] border bg-[var(--color-surface)] px-3 py-2.5 text-left interactive',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                    active
                      ? 'border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]'
                      : 'border-[var(--color-border)] hover:border-[var(--color-border-strong)]',
                  )}
                >
                  <span className="text-[20px] font-medium leading-none tracking-normal text-[var(--color-fg)]">Aa 字体</span>
                  <span className="text-[11px] leading-tight tracking-normal text-[var(--color-fg-muted)]">
                    {t(`appearance.font.options.${opt}`)}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
        {local && codeBlockWrapRow}
      </SettingsSection>

      {!local && <SettingsSection title={t('appearance.conversation')}>
        <SettingsRow label={t('appearance.answerLayout.label')} description={t('appearance.answerLayout.body')}>
          <SegmentedControl
            label={t('appearance.answerLayout.label')}
            value={answerLayout}
            options={[
              { value: 'smart' as const, label: t('appearance.answerLayout.smart') },
              { value: 'simple' as const, label: t('appearance.answerLayout.simple') },
            ]}
            onChange={onChangeAnswerLayout}
          />
        </SettingsRow>
        <SettingsRow label={t('appearance.userMessageMarkdown.label')} description={t('appearance.userMessageMarkdown.body')}>
          <Switch
            checked={appearance.userMessageMarkdown}
            onCheckedChange={(v) => onToggleUserMessageMarkdown(Boolean(v))}
            aria-label={t('appearance.userMessageMarkdown.label')}
          />
        </SettingsRow>
        {codeBlockWrapRow}
        <div className="py-3.5">
          <div className="text-sm font-medium text-[var(--color-fg)]">{t('appearance.replyAnimation.title')}</div>
          <p className="mt-0.5 max-w-md text-xs leading-normal text-[var(--color-fg-muted)]">{t('appearance.replyAnimation.body')}</p>
          <div className="mt-3">
            <ReplyAnimationPicker value={appearance.replyAnimation} onChange={onChangeReplyAnimation} disabled={replyAnimationSaving} />
          </div>
        </div>
      </SettingsSection>}
    </div>
  )
}

function AccentSwatch({
  preset,
  active,
  onClick,
  label,
  color,
}: {
  preset: AccentPref
  active: boolean
  onClick: () => void
  label: string
  color: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={label}
      data-accent-preset={preset}
      className={cn(
        'relative inline-flex items-center justify-center size-9 rounded-full interactive',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]',
        active
          ? 'shadow-[0_0_0_2px_var(--color-fg),0_0_0_4px_var(--color-bg)]'
          : 'shadow-[inset_0_0_0_1px_oklch(0%_0_0/0.12)] hover:scale-105',
      )}
      style={{ background: color }}
    >
      {active && <Check size={16} className="text-white drop-shadow-[0_0_2px_oklch(0%_0_0/0.6)]" aria-hidden />}
    </button>
  )
}
