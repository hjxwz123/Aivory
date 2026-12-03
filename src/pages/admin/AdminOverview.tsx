import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleDollarSign,
  Cpu,
  FileText,
  Image,
  MessageSquareText,
  Network,
  Users,
} from '@/components/icons'
import { adminApi, ApiError } from '@/api'
import type { ApiAdminOverview } from '@/api/types'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { inputOutputTokens } from '@/lib/admin-analytics'
import { useLanguage } from '@/store/language'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { AdminOverviewTrends } from '@/components/admin/admin-overview-trends'

interface HealthCheck {
  key: string
  ok: boolean
  label: string
  detail: string
  to: string
}

export default function AdminOverview() {
  const { t } = useTranslation(['admin', 'common'])
  const lang = useLanguage((state) => state.lang)
  const [data, setData] = useState<ApiAdminOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [days, setDays] = useState('30')
  const [loadFailed, setLoadFailed] = useState(false)
  const requestRef = useRef(0)
  const numberFormat = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }), [lang])
  const compactNumberFormat = useMemo(
    () => new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }),
    [lang],
  )

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setLoading(true)
    setLoadFailed(false)
    try {
      const next = await adminApi.overview(Number(days))
      if (request === requestRef.current) setData(next)
    } catch (error) {
      if (request !== requestRef.current) return
      setLoadFailed(true)
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [days, t])

  useEffect(() => {
    void load()
    return () => { requestRef.current += 1 }
  }, [load])

  if (loading && !data) return <PanelFallback />

  if (!data) {
    return (
      <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-sm text-[var(--color-fg-muted)]">
        <p>{t('admin:overview.loadFailed', { defaultValue: 'Could not load the admin overview.' })}</p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {t('common:actions.tryAgain')}
        </Button>
      </div>
    )
  }

  const health = data.health

  const checks: HealthCheck[] = [
    {
      key: 'channel',
      ok: health.channel_ready,
      label: t('admin:overview.checks.channels', { defaultValue: 'Upstream channel' }),
      detail: health.channel_ready
        ? t('admin:overview.checks.channelsReady', { defaultValue: '{{count}} channel(s) configured', count: data.enabled_channel_count })
        : t('admin:overview.checks.channelsMissing', { defaultValue: 'Create a channel before adding usable models.' }),
      to: '/admin/channels',
    },
    {
      key: 'default-model',
      ok: health.default_model_ready,
      label: t('admin:overview.checks.defaultModel', { defaultValue: 'Default chat model' }),
      detail: health.default_model_ready
        ? t('admin:overview.checks.configured', { defaultValue: 'Configured' })
        : t('admin:overview.checks.defaultModelMissing', { defaultValue: 'Chat cannot start until a valid default model is selected.' }),
      to: '/admin/settings/model-policy',
    },
    {
      key: 'task-model',
      ok: health.task_model_ready,
      label: t('admin:overview.checks.taskModel', { defaultValue: 'Internal task model' }),
      detail: health.task_model_ready
        ? health.task_model_inherited
          ? t('admin:overview.checks.currentConversationModel', { defaultValue: 'Uses the current conversation model' })
          : t('admin:overview.checks.configured', { defaultValue: 'Configured' })
        : t('admin:overview.checks.taskModelMissing', {
            defaultValue: 'Select a valid task model or leave it empty to use the current conversation model.',
          }),
      to: '/admin/settings/model-policy',
    },
    {
      key: 'mail',
      ok: health.email_ready,
      label: t('admin:overview.checks.email', { defaultValue: 'Email verification' }),
      detail: !health.email_verification
        ? t('admin:overview.checks.notRequired', { defaultValue: 'Not required' })
        : health.smtp_ready
          ? t('admin:overview.checks.smtpReady', { defaultValue: 'SMTP is configured' })
          : t('admin:overview.checks.smtpMissing', { defaultValue: 'Verification is enabled but SMTP is incomplete.' }),
      to: health.smtp_ready ? '/admin/settings/registration' : '/admin/settings/email',
    },
    {
      key: 'storage',
      ok: health.storage_ready,
      label: t('admin:overview.checks.storage', { defaultValue: 'Persistent storage' }),
      detail: !health.storage_provider
        ? t('admin:overview.checks.storageMissing', {
            defaultValue: 'Archived workspaces and application objects are not persisted.',
          })
        : health.storage_provider === 'local'
          ? t('admin:overview.checks.storageLocal', {
              defaultValue: 'Local storage selected; workspace persistence still requires the sandbox volume to be mounted.',
            })
          : health.storage_ready
            ? t('admin:overview.checks.storageReady', {
                defaultValue: 'Provider: {{provider}}',
                provider: health.storage_provider,
              })
            : t('admin:overview.checks.storageIncomplete', {
                defaultValue: '{{provider}} is selected but required storage fields are incomplete.',
                provider: health.storage_provider,
              }),
      to: '/admin/storage',
    },
    {
      key: 'payments',
      ok: health.payments_ready,
      label: t('admin:overview.checks.payments', { defaultValue: 'Payment checkout' }),
      detail: data.payment_channel_count === 0
        ? t('admin:overview.checks.paymentsUnused', { defaultValue: 'No payment channel configured' })
        : data.payment_method_count > 0
          ? t('admin:overview.checks.paymentMethodsReady', { defaultValue: '{{count}} payment method(s) available', count: data.payment_method_count })
          : t('admin:overview.checks.paymentMethodMissing', { defaultValue: 'A channel exists but no user-facing payment method is bound to it.' }),
      to: data.payment_channel_count === 0 ? '/admin/payment-channels' : '/admin/payment-methods',
    },
  ]

  const summary = [
    {
      key: 'users',
      icon: Users,
      label: t('admin:overview.metrics.users', { defaultValue: 'Users' }),
      value: data.user_count,
      to: '/admin/users',
    },
    {
      key: 'models',
      icon: Cpu,
      label: t('admin:overview.metrics.models', { defaultValue: 'Models' }),
      value: data.model_count,
      to: '/admin/models',
    },
    {
      key: 'channels',
      icon: Network,
      label: t('admin:overview.metrics.channels', { defaultValue: 'Channels' }),
      value: data.channel_count,
      to: '/admin/channels',
    },
    {
      key: 'groups',
      icon: CircleDollarSign,
      label: t('admin:overview.metrics.plans', { defaultValue: 'Plans' }),
      value: data.group_count,
      to: '/admin/user-groups',
    },
  ]

  const todaySummary = data.today
    ? [
        {
          key: 'turns',
          icon: MessageSquareText,
          label: t('admin:analytics.stats.turns', { defaultValue: 'Delivered turns' }),
          value: numberFormat.format(data.today.turns),
        },
        {
          key: 'users',
          icon: Users,
          label: t('admin:analytics.stats.users', { defaultValue: 'Active users' }),
          value: numberFormat.format(data.today.users),
        },
        {
          key: 'tokens',
          icon: FileText,
          label: t('admin:analytics.stats.tokens', { defaultValue: 'Input + output tokens' }),
          value: compactNumberFormat.format(inputOutputTokens(data.today)),
        },
        {
          key: 'images',
          icon: Image,
          label: t('admin:analytics.details.images', { defaultValue: 'Images' }),
          value: numberFormat.format(data.today.images_count),
        },
      ]
    : null

  return (
    <div>
      <AdminPageHeader
        title={t('admin:overview.title', { defaultValue: 'Admin overview' })}
        description={t('admin:overview.lead', { defaultValue: 'Configuration health and the main resources managed by this deployment.' })}
      />

      <div className="mt-6 grid grid-cols-2 lg:grid-cols-4">
        {summary.map((item) => (
          <Link
            key={item.key}
            to={item.to}
            className="group flex min-w-0 items-center gap-3 rounded-[8px] px-4 py-4 interactive hover:bg-[var(--color-bg-muted)]/55 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]"
          >
            <item.icon
              size={17}
              className="shrink-0 text-[var(--color-fg-subtle)] group-hover:text-[var(--color-fg-muted)]"
              aria-hidden
            />
            <div className="min-w-0">
              <span className="block text-lg font-semibold tabular-nums text-[var(--color-fg)]">
                {numberFormat.format(item.value)}
              </span>
              <span className="block truncate text-[12px] text-[var(--color-fg-subtle)]">{item.label}</span>
            </div>
          </Link>
        ))}
      </div>

      {health.all_ready ? (
        <>
        <section className="mt-8">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--color-fg)]">
                {t('admin:overview.todayTitle', { defaultValue: "Today's statistics" })}
              </h2>
              <p className="mt-1 text-[13px] text-[var(--color-fg-muted)]">
                {t('admin:overview.todayLead', { defaultValue: 'Usage recorded over the past 24 hours.' })}
              </p>
            </div>
          </div>

          {todaySummary ? (
            <div className="mt-4 grid grid-cols-2 lg:grid-cols-4">
              {todaySummary.map((item) => (
                <Link
                  key={item.key}
                  to="/admin/analytics"
                  className="group flex min-w-0 items-center gap-3 rounded-[8px] px-4 py-4 interactive hover:bg-[var(--color-bg-muted)]/55 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]"
                >
                  <item.icon
                    size={17}
                    className="shrink-0 text-[var(--color-fg-subtle)] group-hover:text-[var(--color-fg-muted)]"
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <span className="block text-lg font-semibold tabular-nums text-[var(--color-fg)]">{item.value}</span>
                    <span className="block truncate text-[12px] text-[var(--color-fg-subtle)]">{item.label}</span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className="mt-4 px-2 py-5 text-[13px] text-[var(--color-fg-muted)]" role="status">
              {t('admin:overview.todayLoadFailed', { defaultValue: "Today's statistics could not be loaded. Refresh to try again." })}
            </div>
          )}
        </section>
        <AdminOverviewTrends
          data={data.trends}
          days={days}
          onDaysChange={setDays}
          onRefresh={() => void load()}
          loading={loading}
          failed={loadFailed}
        />
        </>
      ) : (
      <section className="mt-8">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--color-fg)]">
              {t('admin:overview.healthTitle', { defaultValue: 'Configuration health' })}
            </h2>
            <p className="mt-1 text-[13px] text-[var(--color-fg-muted)]">
              {t('admin:overview.healthLead', { defaultValue: 'Resolve warnings before enabling the related feature for users.' })}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            {t('admin:overview.trends.refresh')}
          </Button>
        </div>

        <ul className="mt-4">
          {checks.map((check) => (
            <li key={check.key}>
              <Link to={check.to} className="group flex min-h-16 items-center gap-3 px-2 py-3 interactive hover:bg-[var(--color-bg-muted)]/55">
                {check.ok ? (
                  <CheckCircle2 size={17} className="shrink-0 text-[var(--color-success)]" aria-hidden />
                ) : (
                  <AlertTriangle size={17} className="shrink-0 text-[var(--color-warning)]" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-[var(--color-fg)]">{check.label}</p>
                  <p className="mt-0.5 text-[12px] leading-4 text-[var(--color-fg-subtle)]">{check.detail}</p>
                </div>
                <ArrowRight size={14} className="shrink-0 text-[var(--color-fg-faint)] group-hover:text-[var(--color-fg-muted)]" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      )}
    </div>
  )
}
