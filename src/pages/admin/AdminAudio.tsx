/**
 * AdminAudio — configure the composer microphone's speech-to-text.
 *
 * Three providers share the same live-reloaded settings bag:
 *  - "gpt": an OpenAI-compatible /v1/audio/transcriptions endpoint. The mic
 *    records a clip, then POSTs it (see audio_handlers.go).
 *  - "deepseek": DeepSeek one-shot speech recognition (non-streaming, 16-bit PCM
 *    WAV or Ogg Opus up to 8 MiB / 120 s). The mic records a clip like "gpt".
 *  - "volcano": 火山引擎 豆包 streaming ASR. The mic streams 16 kHz PCM over a
 *    WebSocket and text appears live (see audio_stream_handler.go + volcano_asr.go).
 *
 * Secrets come back masked ("••••••") on load; the backend skips writing the
 * mask, so saving without retyping a key preserves it (mirrors AdminTools).
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { adminApi, ApiError } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { SettingsActions, SettingsBlock, SettingsSection } from '@/components/settings/settings-section'

const recordingModels = [
  { value: 'volc.seedasr.auc', label: 'Doubao 2.0', limit: 'recording_seed_minutes', max: 300 },
  { value: 'volc.bigasr.auc', label: 'Doubao 1.0', limit: 'recording_big_minutes', max: 300 },
  { value: 'qwen-audio-3.1-asr-flash-filetrans', label: 'Qwen Audio 3.1 ASR Flash', limit: 'recording_qwen31_minutes', max: 720 },
  { value: 'qwen-audio-3.0-asr-flash-filetrans', label: 'Qwen Audio 3.0 ASR Flash', limit: 'recording_qwen30_minutes', max: 720 },
] as const

const STRING_KEYS = [
  'recording_public_url',
  'recording_volc_api_key',
  'recording_qwen_api_key',
  'audio_transcribe_provider',
  'deepseek_asr_base_url',
  'deepseek_asr_api_key',
  'audio_transcribe_base_url',
  'audio_transcribe_api_key',
  'audio_transcribe_model',
  'volcano_asr_app_id',
  'volcano_asr_access_token',
  'volcano_asr_resource_id',
  'volcano_asr_ws_url',
  'volcano_asr_model_name',
] as const

const BOOL_KEYS = ['recording_enabled', 'recording_speakers', 'volcano_asr_enable_itn', 'volcano_asr_enable_punc', 'volcano_asr_enable_ddc'] as const
const PRICE_KEY = 'audio_transcribe_price_per_second'

const BOOL_DEFAULTS: Record<string, boolean> = {
  recording_speakers: true,
  volcano_asr_enable_itn: true,
  volcano_asr_enable_punc: true,
  volcano_asr_enable_ddc: false,
}

export default function AdminAudio() {
  const { t } = useTranslation(['admin', 'common', 'chat'])
  const [draft, setDraft] = useState<Record<string, unknown>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    adminApi
      .settings()
      .then((s) => setDraft(s))
      .catch((e) => toast.error(e instanceof ApiError ? e.message : t('admin:common.failed')))
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const read = (k: string, fallback = '') => (typeof draft[k] === 'string' ? (draft[k] as string) : fallback)
  const readBool = (k: string) => (typeof draft[k] === 'boolean' ? (draft[k] as boolean) : BOOL_DEFAULTS[k] ?? false)
  const readNumber = (k: string) => {
    const raw = draft[k]
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : 0
    return Number.isFinite(value) ? Math.max(0, value) : 0
  }
  const set = (k: string, v: string | boolean) => setDraft((d) => ({ ...d, [k]: v }))

  const provider = read('audio_transcribe_provider') || 'gpt'
  // § voice billing: USD per second, charged in credits at credits_per_usd.
  const pricePerSecond = readNumber(PRICE_KEY)
  const creditsPerUSD = readNumber('credits_per_usd')
  const priceInput = typeof draft[PRICE_KEY] === 'number' ? String(draft[PRICE_KEY]) : read(PRICE_KEY)

  const recording = recordingModels.find((m) => m.value === read('recording_model')) ?? recordingModels[0]
  const isQwen = recording.value.startsWith('qwen')
  const keyField = isQwen ? 'recording_qwen_api_key' : 'recording_volc_api_key'
  const region = read('recording_region') || 'cn-beijing'

  async function save() {
    setSaving(true)
    try {
      const patch: Record<string, unknown> = {}
      for (const k of STRING_KEYS) patch[k] = k === 'audio_transcribe_provider' ? provider : read(k)
      for (const k of BOOL_KEYS) patch[k] = readBool(k)
      patch.recording_model = recording.value
      patch.recording_region = region
      for (const k of ['recording_public_url', 'recording_volc_api_key', 'recording_qwen_api_key']) patch[k] = read(k).trim()
      if (readBool('recording_enabled') && (!/^https:\/\/[^/?#]+\/?$/.test(read('recording_public_url').trim()) || !read(keyField).trim())) {
        toast.error(t('chat:recording.invalid'))
        return
      }
      for (const model of recordingModels) {
        const duration = Number(draft[model.limit] ?? model.max)
        if (!Number.isInteger(duration) || duration < 1 || duration > model.max) {
          toast.error(t('chat:recording.invalid') + ' ' + model.label)
          return
        }
        patch[model.limit] = duration
      }
      patch[PRICE_KEY] = pricePerSecond
      await adminApi.updateSettings(patch)
      toast.success(t('admin:audio.saved'))
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <AdminPageHeader
        title={t('admin:audio.title')}
      />

      {loading ? (
        <PanelFallback />
      ) : (
        <section className="admin-form-layout mt-6 flex w-full min-w-0 flex-col gap-8">
          {/* Provider selector -------------------------------------------- */}
          <SettingsSection
            title={t('admin:audio.recognition')}
            className="mb-0"
            bodyClassName="divide-y-0"
          >
            <SettingsBlock>
              <Field
                label={t('admin:audio.provider.label')}
                htmlFor="a-provider"
                className="sm:max-w-sm"
              >
                <Select value={provider} onValueChange={(v) => set('audio_transcribe_provider', v)}>
                  <SelectTrigger id="a-provider">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="gpt">{t('admin:audio.provider.gpt')}</SelectItem>
                    <SelectItem value="deepseek">{t('admin:audio.provider.deepseek')}</SelectItem>
                    <SelectItem value="volcano">{t('admin:audio.provider.volcano')}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </SettingsBlock>

          {/* GPT / OpenAI-compatible -------------------------------------- */}
          {provider === 'gpt' && (
            <>
              <SettingsBlock className="admin-form-grid">
                <Field label={t('admin:audio.fields.model')} htmlFor="a-model">
                  <Input
                    id="a-model"
                    value={read('audio_transcribe_model')}
                    onChange={(e) => set('audio_transcribe_model', e.target.value)}
                    placeholder="whisper-1"
                  />
                </Field>
                <Field label={t('admin:audio.fields.baseUrl')} htmlFor="a-base">
                  <Input
                    id="a-base"
                    value={read('audio_transcribe_base_url')}
                    onChange={(e) => set('audio_transcribe_base_url', e.target.value)}
                    placeholder="https://api.openai.com"
                  />
                </Field>
                <Field label={t('admin:audio.fields.apiKey')} htmlFor="a-key" hint={t('admin:audio.fields.apiKeyHint')}>
                  <Input
                    id="a-key"
                    type="password"
                    autoComplete="off"
                    value={read('audio_transcribe_api_key')}
                    onChange={(e) => set('audio_transcribe_api_key', e.target.value)}
                    placeholder="sk-…"
                  />
                </Field>
              </SettingsBlock>
            </>
          )}

          {/* DeepSeek one-shot ASR (非流式) ------------------------------- */}
          {provider === 'deepseek' && (
            <SettingsBlock className="admin-form-grid">
              <Field label={t('admin:audio.fields.baseUrl')} htmlFor="ds-base" hint={t('admin:audio.deepseek.baseUrlHint')}>
                <Input
                  id="ds-base"
                  value={read('deepseek_asr_base_url')}
                  onChange={(e) => set('deepseek_asr_base_url', e.target.value)}
                  placeholder="https://api.deepseek.com"
                />
              </Field>
              <Field label={t('admin:audio.fields.apiKey')} htmlFor="ds-key" hint={t('admin:audio.deepseek.apiKeyHint')}>
                <Input
                  id="ds-key"
                  type="password"
                  autoComplete="off"
                  value={read('deepseek_asr_api_key')}
                  onChange={(e) => set('deepseek_asr_api_key', e.target.value)}
                  placeholder="sk-…"
                />
              </Field>
              <p className="text-xs leading-5 text-[var(--color-fg-muted)] sm:col-span-2">{t('admin:audio.deepseek.limits')}</p>
            </SettingsBlock>
          )}

          {/* Volcano 豆包 streaming ASR ----------------------------------- */}
          {provider === 'volcano' && (
            <>
              <SettingsBlock className="admin-form-grid">
                <Field label={t('admin:audio.volcano.appId')} htmlFor="v-app" hint={t('admin:audio.volcano.appIdHint')}>
                  <Input
                    id="v-app"
                    value={read('volcano_asr_app_id')}
                    onChange={(e) => set('volcano_asr_app_id', e.target.value)}
                    placeholder="1234567890"
                  />
                </Field>
                <Field
                  label={t('admin:audio.volcano.accessToken')}
                  htmlFor="v-token"
                  hint={t('admin:audio.volcano.accessTokenHint')}
                >
                  <Input
                    id="v-token"
                    type="password"
                    autoComplete="off"
                    value={read('volcano_asr_access_token')}
                    onChange={(e) => set('volcano_asr_access_token', e.target.value)}
                    placeholder="••••••"
                  />
                </Field>
                <Field
                  label={t('admin:audio.volcano.resourceId')}
                  htmlFor="v-res"
                  hint={t('admin:audio.volcano.resourceIdHint')}
                >
                  <Input
                    id="v-res"
                    value={read('volcano_asr_resource_id')}
                    onChange={(e) => set('volcano_asr_resource_id', e.target.value)}
                    placeholder="volc.bigasr.sauc.duration"
                  />
                </Field>
                <Field label={t('admin:audio.volcano.wsUrl')} htmlFor="v-url">
                  <Input
                    id="v-url"
                    type="url"
                    value={read('volcano_asr_ws_url')}
                    onChange={(e) => set('volcano_asr_ws_url', e.target.value)}
                    placeholder="wss://openspeech.bytedance.com/api/v3/sauc/bigmodel"
                  />
                </Field>
                <Field label={t('admin:audio.volcano.model')} htmlFor="v-model">
                  <Input
                    id="v-model"
                    value={read('volcano_asr_model_name')}
                    onChange={(e) => set('volcano_asr_model_name', e.target.value)}
                    placeholder="bigmodel"
                  />
                </Field>

                <div className="admin-form-wide mt-1 flex flex-col gap-3 pt-4">
                  {(
                    [
                      ['volcano_asr_enable_punc', 'punc'],
                      ['volcano_asr_enable_itn', 'itn'],
                      ['volcano_asr_enable_ddc', 'ddc'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center justify-between gap-4 py-3"
                    >
                      <span>
                        <span className="block text-sm font-medium text-[var(--color-fg)]">
                          {t(`admin:audio.volcano.${label}`)}
                        </span>
                        <span className="mt-0.5 block text-[12.5px] text-[var(--color-fg-muted)]">
                          {t(`admin:audio.volcano.${label}Hint`)}
                        </span>
                      </span>
                      <Switch checked={readBool(key)} onCheckedChange={(v) => set(key, v)} />
                    </label>
                  ))}
                </div>
              </SettingsBlock>
            </>
          )}
          </SettingsSection>

          {/* Billing (§ voice) ---------------------------------------------- */}
          <SettingsSection
            title={t('admin:audio.billing.title')}
            className="mb-0"
            bodyClassName="divide-y-0"
          >
            <SettingsBlock className="flex flex-col gap-4">
              <Field label={t('admin:audio.billing.price')} htmlFor="a-price" hint={t('admin:audio.billing.priceHint')}>
                <Input
                  id="a-price"
                  type="number"
                  min={0}
                  step="any"
                  inputMode="decimal"
                  value={priceInput}
                  onChange={(e) => set(PRICE_KEY, e.target.value)}
                  placeholder="0"
                  wrapperClassName="w-40"
                />
              </Field>
              {pricePerSecond > 0 && creditsPerUSD > 0 ? (
                <p className="text-[12.5px] text-[var(--color-fg-muted)]">
                  {t('admin:audio.billing.conversion', {
                    ratio: creditsPerUSD.toLocaleString(),
                    credits: Number((pricePerSecond * 60 * creditsPerUSD).toFixed(4)).toLocaleString(),
                  })}
                </p>
              ) : null}
              {pricePerSecond > 0 && creditsPerUSD === 0 ? (
                <p className="text-[12.5px] text-[var(--color-warning)]">
                  {t('admin:audio.billing.creditsOff')}{' '}
                  <Link to="/admin/credits" className="font-medium underline underline-offset-2">
                    {t('admin:creditSettings.docmee.openCredits')}
                  </Link>
                </p>
              ) : null}
            </SettingsBlock>
          </SettingsSection>

          <SettingsSection title={t('chat:recording.title')} className="mb-0" bodyClassName="divide-y-0">
            <SettingsBlock>
              <label className="flex items-center justify-between gap-4 text-sm">
                {t('chat:recording.enabled')}
                <Switch checked={readBool('recording_enabled')} onCheckedChange={(v) => set('recording_enabled', v)} />
              </label>
            </SettingsBlock>
            <SettingsBlock className="admin-form-grid">
              <Field label={t('chat:recording.model')} htmlFor="rec-model">
                <Select value={recording.value} onValueChange={(v) => set('recording_model', v)}>
                  <SelectTrigger id="rec-model"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {recordingModels.map((model) => <SelectItem key={model.value} value={model.value}>{model.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label={t('chat:recording.limit')} htmlFor="rec-duration"
                hint={t('chat:recording.hint', { minutes: recording.max, mb: isQwen ? 2048 : 512 })}>
                <Input id="rec-duration" type="number" min={1} max={recording.max} step={1}
                  value={String(draft[recording.limit] ?? recording.max)} onChange={(e) => set(recording.limit, e.target.value)} />
              </Field>
              <Field label={t('admin:audio.fields.apiKey')} htmlFor="rec-key">
                <Input id="rec-key" key={keyField} type="password" autoComplete="off"
                  value={read(keyField)} onChange={(e) => set(keyField, e.target.value)} />
              </Field>
              {isQwen && <Field label={t('chat:recording.region')} htmlFor="rec-region">
                <Select value={region} onValueChange={(v) => set('recording_region', v)}>
                  <SelectTrigger id="rec-region"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cn-beijing">{t('chat:recording.beijing')}</SelectItem>
                    <SelectItem value="ap-southeast-1">{t('chat:recording.singapore')}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>}
              <Field label={t('chat:recording.origin')} htmlFor="rec-origin" hint={t('chat:recording.originHint')}>
                <Input id="rec-origin" type="url" placeholder="https://chat.example.com"
                  value={read('recording_public_url')} onChange={(e) => set('recording_public_url', e.target.value)} />
              </Field>
              {recording.limit !== 'recording_qwen30_minutes' &&
                <Field label={t('chat:recording.speakers')} htmlFor="rec-speakers" hint={isQwen ? t('chat:recording.recommend') : undefined}>
                  <Switch id="rec-speakers" checked={readBool('recording_speakers')} onCheckedChange={(v) => set('recording_speakers', v)} />
                </Field>}
            </SettingsBlock>
          </SettingsSection>

          <SettingsActions className="mt-0">
            <Button loading={saving} onClick={() => void save()}>
              {t('common:actions.save')}
            </Button>
          </SettingsActions>
        </section>
      )}
    </div>
  )
}
