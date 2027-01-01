import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock } from '@/components/icons'
import { SettingsRow, SettingsSection } from './SettingsLayout'
import { SettingsPageHeader } from '@/components/settings/settings-section'
import { useSettings } from '@/store/settings'
import { useModels } from '@/store/models'
import { useAuth } from '@/store/auth'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from '@/hooks/use-toast'
import { userCan } from '@/lib/user-permissions'
import { workspaceCapabilitiesForScope } from '@/lib/workspace-permissions'
import { useWorkspaces } from '@/store/workspaces'
import { persistUserSettings } from '@/lib/user-settings'
import { isLocalDesktop } from '@/lib/desktop'

const LocalWorkModels = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-model-settings')) : null
const WorkPresets = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-presets-settings')) : null
const WorkCompaction = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/components/work/work-compaction-settings')) : null

export default function Models() {
  return isLocalDesktop() ? <LocalModels /> : <ServerModels />
}

/** Local use: only the work models, compaction and presets of this computer. */
function LocalModels() {
  const { t } = useTranslation('settings')
  return (
    <div className="mx-auto max-w-[60rem]">
      <SettingsPageHeader title={t('models.title')} />
      {LocalWorkModels && WorkCompaction && WorkPresets && (
        <Suspense fallback={null}>
          <LocalWorkModels />
          <WorkCompaction />
          <WorkPresets />
        </Suspense>
      )}
    </div>
  )
}

