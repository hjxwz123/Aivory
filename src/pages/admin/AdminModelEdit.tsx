import { availablePolicyModels } from '@/lib/admin-model-policy'
import { effectiveModelProtocol, protocolForKind } from '@/lib/model-protocol'
import { ModelProtocolSelect } from '@/components/admin/model-protocol-select'
/**
 * AdminModelEdit — full settings page for one model.
 *
 * Basic fields and channel bindings stay visible. Advanced settings are
 * grouped into tabs, with inactive editors kept mounted to preserve drafts.
 *
 * No GET-single endpoint upstream — we re-fetch the model list and find by ID,
 * which is cheap (admin model lists are small) and stays consistent with how
 * the list page reads.
 */
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  BookOpen,
  Check,
  CircleHelp,
  Download,
  Globe,
  Image as ImageIcon,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
  Wrench,
} from '@/components/icons'
import { adminApi, ApiError, type ApiMCPServer } from '@/api'
import type {
  ApiBuiltinTool,
  ApiChannel,
  ApiModel,
  ApiModelTag,
  ApiModelChannelBinding,
  ApiOfficialToolDefinition,
  ApiSkill,
} from '@/api/types'
import { Button } from '@/components/ui/button'
import { AdminDetailHeader } from '@/components/admin/admin-detail-header'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { IconPicker } from '@/components/admin/icon-picker'
import { IconUploader } from '@/components/admin/icon-uploader'
import { ParamControlsEditor } from '@/components/admin/param-controls-editor'
import { ModelQuotaEditor } from '@/components/admin/model-quota-editor'
import { ModelGroupAccessEditor } from '@/components/admin/model-group-access-editor'
import { AdminSortableList } from '@/components/admin/AdminSortableList'
import { Badge } from '@/components/ui/badge'
import { LucideGlyph } from '@/components/ui/lucide-icon'
import { toast } from '@/hooks/use-toast'
import {
  replaceVisibleBuiltinToolNames,
  resolveBuiltinToolNames,
  toggleBuiltinToolName,
} from '@/lib/builtin-tools'
import {
  isSelectableMCPServer,
  materializeModelMCPServerIDs,
  replaceAvailableModelMCPServerIDs,
  resolveModelMCPServerIDs,
  toggleModelMCPServerID,
} from '@/lib/model-mcp-tools'
import { showsDedicatedImageControls } from '@/lib/admin-model-sections'
import { embeddingGuardErrorText } from '@/lib/admin-embedding-errors'
import { cn } from '@/lib/utils'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { AdminAdvancedDisclosure } from '@/components/admin/admin-advanced-disclosure'
import { SettingsBlock, SettingsSection } from '@/components/settings/settings-section'

const KINDS = ['chat', 'image', 'embedding', 'decision'] as const
const TOOL_MODES = ['native', 'prompt', 'none'] as const
const BUILTIN_TOOL_ICONS: Record<string, typeof Wrench> = {
  aivory_web_search: Search,
  web_fetch: Globe,
  fetch_image: Download,
  python_execute: SquareTerminal,
  image_generate: ImageIcon,
  use_skill: BookOpen,
  save_memory: Sparkles,
}
let officialToolDraftSequence = 0

function officialToolDraftId(): string {
  officialToolDraftSequence += 1
  return `official-tool-${officialToolDraftSequence}`
}

type OfficialToolDraft = Omit<ApiOfficialToolDefinition, 'request'> & { id: string; request_text: string }
type Draft = Partial<ApiModel> & {
  param_controls_text: string
  extra_params_text: string
  official_tools_draft: OfficialToolDraft[]
  official_tools_dirty: boolean
}

function pcToText(pc: unknown): string {
  if (typeof pc === 'string') return pc
  try {
    return JSON.stringify(pc ?? [], null, 2)
  } catch {
    return '[]'
  }
}

function humanizeToolName(name: string): string {
  return name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function extraParamsToText(params: unknown): string {
  if (typeof params === 'string') return params
  try {
    return JSON.stringify(params ?? {}, null, 2)
  } catch {
    return '{}'
  }
}

type ExtraParamsValidation =
  | { valid: true; value: Record<string, unknown> }
  | { valid: false; error: 'invalidJSON' | 'notObject' }

function parseExtraParams(text: string): ExtraParamsValidation {
  const trimmed = text.trim()
  if (!trimmed) return { valid: true, value: {} }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, error: 'notObject' }
    }
    return { valid: true, value: parsed as Record<string, unknown> }
  } catch {
    return { valid: false, error: 'invalidJSON' }
  }
}

function legacyOfficialToolDraft(value: unknown): OfficialToolDraft | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (!name) return null
  const known: Record<string, { icon: string; request: Record<string, unknown> }> = {
    web_search: {
      icon: 'search',
      request: { tools: [{ type: 'web_search', search_context_size: 'medium' }] },
    },
    code_interpreter: {
      icon: 'terminal',
      request: { tools: [{ type: 'code_interpreter', container: { type: 'auto' } }] },
    },
    image_generation: {
      icon: 'image',
      request: { tools: [{ type: 'image_generation' }] },
    },
  }
  const fallback = { icon: 'wrench', request: { tools: [{ type: name }] } }
  const definition = known[name] ?? fallback
  return {
    id: officialToolDraftId(),
    name,
    icon: definition.icon,
    request_text: extraParamsToText(definition.request),
  }
}

function modelToDraft(m: ApiModel, channel?: ApiChannel): Draft {
  const officialTools = Array.isArray(m.official_tools)
    ? (m.official_tools as unknown[]).flatMap((tool) => {
        const legacy = legacyOfficialToolDraft(tool)
        if (legacy) return [legacy]
        if (typeof tool !== 'object' || tool === null || typeof (tool as ApiOfficialToolDefinition).name !== 'string') {
          return []
        }
        const definition = tool as ApiOfficialToolDefinition
        return [{
          id: officialToolDraftId(),
          name: definition.name,
          icon: typeof definition.icon === 'string' ? definition.icon : '',
          request_text: extraParamsToText(definition.request),
        }]
      })
    : []
  return {
    ...m,
    protocol: effectiveModelProtocol(m, channel),
    param_controls_text: pcToText(m.param_controls),
    extra_params_text: extraParamsToText(m.extra_params),
    official_tools_draft: officialTools,
    official_tools_dirty: false,
  }
}

function legacyChannelBinding(
  model: { id: string; channel_id?: string; fallback_channel_id?: string },
  channels: ApiChannel[],
  role: 'regular' | 'fallback',
): ApiModelChannelBinding[] {
  const channelID = role === 'regular' ? model.channel_id : model.fallback_channel_id
  if (!channelID) return []
  const channel = channels.find((row) => row.id === channelID)
  return [{
    id: `legacy-${model.id}-${role}`, model_id: model.id, channel_id: channelID, role,
    priority: 1, weight: 100, channel_name: channel?.name, channel_type: channel?.type,
    channel_enabled: channel?.enabled ?? false, channel_auto_disabled_until: channel?.auto_disabled_until,
    disabled_until: 0, consecutive_errors: 0, consecutive_timeouts: 0, updated_at: 0,
  }]
}

function unifyChannelBindings(
  regular: ApiModelChannelBinding[],
  fallback: ApiModelChannelBinding[],
): { regular: ApiModelChannelBinding[]; fallback: ApiModelChannelBinding[] } {
  const rows = regular.map((binding) => ({ ...binding, role: 'regular' as const }))
  const used = new Set(rows.map((binding) => binding.channel_id))
  const lastPriority = rows.reduce((highest, binding) => Math.max(highest, binding.priority), 0)
  const legacyFallback = [...fallback]
    .sort((a, b) => a.priority - b.priority || a.channel_id.localeCompare(b.channel_id))
    .filter((binding) => !used.has(binding.channel_id))
    .map((binding) => ({ ...binding, role: 'regular' as const, priority: lastPriority + Math.max(1, binding.priority) }))
  return { regular: [...rows, ...legacyFallback], fallback: [] }
}

function ChannelRoutingHint({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={open ? '' : <span className="block max-w-[min(320px,calc(100vw-40px))] whitespace-normal leading-5">{text}</span>}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" className="size-6 shrink-0 text-[var(--color-fg-muted)]" aria-label={label}>
            <CircleHelp size={14} aria-hidden />
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        className="min-w-0 max-w-[calc(100vw-32px)] w-80 rounded-[8px] border-0 p-3 text-xs leading-5 text-[var(--color-fg)]"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {text}
      </PopoverContent>
    </Popover>
  )
}

