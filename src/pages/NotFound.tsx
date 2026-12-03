import { Link } from 'react-router-dom'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight } from '@/components/icons'
import { TracedLogo } from '@/components/brand/logo'
import { Button } from '@/components/ui/button'
import { useTheme } from '@/store/theme'

export default function NotFound() {
  const syncSystem = useTheme((s) => s.syncSystem)
  const { t } = useTranslation(['errors', 'common'])
  useEffect(() => syncSystem(), [syncSystem])

  return (
    <div className="app-viewport relative bg-[var(--color-bg)] text-[var(--color-fg)] flex flex-col">
      <header className="shrink-0 px-5 sm:px-8 h-16 flex items-center">
        <Link to="/" aria-label={t('common:appName')}>
          <TracedLogo size="md" />
        </Link>
      </header>
      <main data-page-scroll className="app-scroll flex flex-1 px-5 py-6">
        <div className="m-auto max-w-md text-center">
          <p className="font-mono text-xs tracking-wider text-[var(--color-fg-subtle)]">
            {t('errors:notFound.kicker')}
          </p>
          <h1 className="mt-3 text-balance text-2xl font-semibold tracking-tight text-[var(--color-fg)] sm:text-3xl">
            {t('errors:notFound.title')}
          </h1>
          <p className="mt-3 text-pretty leading-relaxed text-[var(--color-fg-muted)]">
            {t('errors:notFound.body')}
          </p>
          <div className="mt-8 flex justify-center">
            <Button asChild trailingIcon={<ArrowRight size={14} aria-hidden />}>
              <Link to="/">{t('errors:notFound.back')}</Link>
            </Button>
          </div>
        </div>
      </main>
    </div>
  )
}