function ServerModels() {
  const models = useSettings((s) => s.models)
  const setModels = useSettings((s) => s.setModels)
  const list = useModels((s) => s.models)
  const imageModels = useModels((s) => s.imageModels)
  const modelsLoaded = useModels((s) => s.loaded)
  const load = useModels((s) => s.load)
  const setGlobalDefaultModel = useModels((s) => s.setDefaultId)
  // With no saved choice (or one no longer offered) the composer falls back to
  // the site default; show that same model here instead of an empty field.
  const effectiveDefaultId = useModels((s) => s.defaultId)
  const user = useAuth((s) => s.user)
  const workspacePolicy = useWorkspaces((state) =>
    state.activeId ? state.policies[state.activeId] : undefined,
  )
  const workspaceId = useWorkspaces((state) => state.activeId)
  const domainLocked = useWorkspaces((state) => __AIVORY_DESKTOP_AGENT__ && Boolean(state.lockedWorkspaceId))
  const workspacesLoaded = useWorkspaces((state) => state.loaded)
  const workspacePolicyLoading = useWorkspaces((state) =>
    state.activeId ? state.policyLoading[state.activeId] === true : false,
  )
  const workspaceSwitching = useWorkspaces((state) => state.switching)
  const workspacePolicyError = useWorkspaces((state) =>
    state.activeId ? state.policyErrors[state.activeId] : null,
  )
  const workspaceCaps = workspaceCapabilitiesForScope(workspaceId, workspacePolicy, {
    workspacesLoaded,
    policyLoading: workspacePolicyLoading,
    switching: workspaceSwitching,
    policyError: workspacePolicyError,
  })
  const canDraw = userCan(user, 'allow_drawing') && workspaceCaps.drawing
  const { t } = useTranslation(['settings', 'common'])

  // Image-generation model pre-selection (§4.12-B). Persists to user settings.
  const [imageModelId, setImageModelId] = useState(() => {
    const value = useAuth.getState().user?.settings?.image_model_id
    return typeof value === 'string' ? value : ''
  })

  useEffect(() => {
    if (!modelsLoaded) void load()
  }, [load, modelsLoaded])

  // Instant-apply settings: the control itself shows the new value, so only a
  // failure needs a message — and it restores the previous value.
  const onPickImageModel = (id: string) => {
    const prev = imageModelId
    setImageModelId(id)
    void persistUserSettings({ image_model_id: id }).catch((e) => {
      setImageModelId(prev)
      toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
    })
  }

  const onPickResponseLength = (v: typeof models.responseLength) => {
    const prev = models.responseLength
    setModels({ responseLength: v })
    void persistUserSettings({ response_length: v }).catch((e) => {
      setModels({ responseLength: prev })
      toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
    })
  }

  const onPickDefaultModel = (id: string) => {
    const prev = models.defaultModelId
    setModels({ defaultModelId: id })
    setGlobalDefaultModel(id)
    void persistUserSettings({ default_model_id: id })
      .catch((e) => {
        setModels({ defaultModelId: prev })
        setGlobalDefaultModel(prev)
        toast.error(t('common:actions.saveFailed'), e instanceof Error ? e.message : undefined)
      })
  }

  return (
    <div className="mx-auto max-w-[60rem]">
      <SettingsPageHeader title={t('settings:models.title')} />
      {__AIVORY_DESKTOP_AGENT__ && LocalWorkModels && !workspaceId && !domainLocked && window.aivoryDesktop?.agent && (
        <Suspense fallback={null}><LocalWorkModels /></Suspense>
      )}
      {__AIVORY_DESKTOP_AGENT__ && WorkCompaction && !workspaceId && !domainLocked && window.aivoryDesktop?.agent && (
        <Suspense fallback={null}><WorkCompaction /></Suspense>
      )}
      {__AIVORY_DESKTOP_AGENT__ && WorkPresets && !workspaceId && !domainLocked && window.aivoryDesktop?.agent && (
        <Suspense fallback={null}><WorkPresets /></Suspense>
      )}

      <SettingsSection title={t('settings:models.chatTitle')}>
        <SettingsRow label={t('settings:models.defaultModel')} description={t('settings:models.defaultBody')}>
          <Select
            value={list.some((m) => m.id === models.defaultModelId) ? models.defaultModelId : effectiveDefaultId}
            onValueChange={onPickDefaultModel}
          >
            <SelectTrigger className="w-64" aria-label={t('settings:models.defaultModel')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {list.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  <span className="inline-flex items-center gap-2">{m.label}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={t('settings:models.responseLength')} description={t('settings:models.responseLengthBody')}>
          <Select
            value={models.responseLength}
            onValueChange={(v) => onPickResponseLength(v as typeof models.responseLength)}
          >
            <SelectTrigger className="w-64" aria-label={t('settings:models.responseLength')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="concise">{t('settings:models.concise')}</SelectItem>
              <SelectItem value="balanced">{t('settings:models.balanced')}</SelectItem>
              <SelectItem value="detailed">{t('settings:models.detailed')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsSection>

      {canDraw ? (
        <SettingsSection title={t('settings:models.imageTitle')}>
          <SettingsRow label={t('settings:models.imageModel')} description={t('settings:models.imageModelBody')}>
            <Select value={imageModelId} onValueChange={onPickImageModel} disabled={imageModels.length === 0}>
              <SelectTrigger className="w-64" aria-label={t('settings:models.imageModel')}>
                <SelectValue
                  placeholder={
                    imageModels.length === 0 ? t('settings:models.imageNone') : t('settings:models.imagePick')
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {imageModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    <span className="inline-flex items-center gap-2">{m.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={t('settings:models.available')}
        description={t('settings:models.availableBody')}
      >
        {list.length === 0 ? (
          <div className="py-5 text-sm text-[var(--color-fg-muted)]">{t('common:common.loading')}</div>
        ) : (
          list.map((m) => (
            <div key={m.id} className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-medium text-[var(--color-fg)]">{m.label}</h3>
                    <span className="text-[11px] uppercase tracking-wide text-[var(--color-fg-subtle)]">{m.kind}</span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--color-fg-muted)] leading-relaxed">{m.description}</p>
                </div>
                {!m.enabled && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 text-xs text-[var(--color-fg-muted)]">
                    <Lock size={11} aria-hidden /> {t('settings:models.locked')}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </SettingsSection>
    </div>
  )
}
