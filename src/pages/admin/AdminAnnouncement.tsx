/**
 * AdminAnnouncement — the global notice shown to users on load (§ announcement).
 *
 * Stored as the single `announcement` setting (JSON). The optional title is
 * plain text; the body supports sanitized HTML. An image makes it an "image
 * announcement" (rendered image-left / text-right in the popup). Saving stamps
 * `updated_at`, which doubles as the dismiss version so an edited notice
 * re-appears for everyone who had dismissed the previous one.
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Megaphone, Upload, X } from '@/components/icons'
import { serverOrigin } from '@/lib/server-url'
import { adminApi, ApiError, invalidateAnnouncementCache } from '@/api'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { sanitizeHtml } from '@/lib/markdown'
import { resizeImageForUpload } from '@/lib/resize-image'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { SettingsActions, SettingsBlock, SettingsRow, SettingsSection } from '@/components/settings/settings-section'

interface AnnouncementConfig {
  enabled: boolean
  title: string
  body: string
  image_url: string
  remember_dismiss: boolean
  require_read: boolean
  updated_at: number
  // Pinned top bar (independent of the popup).
  bar_enabled: boolean
  bar_html: string
  bar_updated_at: number
  button_text: string
  button_url: string
}

export default function AdminAnnouncement({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation(['admin', 'common'])
  const [enabled, setEnabled] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [imageUrl, setImageUrl] = useState('')
  const [buttonText, setButtonText] = useState('')
  const [buttonUrl, setButtonUrl] = useState('')
  const [remember, setRemember] = useState(true)
  const [requireRead, setRequireRead] = useState(false)
  // Pinned top bar.
  const [barEnabled, setBarEnabled] = useState(false)
  const [barHtml, setBarHtml] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  // Loaded bar snapshot, so we only bump bar_updated_at (the dismiss version)
  // when the bar's content actually changed — editing only the popup shouldn't
  // re-pop the bar for users who dismissed it.
  const barLoaded = useRef({ enabled: false, html: '', updatedAt: 0 })

  async function load() {
    setLoading(true)
    try {
      const s = await adminApi.settings()
      const a = (s.announcement ?? {}) as Partial<AnnouncementConfig>
      setEnabled(Boolean(a.enabled))
      setTitle(typeof a.title === 'string' ? a.title : '')
      setBody(typeof a.body === 'string' ? a.body : '')
      setImageUrl(typeof a.image_url === 'string' ? a.image_url : '')
      setButtonText(a.button_text ?? '')
      setButtonUrl(a.button_url ?? '')
      setRemember(a.remember_dismiss !== false)
      setRequireRead(Boolean(a.require_read))
      const bEnabled = Boolean(a.bar_enabled)
      const bHtml = typeof a.bar_html === 'string' ? a.bar_html : ''
      setBarEnabled(bEnabled)
      setBarHtml(bHtml)
      barLoaded.current = { enabled: bEnabled, html: bHtml, updatedAt: typeof a.bar_updated_at === 'number' ? a.bar_updated_at : 0 }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function onPickImage(file: File | undefined) {
    if (!file) return
    setUploading(true)
    try {
      // Downscale oversized images to a sane range before upload (the server
      // caps at 256 KiB and never resizes, so a big photo would just be rejected).
      const resized = await resizeImageForUpload(file)
      const res = await adminApi.uploadIcon(resized)
      setImageUrl(res.url)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('admin:announcement.uploadFailed'))
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function save() {
    const target = buttonUrl.trim()
    if (target) {
      try {
        const internal = target.startsWith('/') && !target.startsWith('//') && !target.includes('\\')
        const url = new URL(target, serverOrigin())
        if ((!internal && !/^https?:\/\//i.test(target)) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || target.includes('\\')) throw new Error('invalid URL')
      } catch {
        toast.error(t('admin:announcement.invalidButtonUrl'))
        return
      }
    }
    setSaving(true)
    try {
      const now = Math.floor(Date.now() / 1000)
      // Only re-version the bar (re-show to dismissers) when ITS content changed.
      const barChanged =
        barEnabled !== barLoaded.current.enabled || barHtml.trim() !== barLoaded.current.html.trim()
      const payload: AnnouncementConfig = {
        enabled,
        title: title.trim(),
        body: body.trim(),
        image_url: imageUrl.trim(),
        button_text: buttonText.trim(),
        button_url: buttonUrl.trim(),
        remember_dismiss: remember,
        require_read: requireRead,
        // Bump the version so an edited notice re-shows for users who dismissed
        // the previous one.
        updated_at: now,
        bar_enabled: barEnabled,
        bar_html: barHtml.trim(),
        bar_updated_at: barChanged ? now : barLoaded.current.updatedAt || now,
      }
      await adminApi.updateSettings({ announcement: payload })
      invalidateAnnouncementCache()
      barLoaded.current = { enabled: barEnabled, html: barHtml.trim(), updatedAt: payload.bar_updated_at }
      toast.success(t('admin:announcement.saved'))
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('admin:common.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <AdminPageHeader
        headingLevel={embedded ? 2 : 1}
        title={t('admin:announcement.title')}
        description={t('admin:announcement.lead')}
      />

      {loading ? (
        <PanelFallback />
      ) : (
        <div className="mt-6">
          <SettingsSection title={embedded ? undefined : t('admin:announcement.popupTitle')}>
            <SettingsRow
              label={t('admin:announcement.enabledLabel')}
              description={t('admin:announcement.enabledHint')}
              htmlFor="ann-enabled"
            >
              <Switch id="ann-enabled" checked={enabled} onCheckedChange={setEnabled} />
            </SettingsRow>
            {/* Mandatory reading delay. */}
            <SettingsRow
              label={t('admin:announcement.requireReadLabel')}
              description={t('admin:announcement.requireReadHint')}
              htmlFor="ann-require-read"
            >
              <Switch id="ann-require-read" checked={requireRead} onCheckedChange={setRequireRead} />
            </SettingsRow>
            <SettingsRow
              label={t('admin:announcement.rememberLabel')}
              description={t('admin:announcement.rememberHint')}
              htmlFor="ann-remember"
            >
              <Switch id="ann-remember" checked={remember} onCheckedChange={setRemember} />
            </SettingsRow>
            <SettingsBlock className="flex flex-col gap-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label={t('admin:announcement.buttonText')} htmlFor="ann-button-text" hint={t('admin:announcement.buttonTextHint')}>
                  <Input id="ann-button-text" value={buttonText} maxLength={80} onChange={(e) => setButtonText(e.target.value)} placeholder={t('common:actions.close')} />
                </Field>
                <Field label={t('admin:announcement.buttonUrl')} htmlFor="ann-button-url" hint={t('admin:announcement.buttonUrlHint')}>
                  <Input id="ann-button-url" value={buttonUrl} maxLength={2048} onChange={(e) => setButtonUrl(e.target.value)} placeholder="https://" />
                </Field>
              </div>
              {/* Optional plain-text title. */}
              <Field label={t('admin:announcement.titleLabel')} htmlFor="ann-title" hint={t('admin:announcement.titleHint')}>
                <Input
                  id="ann-title"
                  value={title}
                  maxLength={120}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('admin:announcement.titlePlaceholder')}
                />
              </Field>

              {/* Image (optional → image announcement) */}
              <Field label={t('admin:announcement.imageLabel')} htmlFor="ann-img" hint={t('admin:announcement.imageHint')}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    id="ann-img"
                    wrapperClassName="flex-1 min-w-0"
                    value={imageUrl}
                    onChange={(e) => setImageUrl(e.target.value)}
                    placeholder={t('admin:announcement.imagePlaceholder')}
                  />
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg"
                    className="hidden"
                    onChange={(e) => void onPickImage(e.target.files?.[0])}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    loading={uploading}
                    leadingIcon={<Upload size={13} aria-hidden />}
                    onClick={() => fileRef.current?.click()}
                    className="w-full sm:w-auto"
                  >
                    {t('admin:announcement.upload')}
                  </Button>
                </div>
                {imageUrl ? (
                  <div className="mt-2 flex items-center gap-2">
                    <img
                      src={imageUrl}
                      alt=""
                      className="h-16 w-auto rounded-[8px] object-cover"
                    />
                    <Button variant="ghost" size="sm" leadingIcon={<X size={13} aria-hidden />} onClick={() => setImageUrl('')}>
                      {t('admin:announcement.removeImage')}
                    </Button>
                  </div>
                ) : null}
              </Field>

              {/* Body */}
              <Field label={t('admin:announcement.bodyLabel')} htmlFor="ann-body" hint={t('admin:announcement.bodyHint')}>
                <Textarea
                  id="ann-body"
                  rows={6}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t('admin:announcement.bodyPlaceholder')}
                />
              </Field>
                  {/* Live preview of the popup, beside the fields that drive it. */}
              {enabled && (title.trim() || body.trim() || imageUrl.trim()) ? (
                <div>
                  <p className="mb-2 text-[12px] font-medium text-[var(--color-fg-subtle)]">
                    {t('admin:announcement.preview')}
                  </p>
                  <div className="flex flex-col overflow-hidden rounded-popup bg-[var(--color-surface)] shadow-[var(--shadow-md)] sm:flex-row">
                    {imageUrl.trim() ? (
                      <div className="aspect-[16/7] w-full shrink-0 bg-[var(--color-bg-muted)] sm:aspect-auto sm:w-2/5">
                        <img src={imageUrl} alt="" className="size-full object-cover" />
                      </div>
                    ) : null}
                    <div className="min-w-0 flex-1 space-y-2 p-4 sm:p-5">
                      {title.trim() ? (
                        <h3 className="break-words text-lg font-semibold leading-6 text-[var(--color-fg)]">
                          {title.trim()}
                        </h3>
                      ) : null}
                      {body.trim() ? (
                        <div
                          className="break-words text-[14px] leading-relaxed text-[var(--color-fg)] [&_a]:text-[var(--color-accent)] [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5"
                          dangerouslySetInnerHTML={{ __html: sanitizeHtml(body) }}
                        />
                      ) : title.trim() ? null : (
                        <div className="text-[14px] text-[var(--color-fg-subtle)]">{t('admin:announcement.bodyPlaceholder')}</div>
                      )}
                      <div className="flex justify-end pt-3"><Button size="sm" type="button">{buttonText.trim() || t('common:actions.close')}</Button></div>
                    </div>
                  </div>
                </div>
              ) : null}
            </SettingsBlock>
          </SettingsSection>

          {/* Pinned top bar — independent of the popup above. */}
          <SettingsSection
            title={t('admin:announcement.barTitle', { defaultValue: '置顶公告条' })}
            description={t('admin:announcement.barLead', {
              defaultValue: '在主界面顶部显示一条细公告条，支持链接（<a> 标签）。与上面的弹窗公告相互独立。',
            })}
          >
            <SettingsRow
              label={t('admin:announcement.barEnabledLabel', { defaultValue: '启用置顶公告条' })}
              description={t('admin:announcement.barEnabledHint', { defaultValue: '开启后，所有用户的主界面顶部都会显示该公告条。' })}
              htmlFor="ann-bar-enabled"
            >
              <Switch id="ann-bar-enabled" checked={barEnabled} onCheckedChange={setBarEnabled} />
            </SettingsRow>
            <SettingsBlock className="flex flex-col gap-4">
              <Field
                label={t('admin:announcement.barHtmlLabel', { defaultValue: '公告条内容（支持 HTML / 链接）' })}
                htmlFor="ann-bar"
                hint={t('admin:announcement.barHtmlHint', { defaultValue: '可含 <a href="...">链接</a>；保持简短，单行展示。' })}
              >
                <Textarea
                  id="ann-bar"
                  rows={3}
                  value={barHtml}
                  onChange={(e) => setBarHtml(e.target.value)}
                  placeholder={t('admin:announcement.barHtmlPlaceholder', {
                    defaultValue: '例如：系统将于今晚 02:00 维护，详情见 <a href="/welcome">公告</a>。',
                  })}
                />
              </Field>
              {barEnabled && barHtml.trim() ? (
                <div>
                  <p className="mb-2 text-[12px] font-medium text-[var(--color-fg-subtle)]">
                    {t('admin:announcement.preview')}
                  </p>
                  <div className="flex items-center gap-2.5 rounded-[8px] bg-[var(--color-accent-soft)] px-4 py-2.5 text-[13px] text-[var(--color-fg)]">
                    <Megaphone size={14} aria-hidden className="shrink-0 text-[var(--color-accent)]" />
                    <div
                      className="flex-1 min-w-0 break-words [&_a]:text-[var(--color-accent)] [&_a]:underline [&_a]:underline-offset-2"
                      dangerouslySetInnerHTML={{ __html: sanitizeHtml(barHtml) }}
                    />
                  </div>
                </div>
              ) : null}
            </SettingsBlock>
          </SettingsSection>

          <SettingsActions>
            <Button onClick={() => void save()} loading={saving}>
              {t('common:actions.save')}
            </Button>
          </SettingsActions>
        </div>
      )}
    </div>
  )
}
