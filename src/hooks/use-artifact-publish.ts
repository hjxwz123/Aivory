import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { webArtifactsApi } from '@/api/web-artifacts'
import { toast } from '@/hooks/use-toast'
import { buildPublicHtmlPreviewDocument, rewriteRestrictedResources } from '@/lib/html-preview-document'
import { copyText } from '@/lib/utils'
import { htmlTitle, type WebArtifactAsset } from '@/lib/web-artifact-files'

/** The files of a chat page's Artifact: the page as index.html plus the stylesheets and scripts it loads. */
export function chatArtifactFiles(html: string, assets: readonly WebArtifactAsset[] = []) {
  return [
    { path: 'index.html', data: buildPublicHtmlPreviewDocument(html) },
    ...assets.map((asset) => ({ path: asset.path, data: asset.kind === 'css' ? rewriteRestrictedResources(asset.content) : asset.content })),
  ]
}

/**
 * Publishes an HTML code block (and the CSS/JS blocks it loads) as an
 * Artifact and copies its public link. The files land in the member's file
 * space; publishing the same content twice reuses the first link.
 */
export function useArtifactPublish(html: string, assets: readonly WebArtifactAsset[] = []) {
  const { t } = useTranslation('chat')
  const [sharing, setSharing] = useState(false)
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const published = useRef<{ key: string; url: string } | null>(null)

  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current)
  }, [])

  async function copyLink() {
    if (sharing || !html.trim()) return
    setSharing(true)
    try {
      const key = JSON.stringify([html, assets.map((asset) => [asset.path, asset.content])])
      let url = published.current?.key === key ? published.current.url : ''
      if (!url) {
        const created = await webArtifactsApi.publish({ title: htmlTitle(html), entry: 'index.html', source: 'chat', files: chatArtifactFiles(html, assets) })
        url = created.absoluteUrl
        published.current = { key, url }
      }
      if (await copyText(url)) {
        setCopied(true)
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
        copiedTimer.current = setTimeout(() => setCopied(false), 1800)
        toast.success(t('code.previewLinkCopied'))
      } else {
        toast.error(t('code.previewLinkCreatedCopyFailed'))
      }
    } catch (error) {
      const status = (error as { status?: number })?.status
      toast.error(t(status === 507 ? 'code.artifactQuota' : status === 403 ? 'code.artifactDisabled' : 'code.previewLinkFailed'))
    } finally {
      setSharing(false)
    }
  }

  return { sharing, copied, copyLink }
}
