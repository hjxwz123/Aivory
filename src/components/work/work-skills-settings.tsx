import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Folder, Search, Sparkles } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { agentCall, workspaceName, type WorkSkillEntry, type WorkSkillView } from '@/lib/desktop-agent'
import { marketItemUrl, workSkillDescription } from '@/lib/work-market'
import { workLibraryErrorKey } from './work-errors'
import { WorkImportDialog, WorkRemoveResource } from './work-library-dialog'
import { WorkLibrarySection, WorkResourceMenu } from './work-library-ui'
import { WorkCard, WorkCardGrid, WorkCardSkeletons, WorkCatalogLogo, WorkMarketLink } from './work-market-ui'
import { WorkEmptyState, WorkNotice } from './work-ui'

/** 我的 skills: what is installed on this computer, then the folder and package skills Pi finds. */
export function WorkSkillsSettings({ view, failed, query, importing, onReload, onInstalled, onCloseImport, onDiscover }: {
  view: WorkSkillView | null
  failed: boolean
  query: string
  importing: boolean
  onReload: () => void
  onInstalled: (installed: WorkSkillEntry[]) => void
  onCloseImport: () => void
  onDiscover: () => void
}) {
  const { t, i18n } = useTranslation('work')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<WorkSkillEntry | null>(null)

  const change = async (method: string, params: Record<string, unknown>) => {
    setBusy(true)
    try {
      onInstalled(await agentCall<WorkSkillEntry[]>(method, params))
      return true
    } catch (error) { toast.error(t(workLibraryErrorKey(error))); return false }
    finally { setBusy(false) }
  }
  const term = query.trim().toLowerCase()
  const language = i18n.resolvedLanguage ?? i18n.language
  const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(term))
  const installed = (view?.installed ?? []).map((skill) => ({ skill, description: workSkillDescription(skill, language) }))
    .filter(({ skill, description }) => matches(skill.title, skill.name, description, skill.description))
  const external = view?.external.filter((skill) => matches(skill.name, skill.description, skill.cwd ?? '')) ?? []

  return (
    <>
      {failed && !view ? (
        <WorkNotice tone="danger" action={<Button variant="ghost" size="xs" onClick={onReload}>{t('memory.retry')}</Button>}>
          {t('library.loadFailed')}
        </WorkNotice>
      ) : !view ? <WorkCardSkeletons count={3} /> : term && !installed.length && !external.length ? (
        <WorkEmptyState icon={Search} title={t('library.noMatches')} />
      ) : (
        <div className="space-y-8" data-work-mine="skill">
          {installed.length ? (
            <WorkCardGrid aria-label={t('library.mine')}>
              {installed.map(({ skill, description }) => (
                <WorkCard key={skill.name} data-work-skill={skill.name}
                  logo={<WorkCatalogLogo src={skill.logo || skill.catalog?.logo} name={skill.title} seed={skill.catalog?.id ?? skill.name} icon={skill.catalog ? undefined : Sparkles} />}
                  title={skill.title}
                  corner={(
                    <>
                      {skill.catalog && <WorkMarketLink href={marketItemUrl('skill', skill.catalog.id)} name={skill.title} />}
                      <WorkResourceMenu name={skill.title} busy={busy} onRemove={() => setRemoving(skill)} />
                    </>
                  )}
                  description={description}
                  footer={<span className="truncate font-mono text-[11.5px] text-[var(--color-fg-subtle)]" title={skill.name}>/{skill.name}</span>}
                  action={<Switch checked={skill.enabled} disabled={busy} aria-label={t('mcp.enable', { name: skill.title })}
                    onCheckedChange={(enabled) => void change('skills.setEnabled', { name: skill.name, enabled })} />} />
              ))}
            </WorkCardGrid>
          ) : !term && (
            <WorkEmptyState icon={Sparkles} title={t('library.mineEmptySkills')} description={t('library.mineEmptySkillsDetail')}
              action={<Button size="sm" variant="secondary" onClick={onDiscover}>{t('library.goDiscover')}</Button>} />
          )}
          {external.length > 0 && (
            <WorkLibrarySection title={t('library.externalSkills')} count={external.length}>
              <p className="text-xs leading-relaxed text-[var(--color-fg-subtle)] sm:px-2">{t('library.externalSkillsDetail')}</p>
              <WorkCardGrid className="mt-2">
                {external.map((skill) => (
                  <WorkCard key={skill.file} logo={<WorkCatalogLogo name={skill.name} icon={Folder} />} title={skill.name}
                    meta={skill.cwd ? workspaceName(skill.cwd) : undefined} description={skill.description} />
                ))}
              </WorkCardGrid>
            </WorkLibrarySection>
          )}
        </div>
      )}
      {importing && <WorkImportDialog kind="skill" onImport={onInstalled} onClose={onCloseImport} />}
      {removing && <WorkRemoveResource name={removing.title} busy={busy} onClose={() => setRemoving(null)} onRemove={() => {
        void change('skills.remove', { name: removing.name }).then((ok) => { if (ok) setRemoving(null) })
      }} />}
    </>
  )
}
