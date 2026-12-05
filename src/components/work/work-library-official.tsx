import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Blocks, Check, Loader2, Plus, Sparkles } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import type { WorkMcpView, WorkSkillEntry } from '@/lib/desktop-agent'
import { resolveLucideIcon } from '@/lib/lucide-icons'
import { activateWorkTools, importWorkConnector, importWorkSkill } from '@/lib/work-tools'
import type { WorkOfficial, WorkOfficialItem } from './use-work-official'
import { workLibraryErrorKey } from './work-errors'
import { WorkLibraryLine, WorkLibrarySection, WorkResourceRow } from './work-library-ui'

type Props = {
  official: WorkOfficial
  /** The official items that match the search. */
  rows: WorkOfficialItem[]
  searching: boolean
  /** Catalog ids already copied to this computer. */
  addedIds: string[]
} & (
  | { kind: 'mcp'; onAdded: (view: WorkMcpView) => void }
  | { kind: 'skill'; onAdded: (installed: WorkSkillEntry[]) => void }
)

/**
 * 官方: the administrators' connectors or skills, listed first in the work
 * library. Adding one copies it to this computer, where it joins 我的.
 */
export function WorkOfficialSection(props: Props) {
  const { official, rows, searching, addedIds, kind } = props
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState<string | null>(null)
  if (searching && !rows.length) return null

  const add = async (id: string) => {
    setBusy(id)
    try {
      if (props.kind === 'mcp') props.onAdded(await importWorkConnector(id))
      else {
        const result = await importWorkSkill(id)
        props.onAdded(result.installed)
        if (result.partial) {
          toast.warning(t('library.partial'))
          return
        }
      }
      toast.success(t('library.addedToast'))
    } catch (error) {
      toast.error(t(workLibraryErrorKey(error)))
    } finally { setBusy(null) }
  }

  return (
    <WorkLibrarySection title={t('library.official')} count={official.state === 'ready' ? rows.length : undefined} data-work-official={kind}>
      {!official.signedIn ? <WorkLibraryLine>{t('library.officialSignIn')}</WorkLibraryLine>
        : official.state === 'failed' ? (
          <WorkLibraryLine action={<Button size="xs" variant="ghost" onClick={() => void activateWorkTools()}>{t('memory.retry')}</Button>}>
            {t('library.catalogFailed')}
          </WorkLibraryLine>
        ) : official.state !== 'ready' ? (
          <div role="status" aria-label={t('tools.loading')} className="flex h-14 items-center justify-center text-[var(--color-fg-faint)]">
            <Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" />
          </div>
        ) : !rows.length ? (
          <WorkLibraryLine>{t(kind === 'skill' ? 'library.officialNoSkills' : 'library.officialNoConnectors')}</WorkLibraryLine>
        ) : (
          <ul className="quiet-list" aria-label={t('library.official')}>
            {rows.map((item) => {
              const added = addedIds.includes(item.id)
              const Icon = kind === 'skill' ? Sparkles : resolveLucideIcon(item.icon) ?? Blocks
              return (
                <WorkResourceRow key={item.id} icon={<Icon size={16} aria-hidden />} name={item.name} detail={item.description}
                  data-work-official-item={item.id}>
                  {added ? (
                    <span className="inline-flex items-center gap-1 px-1 text-[12.5px] text-[var(--color-fg-muted)]" data-work-official-added>
                      <Check size={13} aria-hidden className="text-[var(--color-success)]" />{t('library.added')}
                    </span>
                  ) : !item.available ? (
                    <span className="max-w-28 px-1 text-right text-[12px] leading-tight text-[var(--color-fg-subtle)] sm:max-w-none">{t('library.unavailable')}</span>
                  ) : (
                    <Button size="xs" variant="secondary" loading={busy === item.id} disabled={busy !== null}
                      leadingIcon={<Plus size={13} aria-hidden />} aria-label={t('library.addNamed', { name: item.name })}
                      onClick={() => void add(item.id)}>
                      {t('library.add')}
                    </Button>
                  )}
                </WorkResourceRow>
              )
            })}
          </ul>
        )}
    </WorkLibrarySection>
  )
}
