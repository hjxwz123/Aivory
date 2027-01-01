import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, BookOpen, FileText, Github, Laptop, Mail, Scale, ServerCog, ShieldCheck } from '@/components/icons'
import { TracedLogo } from '@/components/brand/logo'
import { useLegalConfig } from '@/hooks/use-legal-config'
import { Button } from '@/components/ui/button'
import { isLocalDesktop } from '@/lib/desktop'

const APP_VERSION = typeof __RELEASE_VERSION__ !== 'undefined' ? __RELEASE_VERSION__ : 'dev'
const DOCS_URL = 'https://docs.aivorygo.com'
const GITHUB_URL = 'https://github.com/hjxwz123/Aivory'
const TERMS_URL = '/terms'
const PRIVACY_URL = '/privacy'
const LICENSE_URL = '/licenses/notices.html'

function ResourceCard({
  icon: Icon,
  label,
  value,
  href,
  external = false,
}: {
  icon: React.ElementType
  label: string
  value: string
  href: string
  external?: boolean
}) {
  return (
    <a
      href={href}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      className="group flex min-w-0 items-center gap-3 rounded-[8px] bg-[var(--color-bg-muted)]/70 p-3 interactive hover:bg-[var(--color-surface-sunken)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
    >
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[7px] bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]">
        <Icon size={15} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-[var(--color-fg)]">{label}</div>
        <div className="mt-0.5 truncate text-xs text-[var(--color-fg-muted)]">{value}</div>
      </div>
      {external ? (
        <ArrowUpRight
          size={12}
          aria-hidden
          className="shrink-0 text-[var(--color-fg-faint)] transition-transform duration-150 group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-[var(--color-fg-muted)]"
        />
      ) : null}
    </a>
  )
}

/** Local use: what it offers, and the way to a server. */
function LocalUse() {
  const { t } = useTranslation('settings')
  const openServerSettings = window.aivoryDesktop?.openServerSettings
  return (
    <div data-about-local className="mt-4 flex flex-col gap-3 rounded-[12px] bg-[var(--color-bg-muted)] p-3.5 sm:flex-row sm:items-center">
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-surface)] text-[var(--color-fg-muted)]">
        <Laptop size={15} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-[var(--color-fg)]">{t('about.localTitle')}</div>
        <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-fg-muted)]">{t('about.localBody')}</p>
      </div>
      {openServerSettings ? (
        <Button size="sm" variant="secondary" className="shrink-0 border-transparent bg-[var(--color-surface)] max-sm:self-start"
          leadingIcon={<ServerCog size={14} aria-hidden />} onClick={() => void openServerSettings().catch(() => {})}>
          {t('user.connectServer')}
        </Button>
      ) : null}
    </div>
  )
}

export default function About() {
  const { t } = useTranslation('settings')
  const legalConfig = useLegalConfig()
  const desktop = window.aivoryDesktop
  // Local use has no server: no update feed, legal pages or support address.
  const local = isLocalDesktop()
  const [desktopInfo, setDesktopInfo] = useState<{ version: string; buildId?: string }>()
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    let active = true
    void desktop?.getInfo().then((info) => { if (active) setDesktopInfo(info) }).catch(() => {})
    return () => { active = false }
  }, [desktop])

  return (
    // About has no pinned page header, so it owns the equivalent top padding.
    <div className="mx-auto flex min-h-full w-full max-w-[60rem] flex-1 flex-col pt-5 sm:pt-6">
      <div className="max-w-[42rem]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <TracedLogo size="lg" />
          <span className="shrink-0 rounded-full bg-[var(--color-bg-muted)] px-2.5 py-1 font-mono text-[11px] tabular-nums text-[var(--color-fg-muted)]">
            v{desktopInfo?.version || APP_VERSION}
          </span>
          {desktopInfo?.buildId && (
            <span className="inline-flex select-text items-center gap-1.5 text-xs text-[var(--color-fg-muted)]">
              {t('about.buildId')} <span className="font-mono">{desktopInfo.buildId}</span>
            </span>
          )}
        </div>
        <p className="mt-1 text-xs font-medium text-[var(--color-fg-subtle)]">{t('about.tagline')}</p>
        {local ? <LocalUse /> : desktop ? <div className="mt-3 flex items-center gap-3">
          <span className="text-xs text-[var(--color-fg-muted)]">{t('about.desktopVersion')}</span>
          <Button size="sm" variant="secondary" className="border-transparent bg-[var(--color-bg-muted)]" loading={checking} onClick={() => {
            setChecking(true)
            void desktop.checkUpdates().catch(() => {}).finally(() => setChecking(false))
          }}>{t('about.checkUpdates')}</Button>
        </div> : null}
        <p className="mt-4 text-sm leading-relaxed text-[var(--color-fg-muted)]">{t('about.description')}</p>
      </div>

      <section className="mt-7" aria-labelledby="about-resources-title">
        <h2 id="about-resources-title" className="text-[15px] font-semibold text-[var(--color-fg)]">
          {t('about.resources')}
        </h2>

        <nav className="mt-3 grid gap-2.5 md:grid-cols-2" aria-label={t('about.resources')}>
          <ResourceCard icon={BookOpen} label={t('about.documentation')} value="docs.aivorygo.com" href={DOCS_URL} external />
          <ResourceCard icon={Github} label={t('about.source')} value="hjxwz123/Aivory" href={GITHUB_URL} external />
          {!local && <>
            <ResourceCard icon={FileText} label={t('about.terms')} value={t('about.viewTerms')} href={TERMS_URL} />
            <ResourceCard icon={ShieldCheck} label={t('about.privacyPolicy')} value={t('about.viewPrivacy')} href={PRIVACY_URL} />
          </>}
        </nav>
      </section>

      <footer className="mt-auto pt-6 text-xs text-[var(--color-fg-subtle)]">
        <div className="pt-4">
          <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
            {!local && <a
              href={`mailto:${legalConfig.contactEmail}`}
              className="inline-flex min-w-0 items-center gap-2 rounded-[4px] hover:text-[var(--color-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
            >
              <Mail size={14} className="shrink-0" aria-hidden />
              <span className="shrink-0">{t('about.contactSupport')}:</span>
              <span className="truncate font-medium text-[var(--color-accent)]">{legalConfig.contactEmail}</span>
            </a>}
            <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-[var(--color-fg-faint)]">
              <span>{t('about.copyright', { year: new Date().getFullYear() })}</span>
              <span aria-hidden>·</span>
              <a
                href={LICENSE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-[4px] hover:text-[var(--color-fg-muted)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
              >
                <Scale size={11} aria-hidden />
                {t('about.licenses')}
              </a>
            </span>
          </div>
        </div>
      </footer>
    </div>
  )
}
