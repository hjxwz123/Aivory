import { useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, ExternalLink } from '@/components/icons'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { siteName } from '@/lib/site-icon'
import { cn } from '@/lib/utils'
import { ResilientImage } from './resilient-image'
import { SiteIcon } from './site-icon'
import '@/styles/image-gallery.css'

export interface GalleryImage {
  key: string
  /** Shown in the tile; usually the lighter thumbnail. */
  src: string
  /** The full-size picture for the viewer (and the tile's fallback). */
  full?: string
  alt: string
  caption?: string
  /** The page the picture comes from. */
  href?: string
  /** Show the source site on the tile. */
  showSite?: boolean
}

/**
 * Pictures as a mosaic: one large tile and smaller ones beside it, the rest
 * behind "+N". Pictures that cannot load, directly or through the server, are
 * dropped and the layout closes up. Any tile opens a viewer with captions and
 * source links.
 */
export function ImageMosaic({ images, label, caption, emptyText, max = 5, className, ...rest }: {
  images: GalleryImage[]
  label: string
  caption?: ReactNode
  emptyText?: ReactNode
  max?: number
  className?: string
} & Omit<HTMLAttributes<HTMLElement>, 'children' | 'aria-label' | 'className'> & Record<`data-${string}`, string | boolean | undefined>) {
  const [failed, setFailed] = useState<Record<string, true>>({})
  const [loaded, setLoaded] = useState<Record<string, true>>({})
  const [open, setOpen] = useState<number | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const shown = images.filter((image) => !failed[image.key])
  if (!shown.length) return images.length && emptyText ? <p role="status" className="image-mosaic-empty">{emptyText}</p> : null
  const tiles = shown.slice(0, max)
  const hidden = shown.length - tiles.length
  return (
    <figure {...rest} className={cn('image-mosaic', className)} aria-label={label}>
      <div className="image-mosaic-grid" data-count={tiles.length}>
        {tiles.map((image, index) => (
          <button
            key={image.key}
            type="button"
            className="image-mosaic-tile"
            data-loaded={loaded[image.key] ? '' : undefined}
            onClick={(event) => { trigger.current = event.currentTarget; setOpen(index) }}
            aria-label={image.caption || image.alt}
          >
            <ResilientImage
              src={image.src}
              fallbackSrc={image.full}
              alt={image.alt}
              draggable={false}
              onLoad={() => setLoaded((value) => value[image.key] ? value : { ...value, [image.key]: true })}
              onFailed={() => setFailed((value) => ({ ...value, [image.key]: true }))}
            />
            {image.showSite && image.href ? (
              <span className="image-mosaic-site">
                <SiteIcon url={image.href} size={14} />
                <span>{siteName(image.href)}</span>
              </span>
            ) : null}
            {index === tiles.length - 1 && hidden > 0 ? <span className="image-mosaic-more">+{hidden}</span> : null}
          </button>
        ))}
      </div>
      {caption ? <figcaption>{caption}</figcaption> : null}
      <ImageViewer images={shown} index={open} onIndexChange={setOpen} returnFocus={trigger} />
    </figure>
  )
}

/** Full-size pictures with previous/next, captions and source attribution. */
export function ImageViewer({ images, index, onIndexChange, returnFocus }: {
  images: GalleryImage[]
  index: number | null
  onIndexChange: (index: number | null) => void
  /** Where focus goes when the viewer closes (the dialog has no trigger of its own). */
  returnFocus?: { current: HTMLElement | null }
}) {
  const { t } = useTranslation('chat')
  const position = index === null || !images.length ? null : Math.min(index, images.length - 1)
  const current = position === null ? null : images[position]
  const step = (delta: number) => position !== null && onIndexChange((position + delta + images.length) % images.length)
  return (
    <Dialog open={current !== null} onOpenChange={(next) => { if (!next) onIndexChange(null) }}>
      {current && position !== null ? (
        <DialogContent size="full" className="image-viewer flex flex-col gap-3 p-3 sm:p-4" onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returnFocus?.current?.isConnected) returnFocus.current.focus()
        }} onKeyDown={(event) => {
          if (event.key === 'ArrowRight') { event.preventDefault(); step(1) }
          if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1) }
        }}>
          <DialogTitle className="sr-only">{current.caption || current.alt}</DialogTitle>
          <DialogDescription className="sr-only">{t('generative.galleryPosition', { index: position + 1, total: images.length })}</DialogDescription>
          <div className="image-viewer-stage">
            <ResilientImage key={current.key} src={current.full ?? current.src} fallbackSrc={current.src} alt={current.alt} loading="eager" />
            {images.length > 1 ? (
              <>
                <button type="button" className="image-viewer-nav" data-side="left" onClick={() => step(-1)} aria-label={t('generative.previousImage')}><ChevronLeft size={18} aria-hidden /></button>
                <button type="button" className="image-viewer-nav" data-side="right" onClick={() => step(1)} aria-label={t('generative.nextImage')}><ChevronRight size={18} aria-hidden /></button>
              </>
            ) : null}
          </div>
          <div className="image-viewer-meta">
            <p>{current.caption || current.alt}</p>
            {images.length > 1 ? <span className="image-viewer-count">{position + 1} / {images.length}</span> : null}
            {current.href ? (
              <a href={current.href} target="_blank" rel="noopener noreferrer">
                <SiteIcon url={current.href} size={14} />
                {siteName(current.href)}
                <ExternalLink size={12} aria-hidden />
              </a>
            ) : null}
          </div>
          {images.length > 1 ? (
            <div className="image-viewer-strip" role="group" aria-label={t('generative.gallery')}>
              {images.map((image, imageIndex) => (
                <button
                  key={image.key}
                  type="button"
                  aria-label={image.caption || image.alt}
                  aria-current={imageIndex === position ? 'true' : undefined}
                  onClick={() => onIndexChange(imageIndex)}
                >
                  <ResilientImage src={image.src} fallbackSrc={image.full} alt="" draggable={false} />
                </button>
              ))}
            </div>
          ) : null}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
