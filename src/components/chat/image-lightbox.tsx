/**
 * ImageLightbox — full-viewport image preview opened by clicking a thumbnail
 * (user bubble attachments, assistant artifacts). Uses the same Radix Dialog
 * primitives as the rest of the app so focus/ESC/scroll-lock all behave.
 *
 * Render style: dark backdrop, centred image up to 96vw × 90vh, "object-contain"
 * so portrait & landscape both fit, with a close button in the top-right and an
 * external-link and download affordances for the original bytes. Source URL +
 * alt are the only required inputs.
 */
import { Download, ExternalLink, Pencil, X } from '@/components/icons'
import { useState, type HTMLAttributeReferrerPolicy } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogClose, DialogOverlay, DialogPortal } from '@/components/ui/dialog'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { cn } from '@/lib/utils'
import { Tooltip } from '@/components/ui/tooltip'

interface ImageLightboxProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string
  alt?: string
  /** Optional download/original URL (when src is a thumbnail). Defaults to src. */
  downloadUrl?: string
  filename?: string
  onEdit?: () => void
  fallbackSrc?: string
  sourceUrl?: string
  referrerPolicy?: HTMLAttributeReferrerPolicy
  onCloseAutoFocus?: (event: Event) => void
}

function LightboxImage({ src, fallbackSrc, alt, referrerPolicy }: Pick<ImageLightboxProps, 'src' | 'fallbackSrc' | 'alt' | 'referrerPolicy'>) {
  const { t } = useTranslation('chat')
  const [currentSrc, setCurrentSrc] = useState(src)
  const [failed, setFailed] = useState(false)
  return failed ? (
    <p role="status" className="rounded-[10px] bg-[var(--color-surface)] px-5 py-4 text-sm text-[var(--color-fg)]">{t('sources.imageUnavailable')}</p>
  ) : (
    <img
      src={currentSrc}
      alt={alt ?? ''}
      referrerPolicy={referrerPolicy}
      onError={() => {
        if (fallbackSrc && currentSrc !== fallbackSrc) setCurrentSrc(fallbackSrc)
        else setFailed(true)
      }}
      className="max-w-[96vw] max-h-[90vh] object-contain rounded-[10px] shadow-[var(--shadow-lg)]"
      draggable={false}
    />
  )
}

export function ImageLightbox({ open, onOpenChange, src, alt, downloadUrl, filename, onEdit, fallbackSrc, sourceUrl, referrerPolicy, onCloseAutoFocus }: ImageLightboxProps) {
  const { t } = useTranslation('common')
  const href = downloadUrl ?? src
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-[color-mix(in_oklab,var(--color-fg)_85%,transparent)] backdrop-blur-[4px]" />
        <DialogPrimitive.Content
          data-image-lightbox
          onCloseAutoFocus={onCloseAutoFocus}
          className={cn(
            'fixed inset-0 z-[70] grid place-items-center p-4 sm:p-8',
            'data-[state=open]:animate-[fade-in_220ms_var(--ease-out)]',
            'data-[state=closed]:animate-[fade-out_140ms_var(--ease-in)]',
            'focus:outline-none',
          )}
          aria-label={alt ?? t('aria.themeGroup', { defaultValue: 'Image preview' })}
        >
          <DialogPrimitive.Title className="sr-only">{alt || 'Image'}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">{alt || ''}</DialogPrimitive.Description>
          <LightboxImage key={`${src}|${fallbackSrc ?? ''}`} src={src} fallbackSrc={fallbackSrc} alt={alt} referrerPolicy={referrerPolicy} />
          {/* Top-right control cluster */}
          <div className="absolute top-3 right-3 sm:top-5 sm:right-5 flex items-center gap-1.5">
            {sourceUrl ? (
              <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-surface)] px-3 py-2 text-xs text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                {t('sources.open', { ns: 'chat' })}
                <ExternalLink size={13} aria-hidden />
              </a>
            ) : null}
            {onEdit ? <Tooltip content={t('imageEdit.title', { ns: 'chat' })}>
              <button type="button" onClick={onEdit} aria-label={t('imageEdit.title', { ns: 'chat' })} className="inline-flex size-11 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"><Pencil size={17} aria-hidden /></button>
            </Tooltip> : null}
            <a
              href={href}
              download={filename ?? ''}
              aria-label={t('actions.download')}
              className="inline-flex items-center justify-center size-9 rounded-full bg-[var(--color-surface)]/90 text-[var(--color-fg)] hover:bg-[var(--color-surface)] interactive shadow-[var(--shadow-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
            >
              <Download size={15} aria-hidden />
            </a>
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              aria-label={t('actions.openInNew', { defaultValue: 'Open in new tab' })}
              className="inline-flex items-center justify-center size-9 rounded-full bg-[var(--color-surface)]/90 text-[var(--color-fg)] hover:bg-[var(--color-surface)] interactive shadow-[var(--shadow-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
            >
              <ExternalLink size={15} aria-hidden />
            </a>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t('actions.close')}
                className="inline-flex items-center justify-center size-9 rounded-full bg-[var(--color-surface)]/90 text-[var(--color-fg)] hover:bg-[var(--color-surface)] interactive shadow-[var(--shadow-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
              >
                <X size={15} aria-hidden />
              </button>
            </DialogClose>
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  )
}