export default function AdminModelEdit() {
  const { t, i18n } = useTranslation(['admin', 'common'])
  const navigate = useNavigate()
  const { id = '' } = useParams<{ id: string }>()
  const [channels, setChannels] = useState<ApiChannel[]>([])
  const [capabilityChannels, setCapabilityChannels] = useState<ApiChannel[]>([])
  const [bindings, setBindings] = useState<{ regular: ApiModelChannelBinding[]; fallback: ApiModelChannelBinding[] }>({ regular: [], fallback: [] })
  const [bindingsLoadError, setBindingsLoadError] = useState(false)
  const [bindingsRetrying, setBindingsRetrying] = useState(false)
  const [recoveringBinding, setRecoveringBinding] = useState('')
  const [allTags, setAllTags] = useState<ApiModelTag[]>([])
  const [allSkills, setAllSkills] = useState<ApiSkill[]>([])
  const [builtinTools, setBuiltinTools] = useState<ApiBuiltinTool[]>([])
  const [builtinToolsLoading, setBuiltinToolsLoading] = useState(true)
  const [builtinToolsError, setBuiltinToolsError] = useState(false)
  const [mcpServers, setMCPServers] = useState<ApiMCPServer[]>([])
  const [mcpServersLoading, setMCPServersLoading] = useState(true)
  const [mcpServersError, setMCPServersError] = useState(false)
  const [moderationModelConfigured, setModerationModelConfigured] = useState(false)
  const [globalTTFTSeconds, setGlobalTTFTSeconds] = useState(0)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [saving, setSaving] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [advancedTab, setAdvancedTab] = useState('policy')
  const [fastToggling, setFastToggling] = useState(false)
  const fastTogglingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setDraft(null)
      setBindings({ regular: [], fallback: [] })
      setBindingsLoadError(false)
      setBuiltinToolsLoading(true)
      setBuiltinToolsError(false)
      setMCPServersLoading(true)
      setMCPServersError(false)
      try {
        const [c, m, tg, sk, bt, mcp, settingsResult] = await Promise.all([
          adminApi.channels(),
          adminApi.models(),
          adminApi.modelTags().catch(() => [] as ApiModelTag[]),
          adminApi.skills().catch(() => [] as ApiSkill[]),
          // Keep the rest of model editing available during a rolling deploy
          // where an older backend may not expose the registry endpoint yet,
          // without mistaking that failure for a real empty registry.
          adminApi
            .builtinTools()
            .then((tools) => ({ tools, failed: false }))
            .catch(() => ({ tools: [] as ApiBuiltinTool[], failed: true })),
          adminApi
            .mcpServers()
            .then((servers) => ({ servers, failed: false }))
            .catch(() => ({ servers: [] as ApiMCPServer[], failed: true })),
          adminApi
            .settings()
            .then((value) => ({ value, failed: false }))
            .catch(() => ({ value: {} as Record<string, unknown>, failed: true })),
        ])
        if (cancelled) return
        setChannels(c)
        setAllTags(tg)
        setAllSkills(sk)
        setBuiltinTools(bt.tools)
        setBuiltinToolsError(bt.failed)
        setMCPServers(mcp.servers)
        setMCPServersError(mcp.failed)
        const moderationModelId =
          typeof settingsResult.value.moderation_model_id === 'string' ? settingsResult.value.moderation_model_id.trim() : ''
        setGlobalTTFTSeconds(Math.max(0, Number(settingsResult.value.fallback_ttft_sec) || 0))
        const hasModerationModel = availablePolicyModels(m, c, 'moderation_model_id').some(
          (model) => model.id === moderationModelId,
        )
        setModerationModelConfigured(!settingsResult.failed && hasModerationModel)
        const found = m.find((row) => row.id === id)
        if (!found) {
          setNotFound(true)
          setDraft(null)
        } else {
          setNotFound(false)
          setDraft(modelToDraft(found, c.find((channel) => channel.id === found.channel_id)))
          try {
            const loadedBindings = await adminApi.modelChannels(id)
            if (!cancelled) {
              // Older models may only carry the single-channel fields.
              const hasBindings = (loadedBindings.regular?.length ?? 0) + (loadedBindings.fallback?.length ?? 0) > 0
              setBindings(hasBindings
                ? unifyChannelBindings(loadedBindings.regular ?? [], loadedBindings.fallback ?? [])
                : unifyChannelBindings(
                    legacyChannelBinding(found, c, 'regular'),
                    legacyChannelBinding(found, c, 'fallback'),
                  ))
              setBindingsLoadError(false)
            }
          } catch {
            if (!cancelled) setBindingsLoadError(true)
          }
        }
      } catch (e) {
        if (!cancelled) toast.error(e instanceof ApiError ? e.message : i18n.t('admin:common.failed'))
      } finally {
        if (!cancelled) {
          setBuiltinToolsLoading(false)
          setMCPServersLoading(false)
          setLoading(false)
        }
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [id, i18n])

  useEffect(() => {
    let cancelled = false
    const requestID = draft?.request_id?.trim() ?? ''
    if (!requestID) {
      setCapabilityChannels([])
      return () => { cancelled = true }
    }
    void adminApi.channelCapabilities(requestID).then((rows) => {
      if (!cancelled) setCapabilityChannels(rows)
    }).catch(() => {
      if (!cancelled) setCapabilityChannels([])
    })
    return () => { cancelled = true }
  }, [draft?.request_id])

  function patch(p: Partial<Draft>) {
    // A request_id identifies the upstream model. Existing channel bindings
    // are only valid for the previous identifier, so discard them as soon as
    // the identifier changes and require an explicit re-selection from the
    // capability registry. This prevents a later binding save from failing
    // after the model fields were already patched.
    if (Object.prototype.hasOwnProperty.call(p, 'request_id') && draft && p.request_id !== draft.request_id) {
      setBindings({ regular: [], fallback: [] })
      setCapabilityChannels([])
    }
    setDraft((d) => (d ? { ...d, ...p } : d))
  }

  function addChannelBinding() {
    const selectedChannel = channelOptions()[0]
    if (!selectedChannel) return
    setBindings((current) => ({
      ...current,
      regular: [...current.regular, { id: `new-${Date.now()}`, model_id: id, channel_id: selectedChannel.id, role: 'regular', priority: current.regular.length ? Math.max(...current.regular.map((binding) => binding.priority)) + 1 : 1, weight: 100, channel_enabled: selectedChannel.enabled, channel_auto_disabled_until: selectedChannel.auto_disabled_until, disabled_until: 0, consecutive_errors: 0, consecutive_timeouts: 0, updated_at: 0 }],
    }))
  }

  function updateChannelBinding(index: number, patchValue: Partial<ApiModelChannelBinding>) {
    const selectedChannel = channels.find((candidate) => candidate.id === patchValue.channel_id)
    setBindings((current) => ({
      ...current,
      regular: current.regular.map((binding, itemIndex) => itemIndex === index ? {
        ...binding, ...patchValue,
        ...(selectedChannel ? {
          channel_name: selectedChannel.name, channel_type: selectedChannel.type,
          channel_enabled: selectedChannel.enabled, channel_auto_disabled_until: selectedChannel.auto_disabled_until,
          disabled_until: 0, consecutive_errors: 0, consecutive_timeouts: 0,
        } : {}),
      } : binding),
    }))
  }

  function removeChannelBinding(index: number) {
    setBindings((current) => ({ ...current, regular: current.regular.filter((_, itemIndex) => itemIndex !== index) }))
  }

  async function recoverChannelBinding(binding: ApiModelChannelBinding) {
    const key = `${binding.role}:${binding.channel_id}`
    if (recoveringBinding) return
    setRecoveringBinding(key)
    try {
      const next = await adminApi.recoverModelChannel(id, binding.channel_id, binding.role)
      setBindings(unifyChannelBindings(next.regular ?? [], next.fallback ?? []))
      toast.success(t('admin:models.channels.recovered', { defaultValue: '模型渠道已恢复' }))
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:common.failed'))
    } finally {
      setRecoveringBinding('')
    }
  }

  function toggleTag(tagId: string) {
    setDraft((d) => {
      if (!d) return d
      const cur = d.tags ?? []
      return { ...d, tags: cur.includes(tagId) ? cur.filter((x) => x !== tagId) : [...cur, tagId] }
    })
  }

  function toggleSkill(skillId: string) {
    setDraft((d) => {
      if (!d) return d
      const cur = d.skills ?? []
      return { ...d, skills: cur.includes(skillId) ? cur.filter((x) => x !== skillId) : [...cur, skillId] }
    })
  }

  function toggleBuiltinTool(name: string) {
    const registeredNames = builtinTools.map((tool) => tool.name)
    setDraft((current) =>
      current
        ? {
            ...current,
            builtin_tools: toggleBuiltinToolName(current.builtin_tools, registeredNames, name),
          }
        : current,
    )
  }

  async function retryBuiltinTools() {
    if (builtinToolsLoading) return
    setBuiltinToolsLoading(true)
    try {
      const tools = await adminApi.builtinTools()
      setBuiltinTools(tools)
      setBuiltinToolsError(false)
    } catch (e) {
      setBuiltinToolsError(true)
      toast.error(e instanceof ApiError ? e.message : t('admin:models.fields.builtinToolsLoadFailed'))
    } finally {
      setBuiltinToolsLoading(false)
    }
  }

  async function retryMCPServers() {
    if (mcpServersLoading) return
    setMCPServersLoading(true)
    try {
      const servers = await adminApi.mcpServers()
      setMCPServers(servers)
      setMCPServersError(false)
    } catch (e) {
      setMCPServersError(true)
      toast.error(e instanceof ApiError ? e.message : t('admin:models.fields.mcpToolsLoadFailed'))
    } finally {
      setMCPServersLoading(false)
    }
  }

  const extraParamsValidation = draft?.kind === 'chat' ? parseExtraParams(draft.extra_params_text) : null
  const extraParamsError =
    extraParamsValidation && !extraParamsValidation.valid
      ? t(
          extraParamsValidation.error === 'invalidJSON'
            ? 'admin:models.errors.invalidExtraParamsJSON'
            : 'admin:models.errors.extraParamsMustBeObject',
        )
      : undefined

  function channelOptions(index?: number) {
    const otherBindings = bindings.regular.filter((_, itemIndex) => itemIndex !== index)
    const used = new Set(otherBindings.map((binding) => binding.channel_id))
    const options = capabilityChannels.filter((candidate) =>
      !used.has(candidate.id),
    )
    const selectedChannel = channels.find((candidate) => candidate.id === bindings.regular[index ?? -1]?.channel_id)
    // Keep a saved selection readable while capability discovery is pending
    // or an older model has not yet been registered in the channel's list.
    if (selectedChannel && !options.some((candidate) => candidate.id === selectedChannel.id)) {
      options.unshift(selectedChannel)
    }
    return options
  }
  const availableBuiltinTools = builtinTools.filter((tool) => tool.globally_enabled !== false)
  const registeredBuiltinToolNames = builtinTools.map((tool) => tool.name)
  const availableBuiltinToolNames = availableBuiltinTools.map((tool) => tool.name)
  const selectedBuiltinToolNames = resolveBuiltinToolNames(draft?.builtin_tools, availableBuiltinToolNames)
  const selectedBuiltinToolSet = new Set(selectedBuiltinToolNames)
  const builtinToolsUseDefault = draft?.builtin_tools == null
  const availableMCPServers = mcpServers.filter(isSelectableMCPServer)
  const availableMCPServerIDs = availableMCPServers.map((server) => server.id)
  const registeredMCPServerIDs = new Set(mcpServers.map((server) => server.id))
  const selectedMCPServerIDs = resolveModelMCPServerIDs(draft?.mcp_server_ids, availableMCPServerIDs)
  const selectedMCPServerSet = new Set(selectedMCPServerIDs)
  const selectedAvailableMCPCount = availableMCPServerIDs.filter((serverID) => selectedMCPServerSet.has(serverID)).length
  const missingMCPServerIDs = selectedMCPServerIDs.filter((serverID) => !registeredMCPServerIDs.has(serverID))
  const displayedMCPServers: Array<ApiMCPServer & { missing?: boolean }> = [
    ...mcpServers,
    ...missingMCPServerIDs.map((serverID) => ({
      id: serverID,
      name: t('admin:models.fields.mcpToolsMissingName', {
        id: serverID,
        defaultValue: `Unavailable MCP service (${serverID})`,
      }),
      icon: 'Blocks',
      description: t('admin:models.fields.mcpToolsMissingDescription', {
        defaultValue: 'This saved service no longer exists. Remove it from the model defaults or restore the service.',
      }),
      url: '',
      headers: {},
      enabled: false,
      discovered_tools: [],
      missing: true,
    })),
  ]
  const mcpToolsUseDefaultOff = draft?.mcp_server_ids == null

  function replaceVisibleBuiltinTools(selectedNames: string[]) {
    setDraft((current) =>
      current
        ? {
            ...current,
            builtin_tools: replaceVisibleBuiltinToolNames(
              current.builtin_tools,
              registeredBuiltinToolNames,
              availableBuiltinToolNames,
              selectedNames,
            ),
          }
        : current,
    )
  }

  function toggleMCPServer(serverID: string) {
    setDraft((current) =>
      current
        ? {
            ...current,
            mcp_server_ids: toggleModelMCPServerID(current.mcp_server_ids, availableMCPServerIDs, serverID),
          }
        : current,
    )
  }

  function replaceAvailableMCPServers(selectedIDs: string[]) {
    setDraft((current) =>
      current
        ? {
            ...current,
            mcp_server_ids: replaceAvailableModelMCPServerIDs(
              current.mcp_server_ids,
              availableMCPServerIDs,
              selectedIDs,
            ),
          }
        : current,
    )
  }

  async function save() {
    if (!draft) return
    if (bindingsLoadError || bindingsRetrying) {
      toast.error(t('admin:models.channels.loadFailed'))
      return
    }
    if (!draft.label?.trim() || !draft.request_id?.trim()) {
      toast.error(t('admin:models.errors.missingFields'))
      return
    }
    if (bindings.regular.length === 0) {
      toast.error(t('admin:models.channels.regularRequired'))
      return
    }
    let parsedPC: unknown = []
    try {
      parsedPC = JSON.parse(draft.param_controls_text || '[]')
    } catch {
      revealAdvancedTab('generation')
      toast.error(t('admin:models.errors.invalidJSON'))
      return
    }
    const parsedExtraParams = draft.kind === 'chat' ? parseExtraParams(draft.extra_params_text) : null
    if (parsedExtraParams && !parsedExtraParams.valid) {
      revealAdvancedTab('generation')
      toast.error(
        t(
          parsedExtraParams.error === 'invalidJSON'
            ? 'admin:models.errors.invalidExtraParamsJSON'
            : 'admin:models.errors.extraParamsMustBeObject',
        ),
      )
      return
    }
    const officialTools: ApiOfficialToolDefinition[] = []
    const seenOfficialToolNames = new Set<string>()
    for (const tool of draft.official_tools_draft) {
      const name = tool.name.trim()
      if (!name) {
        revealAdvancedTab('tools')
        toast.error(t('admin:models.errors.officialToolNameRequired', { defaultValue: 'Every provider tool needs a name.' }))
        return
      }
      if (seenOfficialToolNames.has(name)) {
        revealAdvancedTab('tools')
        toast.error(t('admin:models.errors.officialToolNameDuplicate', { defaultValue: 'Provider tool names must be unique.' }))
        return
      }
      const parsed = parseExtraParams(tool.request_text)
      if (!parsed.valid) {
        revealAdvancedTab('tools')
        toast.error(t('admin:models.errors.officialToolJSONInvalid', { name, defaultValue: `Invalid request JSON for ${name}.` }))
        return
      }
      seenOfficialToolNames.add(name)
      officialTools.push({ name, icon: tool.icon.trim(), request: parsed.value })
    }
    setSaving(true)
    try {
      // skills bind through their own endpoint (model_skills, §4.17), so keep
      // them out of the model PATCH payload.
      const {
        param_controls_text: _omit,
        extra_params_text: _omitExtraParams,
        extra_params: _omitExtraParamsValue,
        official_tools_draft: _omitOfficialToolDraft,
        official_tools_dirty: officialToolsDirty,
        official_tools: _omitOfficialTools,
        fallback_ttft_sec: _omitLegacyTTFT,
        auto_disable_timeouts: autoDisableTimeouts,
        builtin_tools: builtinToolsConfig,
        mcp_server_ids: mcpServerIDsConfig,
        channel_bindings: _omitChannelBindings,
        skills: skillIds,
        ...rest
      } = draft
      void _omit
      void _omitExtraParams
      void _omitExtraParamsValue
      void _omitOfficialToolDraft
      void _omitOfficialTools
      void _omitLegacyTTFT
      void _omitChannelBindings
      const payload: Partial<ApiModel> = {
        ...rest,
        param_controls: parsedPC,
        // PATCH merges into the existing model. Non-chat kinds must explicitly
        // clear an earlier chat-model value instead of merely omitting the key.
        extra_params: parsedExtraParams?.valid ? parsedExtraParams.value : {},
      }
      if (globalTTFTSeconds > 0) payload.auto_disable_timeouts = autoDisableTimeouts ?? 0
      payload.channel_id = bindings.regular[0].channel_id
      payload.fallback_channel_id = ''
      if (draft.kind === 'chat') {
        payload.builtin_tools = builtinToolsConfig ?? null
        payload.mcp_server_ids = mcpServerIDsConfig ?? null
      }
      if (officialToolsDirty) payload.official_tools = officialTools
      const updated = await adminApi.updateModel(id, payload)
      const savedBindings = await adminApi.replaceModelChannels(id, {
        regular: bindings.regular.map(({ channel_id, priority, weight }) => ({ channel_id, priority, weight })),
        fallback: [],
      })
      if (draft.kind === 'chat') {
        await adminApi.setModelSkills(id, skillIds ?? [])
      }
      // PATCH may not echo back skills — preserve the just-saved selection so the
      // chips don't flicker empty after save.
      setBindings(unifyChannelBindings(savedBindings.regular ?? [], savedBindings.fallback ?? []))
      setDraft({ ...modelToDraft(updated), channel_id: bindings.regular[0]?.channel_id ?? updated.channel_id, skills: skillIds ?? [] })
      toast.success(t('admin:models.updated'))
    } catch (e) {
      // Embedding-guard 409s share the status with name_exists but a totally
      // different story — map them before the generic conflict branch.
      const guardText = embeddingGuardErrorText(t, e)
      if (guardText) {
        toast.error(guardText)
      } else if (e instanceof ApiError && e.status === 409) {
        toast.error(t('admin:common.nameExists', { defaultValue: 'A record with this name already exists.' }))
      } else if (e instanceof ApiError && e.message.includes('channel does not advertise')) {
        toast.error(t('admin:models.errors.unsupportedChannel'))
      } else {
        toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
      }
    } finally {
      setSaving(false)
    }
  }

  async function retryChannelBindings() {
    if (!draft || bindingsRetrying) return
    setBindingsRetrying(true)
    try {
      const loadedBindings = await adminApi.modelChannels(id)
      const hasBindings = (loadedBindings.regular?.length ?? 0) + (loadedBindings.fallback?.length ?? 0) > 0
      setBindings(hasBindings
        ? unifyChannelBindings(loadedBindings.regular ?? [], loadedBindings.fallback ?? [])
        : unifyChannelBindings(
            legacyChannelBinding({
              id,
              channel_id: draft.channel_id,
              fallback_channel_id: draft.fallback_channel_id,
            }, channels, 'regular'),
            legacyChannelBinding({
              id,
              channel_id: draft.channel_id,
              fallback_channel_id: draft.fallback_channel_id,
            }, channels, 'fallback'),
          ))
      setBindingsLoadError(false)
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : t('admin:models.channels.loadFailed'))
    } finally {
      setBindingsRetrying(false)
    }
  }

  // §fast-mode: mark/clear THE fast model. A dedicated endpoint (not the generic
  // save) because it clears the flag on all other models in one transaction,
  // forces Deep Research off, and refuses to leave the advanced picker empty —
  // the backend's validation error surfaces via the toast.
  async function handleFastToggle(v: boolean) {
    if (fastTogglingRef.current || saving) return
    fastTogglingRef.current = true
    setFastToggling(true)
    try {
      await adminApi.setFastModel(id, v)
      patch(v ? { fast: true, research_enabled: false } : { fast: false })
      toast.success(
        v
          ? t('admin:models.fastMarked', { defaultValue: 'Now the fast model' })
          : t('admin:models.fastCleared', { defaultValue: 'No longer the fast model' }),
      )
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
    } finally {
      fastTogglingRef.current = false
      setFastToggling(false)
    }
  }

  const hasOfficialImageGeneration =
    draft?.official_tools_draft.some((tool) => {
      const parsed = parseExtraParams(tool.request_text)
      if (!parsed.valid) return false
      const tools = parsed.value.tools
      return (
        Array.isArray(tools) &&
        tools.some(
          (item) =>
            item !== null &&
            typeof item === 'object' &&
            !Array.isArray(item) &&
            (item as Record<string, unknown>).type === 'image_generation',
        )
      )
    }) ?? false

  const advancedTabs = [
    'policy',
    ...(draft?.kind === 'chat' ? ['tools'] : []),
    ...(draft?.kind === 'chat' || draft?.kind === 'image' || draft?.kind === 'embedding' ? ['generation'] : []),
    'tags',
    ...(draft?.kind === 'chat' || draft?.kind === 'image' ? ['permissions'] : []),
    'pricing',
  ]
  const activeAdvancedTab = advancedTabs.includes(advancedTab) ? advancedTab : 'policy'

  function revealAdvancedTab(tab: string) {
    setAdvancedTab(tab)
    setAdvancedOpen(true)
  }

  return (
    <div>
      <AdminDetailHeader backTo="/admin/models" backLabel={t('admin:models.backToList')} />

      {loading ? (
        <PanelFallback />
      ) : notFound || !draft ? (
        <div className="rounded-[12px] bg-[var(--color-surface)] px-6 py-10 text-center text-sm text-[var(--color-fg-muted)]">
          {t('admin:models.notFound')}
        </div>
      ) : (
        <>
          <AdminPageHeader
            title={draft.label || t('admin:models.editorTitle')}
            description={draft.request_id}
            showDescription
          />

          {/* Section: Basic --------------------------------------------------- */}
          <SettingsSection
            title={t('admin:models.sections.basic')}
            className="mb-0 mt-6"
            bodyClassName="divide-y-0"
          >
            <SettingsBlock>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field
                  label={t('admin:models.fields.requestId')}
                  htmlFor="m-req"
                  hint={t('admin:models.channels.requestIdHint')}
                >
                  <Input
                    id="m-req"
                    value={draft.request_id ?? ''}
                    onChange={(e) => patch({ request_id: e.target.value })}
                    placeholder="gpt-4o"
                  />
                </Field>
                <Field label={t('admin:models.fields.kind')} htmlFor="m-kind">
                  <Select
                    value={draft.kind ?? 'chat'}
                    onValueChange={(v) => {
                      const kind = v as ApiModel['kind']
                      // extra_params are supported only for chat models. Clear a
                      // previous chat value before an image/embedding save so the
                      // backend never receives stale unsupported configuration.
                      patch({ kind, protocol: protocolForKind(kind, draft.protocol), ...(kind !== 'chat' ? { extra_params_text: '{}' } : {}) })
                    }}
                  >
                    <SelectTrigger id="m-kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {t(`admin:models.kinds.${k}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <ModelProtocolSelect id="m-protocol" kind={draft.kind} value={draft.protocol} onChange={(protocol) => patch({ protocol })} />
                <Field label={t('admin:models.fields.label')} htmlFor="m-label">
                  <Input
                    id="m-label"
                    value={draft.label ?? ''}
                    onChange={(e) => patch({ label: e.target.value })}
                    placeholder="Claude Opus 4.8"
                  />
                </Field>
                <Field label={t('admin:models.fields.icon')} htmlFor="m-icon">
                  <IconUploader
                    id="m-icon"
                    value={draft.icon ?? ''}
                    onChange={(value) => patch({ icon: value })}
                  />
                </Field>
                <Field label={t('admin:models.fields.description')} htmlFor="m-desc" className="sm:col-span-2">
                  <Input
                    id="m-desc"
                    value={draft.description ?? ''}
                    onChange={(event) => patch({ description: event.target.value })}
                  />
                </Field>
                <label className="flex items-center justify-between rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5 sm:col-span-2">
                  <span className="text-sm">{t('admin:models.fields.enabled')}</span>
                  <Switch
                    checked={draft.enabled ?? true}
                    onCheckedChange={(v) => patch({ enabled: v })}
                  />
                </label>
              </div>
            </SettingsBlock>
          </SettingsSection>

          <SettingsSection
            title={t('admin:models.channels.title')}
            description={t('admin:models.channels.description')}
            className="mb-0 mt-6"
            bodyClassName="divide-y-0"
          >
            <SettingsBlock>
              {bindingsLoadError ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] bg-[var(--color-bg-muted)] p-3">
                  <p className="text-sm text-[var(--color-fg-muted)]">{t('admin:models.channels.loadFailed')}</p>
                  <Button type="button" size="sm" variant="secondary" loading={bindingsRetrying} onClick={() => void retryChannelBindings()}>
                    <RefreshCw size={14} aria-hidden />
                    {t('admin:models.channels.retry')}
                  </Button>
                </div>
              ) : null}
              {!bindingsLoadError && (['regular'] as const).map((role) => {
                const rows = bindings[role]
                const showRouting = rows.length > 1
                return (
                  <div key={role} className="mb-5 last:mb-0">
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-1 text-sm font-medium">
                        {t('admin:models.channels.queue')}
                        {showRouting ? (
                          <ChannelRoutingHint label={t('admin:models.channels.cacheHintLabel')} text={t('admin:models.channels.cacheHint')} />
                        ) : null}
                      </div>
                      <Button type="button" variant="secondary" size="sm" onClick={addChannelBinding} disabled={channelOptions().length === 0}>
                        {t('admin:models.channels.add')}
                      </Button>
                    </div>
                    {rows.length === 0 ? (
                      <p className="rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-3 text-xs text-[var(--color-fg-muted)]">{t('admin:models.channels.empty')}</p>
                    ) : (
                      <div className="space-y-2">
                        {rows.map((binding, index) => {
                          const channelAutoDisabled = (binding.channel_auto_disabled_until ?? 0) > Math.floor(Date.now() / 1000)
                          const modelAutoDisabled = (binding.disabled_until ?? 0) > Math.floor(Date.now() / 1000)
                          return (
                          <div key={binding.id} className={cn(
                            'quiet-field-group grid items-end gap-2 rounded-[8px] bg-[var(--color-bg-muted)] p-2.5 max-sm:grid-cols-[minmax(0,1fr)_32px]',
                            showRouting
                              ? 'grid-cols-[minmax(0,1fr)_90px_90px_auto]'
                              : 'grid-cols-[minmax(0,1fr)_auto]',
                          )}>
                            <Field label={t('admin:models.channels.channel')} htmlFor={`binding-${role}-${index}`} className="min-w-0">
                              <Select value={binding.channel_id} onValueChange={(value) => updateChannelBinding(index, { channel_id: value })}>
                                <SelectTrigger id={`binding-${role}-${index}`}><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {channelOptions(index).map((candidate) => <SelectItem key={candidate.id} value={candidate.id}>{candidate.name}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            </Field>
                            {showRouting ? (
                              <Field className="col-span-2 min-w-0 sm:col-span-1">
                                <div className="flex min-h-6 items-center gap-1">
                                  <label htmlFor={`priority-${role}-${index}`} className="text-sm font-medium leading-tight">{t('admin:models.channels.priority')}</label>
                                  <ChannelRoutingHint label={t('admin:models.channels.priorityHintLabel')} text={t('admin:models.channels.priorityHint')} />
                                </div>
                                <Input id={`priority-${role}-${index}`} type="number" min="1" step="1" value={String(binding.priority)} onChange={(event) => updateChannelBinding(index, { priority: Math.max(1, Number(event.target.value) || 1) })} />
                              </Field>
                            ) : null}
                            {showRouting ? (
                              <Field label={t('admin:models.channels.weight')} htmlFor={`weight-${role}-${index}`} className="col-span-2 min-w-0 sm:col-span-1">
                                <Input id={`weight-${role}-${index}`} type="number" min="1" step="1" value={String(binding.weight)} onChange={(event) => updateChannelBinding(index, { weight: Math.max(1, Number(event.target.value) || 1) })} />
                              </Field>
                            ) : null}
                            <div className="col-start-2 row-start-1 flex h-10 items-center sm:col-start-auto sm:row-start-auto">
                              <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin:models.channels.remove')} title={t('admin:models.channels.remove')} onClick={() => removeChannelBinding(index)}><Trash2 size={14} aria-hidden /></Button>
                            </div>
                            {!binding.channel_enabled || channelAutoDisabled || modelAutoDisabled ? (
                              <div className="col-span-full flex flex-wrap items-center gap-1 text-xs text-[var(--color-fg-muted)]">
                                {!binding.channel_enabled ? <Badge size="xs" variant="neutral">{t('admin:models.channels.closed', { defaultValue: '渠道已关闭' })}</Badge> : null}
                                {channelAutoDisabled ? <Badge size="xs" variant="warning">{t('admin:models.channels.channelAutoDisabled', { defaultValue: '渠道自动禁用' })}</Badge> : null}
                                {modelAutoDisabled ? <Badge size="xs" variant="warning">{t('admin:models.channels.bindingAutoDisabled', { defaultValue: '此模型暂时禁用' })}</Badge> : null}
                                {modelAutoDisabled ? <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs" loading={recoveringBinding === `${binding.role}:${binding.channel_id}`} disabled={Boolean(recoveringBinding)} onClick={() => void recoverChannelBinding(binding)}>{t('admin:models.channels.recover', { defaultValue: '恢复' })}</Button> : null}
                              </div>
                            ) : null}
                          </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </SettingsBlock>
          </SettingsSection>

          <AdminAdvancedDisclosure
            title={t('admin:models.advanced')}
            open={advancedOpen}
            onOpenChange={setAdvancedOpen}
            className="mt-6"
          >
            <Tabs value={activeAdvancedTab} onValueChange={setAdvancedTab} className="min-w-0">
              <div className="max-w-full overflow-x-auto pb-1">
                <TabsList variant="segmented" aria-label={t('admin:models.advanced')} className="w-max max-w-none rounded-[8px]">
                  {advancedTabs.map((tab) => (
                    <TabsTrigger key={tab} value={tab} variant="segmented" className="shrink-0 whitespace-nowrap">
                      {t(`admin:models.advancedTabs.${tab}`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>

              <TabsContent value="policy" forceMount className="mt-0 min-w-0 data-[state=inactive]:hidden">
                <SettingsSection
                  title={t('admin:models.policy.title')}
                  description={t('admin:models.policy.description')}
                  className="mb-0 mt-6"
                  bodyClassName="divide-y-0"
                >
                  <SettingsBlock>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field label={t('admin:models.policy.minutes')} htmlFor="m-disable-minutes">
                        <Input id="m-disable-minutes" type="number" min="0" step="1" value={String(draft.auto_disable_minutes ?? 0)} onChange={(event) => patch({ auto_disable_minutes: Math.max(0, Number(event.target.value) || 0) })} />
                      </Field>
                      <Field label={t('admin:models.policy.errors')} htmlFor="m-disable-errors">
                        <Input id="m-disable-errors" type="number" min="0" step="1" value={String(draft.auto_disable_errors ?? 0)} onChange={(event) => patch({ auto_disable_errors: Math.max(0, Number(event.target.value) || 0) })} />
                      </Field>
                      <Field label={t('admin:models.policy.timeouts')} htmlFor="m-disable-timeouts" hint={globalTTFTSeconds > 0 ? undefined : t('admin:models.policy.ttftRequired')}>
                        <Input id="m-disable-timeouts" type="number" min="0" step="1" disabled={globalTTFTSeconds <= 0} value={String(draft.auto_disable_timeouts ?? 0)} onChange={(event) => patch({ auto_disable_timeouts: Math.max(0, Number(event.target.value) || 0) })} />
                      </Field>
                      {draft.kind === 'image' && (
                        <Field
                          label={t('admin:models.fields.imageTimeout', { defaultValue: 'Generation timeout (seconds)' })}
                          htmlFor="m-imgto"
                          hint={t('admin:models.fields.imageTimeoutHint', {
                            defaultValue: 'Cut a single image request after this many seconds. 0 = no per-model cap.',
                          })}
                          className="sm:col-span-2"
                        >
                          <Input
                            id="m-imgto"
                            type="number"
                            min="0"
                            value={String(draft.image_timeout_sec ?? 0)}
                            onChange={(e) => {
                              // Blank -> NaN -> 0 (no cap); never send a negative.
                              const n = Number(e.target.value)
                              patch({ image_timeout_sec: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0 })
                            }}
                          />
                        </Field>
                      )}
                    </div>
                  </SettingsBlock>
                </SettingsSection>
              </TabsContent>

              <TabsContent value="tools" forceMount className="mt-0 min-w-0 data-[state=inactive]:hidden">
                {draft.kind === 'chat' && (
                  <>
                    <SettingsSection
                      title={t('admin:models.sections.skills', { defaultValue: 'Skills' })}
                      description={t('admin:models.skillsHint', {
                        defaultValue:
                          'Checked skills are listed in this model’s system prompt; the model loads each one’s full instructions on demand via use_skill.',
                      })}
                      className="mb-0 mt-6"
                      bodyClassName="divide-y-0"
                      actions={(
                        <Button size="sm" variant="ghost" onClick={() => navigate('/admin/skills')}>
                          {t('admin:skills.manage', { defaultValue: 'Manage skills' })}
                        </Button>
                      )}
                    >
                      <SettingsBlock>
                        {allSkills.length === 0 ? (
                          <p className="text-sm text-[var(--color-fg-muted)]">{t('admin:skills.empty')}</p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {allSkills.map((sk) => {
                              const on = (draft.skills ?? []).includes(sk.id)
                              return (
                                <button
                                  key={sk.id}
                                  type="button"
                                  onClick={() => toggleSkill(sk.id)}
                                  aria-pressed={on}
                                  title={sk.description}
                                  className={cn(
                                    'rounded-full px-3 py-1 text-sm interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                    on
                                      ? 'bg-[var(--color-accent)] text-[var(--color-accent-fg)]'
                                      : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                                    !sk.enabled && 'opacity-60',
                                  )}
                                >
                                  {sk.name}
                                  {!sk.enabled ? ` · ${t('admin:skills.disabledTag', { defaultValue: 'disabled' })}` : ''}
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </SettingsBlock>
                    </SettingsSection>
                    <SettingsSection
                      title={t('admin:models.advancedTabs.tools')}
                      className="mb-0 mt-6"
                      bodyClassName="divide-y-0"
                    >
                      <SettingsBlock>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <Field label={t('admin:models.fields.toolMode')} htmlFor="m-tool">
                            <Select
                              value={draft.tool_mode ?? 'native'}
                              onValueChange={(v) => patch({ tool_mode: v as ApiModel['tool_mode'] })}
                            >
                              <SelectTrigger id="m-tool">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {TOOL_MODES.map((tm) => (
                                  <SelectItem key={tm} value={tm}>
                                    {t(`admin:models.toolModes.${tm}`, { defaultValue: tm })}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                          <Field
                            label={t('admin:models.fields.builtinToolsLabel', { defaultValue: 'Built-in tools' })}
                            hint={t('admin:models.fields.builtinToolsHint', {
                              defaultValue:
                                'Choose the tools selected by default for this model. Users may adjust them; globally disabled tools remain unavailable.',
                            })}
                            className="min-w-0 sm:col-span-2"
                          >
                            <div className="overflow-hidden rounded-[8px] bg-[var(--color-bg-muted)]">
                              <div className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                                <div className="inline-flex w-fit items-center gap-1 rounded-[8px] bg-[var(--color-surface)] p-0.5">
                                  <button
                                    type="button"
                                    aria-pressed={builtinToolsUseDefault}
                                    onClick={() => patch({ builtin_tools: null })}
                                    className={cn(
                                      'h-7 rounded-[6px] px-2.5 text-[12px] font-medium interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                      builtinToolsUseDefault
                                        ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]'
                                        : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                                    )}
                                  >
                                    {t('admin:models.fields.builtinToolsDefaultAll', { defaultValue: 'Default all' })}
                                  </button>
                                  <button
                                    type="button"
                                    aria-pressed={!builtinToolsUseDefault}
                                    disabled={builtinToolsLoading || builtinToolsError}
                                    onClick={() => patch({ builtin_tools: [...registeredBuiltinToolNames] })}
                                    className={cn(
                                      'h-7 rounded-[6px] px-2.5 text-[12px] font-medium interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                      builtinToolsLoading || builtinToolsError
                                        ? 'cursor-not-allowed opacity-40'
                                        : !builtinToolsUseDefault
                                          ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]'
                                          : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                                    )}
                                  >
                                    {t('admin:models.fields.builtinToolsCustom', { defaultValue: 'Custom' })}
                                  </button>
                                </div>
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="mr-auto truncate text-[12px] tabular-nums text-[var(--color-fg-subtle)] sm:mr-1">
                                    {t('admin:models.fields.builtinToolsSelected', {
                                      selected: selectedBuiltinToolNames.length,
                                      total: availableBuiltinTools.length,
                                      defaultValue: '{{selected}}/{{total}} enabled',
                                    })}
                                  </span>
                                  {!builtinToolsUseDefault ? (
                                    <>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={builtinToolsLoading || builtinToolsError}
                                        onClick={() => replaceVisibleBuiltinTools(availableBuiltinToolNames)}
                                      >
                                        {t('admin:models.fields.builtinToolsSelectAll', { defaultValue: 'Select all' })}
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={builtinToolsLoading || builtinToolsError}
                                        onClick={() => replaceVisibleBuiltinTools([])}
                                      >
                                        {t('admin:models.fields.builtinToolsClear', { defaultValue: 'Clear' })}
                                      </Button>
                                    </>
                                  ) : null}
                                </div>
                              </div>
                              {builtinToolsError ? (
                                <div
                                  className="flex flex-col items-start gap-2 px-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                                  role="alert"
                                >
                                  <p className="text-sm text-[var(--color-danger)]">
                                    {t('admin:models.fields.builtinToolsLoadFailed', {
                                      defaultValue: 'Could not load the built-in tool registry. The saved policy has not been changed.',
                                    })}
                                  </p>
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    disabled={builtinToolsLoading}
                                    onClick={() => void retryBuiltinTools()}
                                  >
                                    <RefreshCw size={14} className={builtinToolsLoading ? 'animate-spin' : undefined} aria-hidden />
                                    {t('common:actions.tryAgain', { defaultValue: 'Try again' })}
                                  </Button>
                                </div>
                              ) : builtinToolsLoading ? (
                                <p className="px-3 py-4 text-sm text-[var(--color-fg-muted)]" role="status">
                                  {t('common:common.loading', { defaultValue: 'Loading...' })}
                                </p>
                              ) : availableBuiltinTools.length === 0 ? (
                                <p className="px-3 py-4 text-sm text-[var(--color-fg-muted)]">
                                  {t('admin:models.fields.builtinToolsEmpty', { defaultValue: 'No built-in tools are registered.' })}
                                </p>
                              ) : (
                                <div className="grid grid-cols-1 gap-0.5 p-1 md:grid-cols-2">
                                  {availableBuiltinTools.map((tool) => {
                                    const checked = selectedBuiltinToolSet.has(tool.name)
                                    const Icon = BUILTIN_TOOL_ICONS[tool.name] ?? Wrench
                                    return (
                                      <button
                                        key={tool.name}
                                        type="button"
                                        role="checkbox"
                                        aria-checked={checked}
                                        disabled={builtinToolsUseDefault || builtinToolsLoading || builtinToolsError}
                                        onClick={() => toggleBuiltinTool(tool.name)}
                                        className={cn(
                                          'flex min-w-0 items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-left',
                                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                          builtinToolsUseDefault || builtinToolsLoading || builtinToolsError
                                            ? 'cursor-default'
                                            : 'interactive',
                                          checked
                                            ? builtinToolsUseDefault
                                              ? 'bg-[var(--color-surface)]/70'
                                              : 'bg-[var(--color-secondary-soft)]'
                                            : 'hover:bg-[var(--color-surface)]',
                                        )}
                                      >
                                        <Icon
                                          size={15}
                                          aria-hidden
                                          className={cn(
                                            'mt-0.5 shrink-0',
                                            checked && !builtinToolsUseDefault
                                              ? 'text-[var(--color-secondary)]'
                                              : 'text-[var(--color-fg-muted)]',
                                          )}
                                        />
                                        <span className="min-w-0 flex-1">
                                          <span
                                            className={cn(
                                              'block truncate text-[12.5px] font-medium',
                                              checked ? 'text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)]',
                                            )}
                                          >
                                            {t(`admin:models.builtinTools.names.${tool.name}`, {
                                              defaultValue: humanizeToolName(tool.name),
                                            })}
                                          </span>
                                          <span className="mt-0.5 block line-clamp-2 text-[12px] leading-snug text-[var(--color-fg-subtle)]">
                                            {t(`admin:models.builtinTools.descriptions.${tool.name}`, {
                                              defaultValue: tool.description,
                                            })}
                                          </span>
                                        </span>
                                        {checked ? (
                                          <Check
                                            size={14}
                                            aria-hidden
                                            className={cn(
                                              'mt-0.5 shrink-0',
                                              builtinToolsUseDefault
                                                ? 'text-[var(--color-fg-subtle)]'
                                                : 'text-[var(--color-secondary)]',
                                            )}
                                          />
                                        ) : null}
                                      </button>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          </Field>
                          <Field
                            label={t('admin:models.fields.mcpToolsLabel', { defaultValue: 'MCP tools' })}
                            hint={t('admin:models.fields.mcpToolsHint', {
                              defaultValue:
                                'Choose the MCP services selected by default for this model. Users may adjust them in chat; only enabled services with synchronized tools can run.',
                            })}
                            className="min-w-0 sm:col-span-2"
                          >
                            <div className="overflow-hidden rounded-[8px] bg-[var(--color-bg-muted)]">
                              <div className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                                <div className="inline-flex w-fit items-center gap-1 rounded-[8px] bg-[var(--color-surface)] p-0.5">
                                  <button
                                    type="button"
                                    aria-pressed={mcpToolsUseDefaultOff}
                                    onClick={() => patch({ mcp_server_ids: null })}
                                    className={cn(
                                      'h-7 rounded-[6px] px-2.5 text-[12px] font-medium interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                      mcpToolsUseDefaultOff
                                        ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]'
                                        : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                                    )}
                                  >
                                    {t('admin:models.fields.mcpToolsDefaultOff', { defaultValue: 'Off by default' })}
                                  </button>
                                  <button
                                    type="button"
                                    aria-pressed={!mcpToolsUseDefaultOff}
                                    disabled={mcpServersLoading || mcpServersError}
                                    onClick={() => patch({
                                      mcp_server_ids: materializeModelMCPServerIDs(
                                        draft.mcp_server_ids,
                                        availableMCPServerIDs,
                                      ),
                                    })}
                                    className={cn(
                                      'h-7 rounded-[6px] px-2.5 text-[12px] font-medium interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                      mcpServersLoading || mcpServersError
                                        ? 'cursor-not-allowed opacity-40'
                                        : !mcpToolsUseDefaultOff
                                          ? 'bg-[var(--color-fg)] text-[var(--color-fg-inverted)]'
                                          : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                                    )}
                                  >
                                    {t('admin:models.fields.mcpToolsCustom', { defaultValue: 'Custom' })}
                                  </button>
                                </div>
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="mr-auto truncate text-[12px] tabular-nums text-[var(--color-fg-subtle)] sm:mr-1">
                                    {t('admin:models.fields.mcpToolsSelected', {
                                      selected: selectedAvailableMCPCount,
                                      total: availableMCPServers.length,
                                      defaultValue: '{{selected}}/{{total}} available selected',
                                    })}
                                  </span>
                                  {!mcpToolsUseDefaultOff ? (
                                    <>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={mcpServersLoading || mcpServersError}
                                        onClick={() => replaceAvailableMCPServers(availableMCPServerIDs)}
                                      >
                                        {t('admin:models.fields.mcpToolsSelectAll', { defaultValue: 'Select all' })}
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={mcpServersLoading || mcpServersError}
                                        onClick={() => patch({ mcp_server_ids: [] })}
                                      >
                                        {t('admin:models.fields.mcpToolsClear', { defaultValue: 'Clear' })}
                                      </Button>
                                    </>
                                  ) : null}
                                </div>
                              </div>
                              {mcpServersError ? (
                                <div
                                  className="flex flex-col items-start gap-2 px-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                                  role="alert"
                                >
                                  <p className="text-sm text-[var(--color-danger)]">
                                    {t('admin:models.fields.mcpToolsLoadFailed', {
                                      defaultValue: 'Could not load MCP services. The saved policy has not been changed.',
                                    })}
                                  </p>
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    loading={mcpServersLoading}
                                    onClick={() => void retryMCPServers()}
                                  >
                                    {t('common:actions.tryAgain', { defaultValue: 'Try again' })}
                                  </Button>
                                </div>
                              ) : mcpServersLoading ? (
                                <div className="grid grid-cols-1 gap-1 p-1 md:grid-cols-2" role="status" aria-label={t('common:common.loading')}>
                                  {[0, 1].map((item) => (
                                    <div key={item} className="flex items-center gap-2.5 rounded-[8px] px-2.5 py-2">
                                      <span className="size-8 shrink-0 animate-pulse rounded-[8px] bg-[var(--color-surface)]" />
                                      <span className="min-w-0 flex-1">
                                        <span className="block h-3 w-2/5 animate-pulse rounded bg-[var(--color-surface)]" />
                                        <span className="mt-1.5 block h-2.5 w-4/5 animate-pulse rounded bg-[var(--color-surface)]" />
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : displayedMCPServers.length === 0 ? (
                                <div className="flex flex-col items-start gap-2 px-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                                  <p className="text-sm text-[var(--color-fg-muted)]">
                                    {t('admin:models.fields.mcpToolsEmpty', {
                                      defaultValue: 'No MCP services are configured. Add and synchronize one before selecting it here.',
                                    })}
                                  </p>
                                  <Button type="button" variant="secondary" size="sm" onClick={() => navigate('/admin/mcp')}>
                                    {t('admin:models.fields.mcpToolsManage', { defaultValue: 'Manage MCP' })}
                                  </Button>
                                </div>
                              ) : (
                                <div className="grid grid-cols-1 gap-0.5 p-1 md:grid-cols-2">
                                  {displayedMCPServers.map((server) => {
                                    const checked = selectedMCPServerSet.has(server.id)
                                    const selectable = isSelectableMCPServer(server)
                                    const canToggle = !mcpToolsUseDefaultOff && (selectable || checked)
                                    const hasSnapshot = (server.discovered_tools?.length ?? 0) > 0
                                    return (
                                      <button
                                        key={server.id}
                                        type="button"
                                        role="checkbox"
                                        aria-checked={checked}
                                        aria-disabled={!canToggle}
                                        disabled={!canToggle}
                                        onClick={() => toggleMCPServer(server.id)}
                                        className={cn(
                                          'flex min-w-0 items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-left',
                                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                          canToggle ? 'interactive' : 'cursor-default',
                                          checked
                                            ? mcpToolsUseDefaultOff
                                              ? 'bg-[var(--color-surface)]/70'
                                              : 'bg-[var(--color-secondary-soft)]'
                                            : canToggle
                                              ? 'hover:bg-[var(--color-surface)]'
                                              : 'opacity-65',
                                        )}
                                      >
                                        <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--color-surface)] text-[var(--color-fg-muted)]">
                                          <LucideGlyph name={server.icon || 'Blocks'} size={15} aria-hidden />
                                        </span>
                                        <span className="min-w-0 flex-1">
                                          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                            <span
                                              className={cn(
                                                'min-w-0 truncate text-[12.5px] font-medium',
                                                checked ? 'text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)]',
                                              )}
                                              title={server.name}
                                            >
                                              {server.name}
                                            </span>
                                            {server.missing ? (
                                              <Badge size="xs" variant="danger">
                                                {t('admin:models.fields.mcpToolsMissing', { defaultValue: 'Missing' })}
                                              </Badge>
                                            ) : !server.enabled ? (
                                              <Badge size="xs" variant="neutral">
                                                {t('admin:models.fields.mcpToolsDisabled', { defaultValue: 'Disabled' })}
                                              </Badge>
                                            ) : !hasSnapshot ? (
                                              <Badge size="xs" variant="warning">
                                                {t('admin:models.fields.mcpToolsNotReady', { defaultValue: 'Not synchronized' })}
                                              </Badge>
                                            ) : server.last_error ? (
                                              <Badge size="xs" variant="warning" title={server.last_error}>
                                                {t('admin:models.fields.mcpToolsSavedSnapshot', { defaultValue: 'Saved snapshot' })}
                                              </Badge>
                                            ) : null}
                                          </span>
                                          <span className="mt-0.5 block line-clamp-2 text-[12px] leading-snug text-[var(--color-fg-subtle)]">
                                            {server.description}
                                          </span>
                                        </span>
                                        {checked ? (
                                          <Check
                                            size={14}
                                            aria-hidden
                                            className={cn(
                                              'mt-0.5 shrink-0',
                                              mcpToolsUseDefaultOff
                                                ? 'text-[var(--color-fg-subtle)]'
                                                : 'text-[var(--color-secondary)]',
                                            )}
                                          />
                                        ) : null}
                                      </button>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          </Field>
                          <Field
                            label={t('admin:models.fields.officialToolsLabel')}
                            hint={t('admin:models.fields.officialToolsHint')}
                            className="min-w-0 sm:col-span-2"
                          >
                            <div className="flex min-w-0 flex-col gap-2">
                              {draft.official_tools_draft.length === 0 ? (
                                <p className="rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-4 text-sm text-[var(--color-fg-muted)]">
                                  {t('admin:models.fields.officialToolsEmpty', { defaultValue: 'No provider-native tools configured.' })}
                                </p>
                              ) : (
                                <AdminSortableList
                                  items={draft.official_tools_draft}
                                  onItemsChange={(officialTools) => patch({
                                    official_tools_draft: officialTools,
                                    official_tools_dirty: true,
                                  })}
                                  dragHandleLabel={t('admin:common.dragHandle')}
                                  moveUpLabel={t('admin:common.moveUp')}
                                  moveDownLabel={t('admin:common.moveDown')}
                                  mobileDragOnly
                                  listClassName="bg-[var(--color-bg-muted)]"
                                  rowClassName="quiet-field-group grid grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-2 p-3 md:grid-cols-[auto_auto_minmax(0,1fr)]"
                                  renderItem={(tool, index) => {
                                    const parsed = parseExtraParams(tool.request_text)
                                    const setTool = (next: Partial<OfficialToolDraft>) => {
                                      const tools = draft.official_tools_draft.map((item, itemIndex) =>
                                        itemIndex === index ? { ...item, ...next } : item,
                                      )
                                      patch({ official_tools_draft: tools, official_tools_dirty: true })
                                    }
                                    return (
                                      <div className="min-w-0">
                                        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start">
                                          <div className="min-w-0 flex-1 space-y-3">
                                            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(10rem,0.75fr)_minmax(16rem,1.25fr)]">
                                              <Field
                                                label={t('admin:models.fields.officialToolName', { defaultValue: 'Tool name' })}
                                                htmlFor={`m-official-name-${index}`}
                                                className="min-w-0"
                                              >
                                                <Input
                                                  id={`m-official-name-${index}`}
                                                  value={tool.name}
                                                  onChange={(event) => setTool({ name: event.target.value })}
                                                  placeholder="web_search"
                                                  className="min-w-0 font-mono"
                                                  wrapperClassName="min-w-0 w-full"
                                                />
                                              </Field>
                                              <Field
                                                label={t('admin:models.fields.officialToolIcon', { defaultValue: 'Icon' })}
                                                htmlFor={`m-official-icon-${index}`}
                                                className="min-w-0"
                                              >
                                                <IconPicker
                                                  id={`m-official-icon-${index}`}
                                                  value={tool.icon}
                                                  onChange={(icon) => setTool({ icon })}
                                                />
                                              </Field>
                                            </div>
                                            <Field
                                              label={t('admin:models.fields.officialToolJSON', { defaultValue: 'Request JSON' })}
                                              htmlFor={`m-official-request-${index}`}
                                              error={
                                                parsed.valid
                                                  ? undefined
                                                  : t('admin:models.errors.officialToolJSONMustBeObject', {
                                                      defaultValue: 'Enter a valid JSON object.',
                                                    })
                                              }
                                            >
                                              <Textarea
                                                id={`m-official-request-${index}`}
                                                rows={6}
                                                value={tool.request_text}
                                                onChange={(event) => setTool({ request_text: event.target.value })}
                                                invalid={!parsed.valid}
                                                spellCheck={false}
                                                className="min-h-[8.5rem] font-mono text-[12px] leading-relaxed"
                                                placeholder={'{\n  "tools": [\n    { "type": "web_search" }\n  ]\n}'}
                                              />
                                            </Field>
                                          </div>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            className="self-end sm:self-auto"
                                            aria-label={t('admin:models.fields.removeOfficialTool', { defaultValue: 'Remove tool' })}
                                            onClick={() =>
                                              patch({
                                                official_tools_draft: draft.official_tools_draft.filter((_, itemIndex) => itemIndex !== index),
                                                official_tools_dirty: true,
                                              })
                                            }
                                          >
                                            <Trash2 size={14} aria-hidden />
                                          </Button>
                                        </div>
                                      </div>
                                    )
                                  }}
                                />
                              )}
                              <div className="pt-0.5">
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  leadingIcon={<Plus size={14} aria-hidden />}
                                  onClick={() =>
                                    patch({
                                      official_tools_draft: [
                                        ...draft.official_tools_draft,
                                        { id: officialToolDraftId(), name: '', icon: '', request_text: '{\n  "tools": []\n}' },
                                      ],
                                      official_tools_dirty: true,
                                    })
                                  }
                                >
                                  {t('admin:models.fields.addOfficialTool', { defaultValue: 'Add provider tool' })}
                                </Button>
                              </div>
                            </div>
                          </Field>
                        </div>
                      </SettingsBlock>
                    </SettingsSection>
                  </>
                )}
              </TabsContent>

              <TabsContent value="generation" forceMount className="mt-0 min-w-0 data-[state=inactive]:hidden">
                {draft.kind === 'chat' && (
                  <SettingsSection
                    title={t('admin:models.advancedTabs.generation')}
                    className="mb-0 mt-6"
                    bodyClassName="divide-y-0"
                  >
                    <SettingsBlock>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Field
                          label={t('admin:models.fields.compactionTokenThreshold')}
                          htmlFor="m-compaction-token-threshold"
                          hint={t('admin:models.fields.compactionTokenThresholdHint')}
                        >
                          <Input
                            id="m-compaction-token-threshold"
                            type="number"
                            min="0"
                            step="1"
                            value={String(draft.compaction_token_threshold ?? 0)}
                            onChange={(event) => {
                              const value = Number(event.target.value)
                              patch({ compaction_token_threshold: Number.isFinite(value) && value > 0 ? Math.floor(value) : 0 })
                            }}
                          />
                        </Field>
                        <div className="grid grid-cols-1 items-end gap-3 sm:col-span-2 sm:grid-cols-3">
                          <label className="flex items-center justify-between rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5">
                            <span className="text-sm">{t('admin:models.fields.vision')}</span>
                            <Switch
                              checked={draft.vision ?? true}
                              onCheckedChange={(v) => patch({ vision: v })}
                            />
                          </label>
                          <label className="flex items-center justify-between rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5">
                            <span className="text-sm">{t('admin:models.fields.stream')}</span>
                            <Switch
                              checked={draft.stream ?? true}
                              onCheckedChange={(v) => patch({ stream: v })}
                            />
                          </label>
                          <label className="flex items-center justify-between gap-3 rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5">
                            <span className="text-sm">{t('admin:models.fields.researchEnabled')}</span>
                            <Switch
                              // §fast-mode: the fast model can never run Deep Research.
                              checked={draft.fast ? false : draft.research_enabled ?? true}
                              disabled={draft.fast}
                              onCheckedChange={(v) => patch({ research_enabled: v })}
                            />
                          </label>
                          {draft.kind === 'chat' && (
                            <label className="flex items-center justify-between gap-3 rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5 sm:col-span-2">
                              <div className="min-w-0">
                                <span className="text-sm">{t('admin:models.fields.fastModel', { defaultValue: 'Fast model' })}</span>
                                <p className="mt-0.5 text-xs text-[var(--color-fg-muted)]">
                                  {t('admin:models.fields.fastModelHint', {
                                    defaultValue: 'Serve “快速” mode. Hidden from the advanced picker; its name is never shown to users; Deep Research is forced off.',
                                  })}
                                </p>
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-2">
                                {fastToggling ? (
                                  <span role="status" className="inline-flex text-[var(--color-fg-subtle)]">
                                    <LoaderCircle size={14} className="animate-spin" aria-hidden />
                                    <span className="sr-only">
                                      {t('common:common.loading', { defaultValue: 'Loading...' })}
                                    </span>
                                  </span>
                                ) : null}
                                <Switch
                                  checked={draft.fast ?? false}
                                  disabled={fastToggling || saving}
                                  aria-busy={fastToggling || undefined}
                                  onCheckedChange={(value) => void handleFastToggle(value)}
                                />
                              </span>
                            </label>
                          )}
                        </div>
                        <Field label={t('admin:models.fields.systemPrompt')} htmlFor="m-sys" className="sm:col-span-2">
                          <Textarea
                            id="m-sys"
                            rows={4}
                            value={draft.system_prompt ?? ''}
                            onChange={(e) => patch({ system_prompt: e.target.value })}
                          />
                        </Field>
                        <Field
                          label={t('admin:models.fields.paramControls')}
                          hint={t('admin:models.fields.paramControlsHint')}
                          className="sm:col-span-2"
                        >
                          <ParamControlsEditor
                            value={draft.param_controls_text}
                            onChange={(v) => patch({ param_controls_text: v })}
                          />
                        </Field>
                        <Field
                          label={t('admin:models.fields.extraParams')}
                          htmlFor="m-extra-params"
                          hint={t('admin:models.fields.extraParamsHint')}
                          error={extraParamsError}
                          className="sm:col-span-2"
                        >
                          <Textarea
                            id="m-extra-params"
                            rows={5}
                            value={draft.extra_params_text}
                            onChange={(e) => patch({ extra_params_text: e.target.value })}
                            placeholder={'{\n  "reasoning_effort": "medium"\n}'}
                            invalid={Boolean(extraParamsError)}
                            className="min-h-[7.5rem] font-mono text-[12px] leading-relaxed"
                          />
                        </Field>
                        <Field label={t('admin:models.fields.moderationLabel')} className="sm:col-span-2">
                          <div className="quiet-field-group rounded-[8px] bg-[var(--color-bg-muted)] px-3 py-2.5">
                            <label className="flex items-center justify-between">
                              <span className="text-sm">{t('admin:models.fields.moderationEnable')}</span>
                              <Switch
                                checked={draft.moderation_enabled ?? false}
                                onCheckedChange={(v) => patch({ moderation_enabled: v })}
                              />
                            </label>
                            {draft.moderation_enabled && (
                              <div className="mt-3 max-w-[16rem]">
                                <Select
                                  value={draft.moderation_mode ?? 'keyword'}
                                  onValueChange={(v) => patch({ moderation_mode: v as ApiModel['moderation_mode'] })}
                                >
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="keyword">{t('admin:models.fields.moderationModeKeyword')}</SelectItem>
                                    <SelectItem value="model" disabled={!moderationModelConfigured}>
                                      {t('admin:models.fields.moderationModeModel')}
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                            <p className="mt-2 text-[12px] text-[var(--color-fg-subtle)]">
                              {t('admin:models.fields.moderationHint')}
                            </p>
                            {!moderationModelConfigured && (
                              <p className="mt-1 text-[12px] text-[var(--color-fg-subtle)]">
                                {t('admin:models.fields.moderationModeModelUnavailable', {
                                  defaultValue: 'Configure a moderation model before selecting model review.',
                                })}
                              </p>
                            )}
                          </div>
                        </Field>
                      </div>
                    </SettingsBlock>
                  </SettingsSection>
                )}
                {showsDedicatedImageControls(draft.kind) && (
                  <SettingsSection
                    title={t('admin:models.sections.imageBehaviour', { defaultValue: 'Image generation' })}
                    className="mb-0 mt-6"
                    bodyClassName="divide-y-0"
                  >
                    <SettingsBlock>
                      <div>
                        <Field
                          label={t('admin:models.fields.paramControls')}
                          hint={t('admin:models.fields.paramControlsHint')}
                        >
                          <ParamControlsEditor
                            value={draft.param_controls_text}
                            onChange={(value) => patch({ param_controls_text: value })}
                          />
                        </Field>
                      </div>
                    </SettingsBlock>
                  </SettingsSection>
                )}
                {draft.kind === 'embedding' && (
                  <SettingsSection title={t('admin:models.advancedTabs.generation')} className="mb-0 mt-6">
                    <SettingsBlock>
                      <Field label={t('admin:models.fields.dim')} htmlFor="m-dim" className="sm:col-span-2">
                        <Input
                          id="m-dim"
                          type="number"
                          value={String(draft.dim ?? 0)}
                          onChange={(e) => patch({ dim: Number(e.target.value) })}
                        />
                      </Field>
                    </SettingsBlock>
                  </SettingsSection>
                )}
              </TabsContent>

              <TabsContent value="tags" forceMount className="mt-0 min-w-0 data-[state=inactive]:hidden">
                <SettingsSection
                  title={t('admin:models.sections.tags')}
                  description={t('admin:models.tagsHint')}
                  className="mb-0 mt-6"
                  bodyClassName="divide-y-0"
                  actions={(
                    <Button size="sm" variant="ghost" onClick={() => navigate('/admin/model-tags')}>
                      {t('admin:modelTags.manage')}
                    </Button>
                  )}
                >
                  <SettingsBlock>
                    {allTags.length === 0 ? (
                      <p className="text-sm text-[var(--color-fg-muted)]">{t('admin:modelTags.emptyHint')}</p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {allTags.map((tag) => {
                          const on = (draft.tags ?? []).includes(tag.id)
                          return (
                            <button
                              key={tag.id}
                              type="button"
                              onClick={() => toggleTag(tag.id)}
                              aria-pressed={on}
                              className={cn(
                                'rounded-full px-3 py-1 text-sm interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                                on
                                  ? 'bg-[var(--color-accent)] text-[var(--color-accent-fg)]'
                                  : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                              )}
                            >
                              {tag.name}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </SettingsBlock>
                </SettingsSection>
              </TabsContent>

              <TabsContent value="permissions" forceMount className="mt-0 min-w-0 data-[state=inactive]:hidden">
                {draft.kind === 'chat' || draft.kind === 'image' ? (
                  <>
                    <SettingsSection
                      title={t('admin:models.groupAccess.title')}
                      description={t('admin:models.groupAccess.lead')}
                      className="mb-0 mt-6"
                      bodyClassName="divide-y-0"
                    >
                      <SettingsBlock>
                        <ModelGroupAccessEditor
                          deniedGroupIDs={draft.denied_group_ids ?? []}
                          onChange={(denied_group_ids) => patch({ denied_group_ids })}
                          disabled={saving}
                        />
                      </SettingsBlock>
                    </SettingsSection>
                    <SettingsSection
                      title={t('admin:models.groupAccess.quotaTitle')}
                      description={t('admin:models.permissionsLead')}
                      className="mb-0 mt-6"
                      bodyClassName="divide-y-0"
                    >
                      <SettingsBlock>
                        <div>
                          <ModelQuotaEditor modelId={id} />
                        </div>
                      </SettingsBlock>
                    </SettingsSection>
                  </>
                ) : null}
              </TabsContent>

              <TabsContent value="pricing" forceMount className="mt-0 min-w-0 data-[state=inactive]:hidden">
                <SettingsSection
                  title={t('admin:models.sections.pricing')}
                  className="mb-0 mt-6"
                  bodyClassName="divide-y-0"
                >
                  <SettingsBlock>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      {draft.kind !== 'image' && (
                        <>
                          <Field label={t('admin:models.fields.priceIn')} htmlFor="m-pi">
                            <Input
                              id="m-pi"
                              type="number"
                              step="0.0001"
                              value={String(draft.price_input ?? 0)}
                              onChange={(e) => patch({ price_input: Number(e.target.value) })}
                            />
                          </Field>
                          {draft.kind === 'chat' && <>
                          <Field label={t('admin:models.fields.priceOut')} htmlFor="m-po">
                            <Input
                              id="m-po"
                              type="number"
                              step="0.0001"
                              value={String(draft.price_output ?? 0)}
                              onChange={(e) => patch({ price_output: Number(e.target.value) })}
                            />
                          </Field>
                          <Field label={t('admin:models.fields.priceCacheRead')} htmlFor="m-pcr">
                            <Input
                              id="m-pcr"
                              type="number"
                              step="0.0001"
                              value={String(draft.price_cache_read ?? 0)}
                              onChange={(e) => patch({ price_cache_read: Number(e.target.value) })}
                            />
                          </Field>
                          <Field label={t('admin:models.fields.priceCacheWrite')} htmlFor="m-pcw">
                            <Input
                              id="m-pcw"
                              type="number"
                              step="0.0001"
                              value={String(draft.price_cache_write ?? 0)}
                              onChange={(e) => patch({ price_cache_write: Number(e.target.value) })}
                            />
                          </Field>
                          </>}
                        </>
                      )}
                      {(draft.kind === 'image' || hasOfficialImageGeneration) && (
                        <Field label={t('admin:models.fields.priceImage')} htmlFor="m-img" className="sm:col-span-2">
                          <Input
                            id="m-img"
                            type="number"
                            step="0.001"
                            value={String(draft.price_per_image ?? 0)}
                            onChange={(e) => patch({ price_per_image: Number(e.target.value) })}
                          />
                        </Field>
                      )}
                    </div>
                  </SettingsBlock>
                </SettingsSection>
              </TabsContent>
            </Tabs>
          </AdminAdvancedDisclosure>

          {/* Sticky save bar */}
          <div className="mt-6 flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => navigate('/admin/models')} disabled={saving || fastToggling}>
              {t('common:actions.cancel')}
            </Button>
            <Button onClick={() => void save()} loading={saving} disabled={fastToggling || bindingsLoadError || bindingsRetrying}>
              {t('common:actions.save')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
