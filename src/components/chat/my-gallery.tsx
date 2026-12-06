import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ImageIcon } from '@/components/icons'
import { imageApi } from '@/api/endpoints'
import { ApiError } from '@/api'
import type { ApiAdminImage } from '@/api/types'
import { toast } from '@/hooks/use-toast'
import { useMediaQuery } from '@/hooks/use-media-query'
import { mediaQuery } from '@/lib/design-tokens'
import { cn } from '@/lib/utils'
import { envNum } from '@/lib/env-config'

const PAGE = envNum('VITE_AIVORY_PAGE', 30)
// Varied aspect ratios so each tile's loading skeleton reserves a real masonry
// shape (the API doesn't return image dimensions).
const SKELETON_ASPECTS = ['4/5', '1/1', '3/4', '4/5', '1/1', '4/5', '3/4', '1/1', '4/5', '3/4']
const aspectFor = (i: number) => SKELETON_ASPECTS[i % SKELETON_ASPECTS.length]
// Thumbnail sizes the server makes: a blurred preview and the tile itself.
const THUMB_TINY = 32
const THUMB_TILE = 512

/** Height per unit of width, from a CSS aspect-ratio such as "4/5". */
function heightPerWidth(aspect: string): number {
  const [w, h] = aspect.split('/').map(Number)
  return w > 0 && h > 0 ? h / w : 1
}

/** The real shape when the server reported it, otherwise a placeholder shape. */
function tileAspect(img: ApiAdminImage, index: number): string {
  return img.width && img.height ? `${img.width}/${img.height}` : aspectFor(index)
}

/**
 * Masonry columns: each item goes to the currently shortest column, in order.
 * An item's column depends only on the items before it, so loading another
 * page never moves a tile that is already on screen (CSS columns rebalance
 * the whole set instead).
 */
function packColumns<T>(items: T[], aspects: string[], count: number): T[][] {
  const columns: T[][] = Array.from({ length: count }, () => [])
  const heights = new Array<number>(count).fill(0)
  items.forEach((item, i) => {
    let shortest = 0
    for (let c = 1; c < count; c++) if (heights[c] < heights[shortest] - 1e-6) shortest = c
    columns[shortest].push(item)
    heights[shortest] += heightPerWidth(aspects[i])
  })
  return columns
}

const SHIMMER =
  'bg-[var(--color-surface-sunken)] bg-[length:1000px_100%] bg-gradient-to-r from-transparent via-[var(--color-fg)]/[0.05] to-transparent animate-[shimmer_1.4s_ease-in-out_infinite]'

const prefersReduced = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * MyGallery — §4.20 the signed-in user's generated-image gallery, shown below the
 * composer in drawing mode. An editorial masonry "plate section".
 *
 * Loading is DEFERRED: on the drawing home it sits below the fold, so until the
 * user scrolls it into view we render only the heading + a "scroll to view" hint
 * and fetch nothing. Once activated it paginates with auto infinite-scroll (a
 * bottom sentinel), and every tile reserves space + shimmers until its own image
 * decodes (skeleton, never a blank gap). All motion honours prefers-reduced-motion.
 */
export function MyGallery() {
  const { t, i18n } = useTranslation('chat')
  const navigate = useNavigate()
  const [activated, setActivated] = useState(false)
  const [images, setImages] = useState<ApiAdminImage[]>([])
  const [loading, setLoading] = useState(false)
  const [more, setMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [reduce] = useState(prefersReduced)
  // Same breakpoints as the columns-2 / sm:columns-3 / lg:columns-4 it replaces.
  const isPhone = useMediaQuery(mediaQuery.phone)
  const isDesktop = useMediaQuery(mediaQuery.desktop)
  const columnCount = isDesktop ? 4 : isPhone ? 2 : 3
  // Bottom sentinel: before activation it triggers the first load; afterwards it
  // drives infinite-scroll.
  const tailRef = useRef<HTMLDivElement>(null)

  // One shared observer reveals tiles (fade + rise) as they enter view.
  const obs = useRef<IntersectionObserver | null>(null)
  useEffect(() => {
    if (reduce) return
    obs.current = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.setAttribute('data-shown', 'true')
            obs.current?.unobserve(e.target)
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.04 },
    )
    return () => obs.current?.disconnect()
  }, [reduce])
  const reveal = (el: Element | null) => {
    if (el && obs.current) obs.current.observe(el)
  }

  const loadMore = useCallback(async () => {
    setLoadingMore(true)
    try {
      const next = await imageApi.myImages(PAGE, images.length)
      setImages((cur) => [...cur, ...next])
      setMore(next.length === PAGE)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('gallery.loadFailed', { defaultValue: 'Failed to load' }))
    } finally {
      setLoadingMore(false)
    }
  }, [images.length, t])

  // First page — only once the user has scrolled the gallery into view.
  useEffect(() => {
    if (!activated) return
    let cancelled = false
    setLoading(true)
    void imageApi
      .myImages(PAGE, 0)
      .then((imgs) => {
        if (cancelled) return
        setImages(imgs)
        setMore(imgs.length === PAGE)
      })
      .catch(() => {
        /* silent — render the empty state */
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activated])

  // Bottom sentinel observer: activate on first reach (deferred fetch), then
  // auto-load subsequent pages as it nears view.
  useEffect(() => {
    const node = tailRef.current
    if (!node) return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        if (!activated) {
          setActivated(true)
        } else if (more && !loading && !loadingMore) {
          void loadMore()
        }
      },
      // No pre-load margin before activation (so nothing fetches while the
      // heading merely peeks); a generous margin once active for smooth paging.
      { rootMargin: activated ? '600px 0px' : '0px' },
    )
    io.observe(node)
    return () => io.disconnect()
  }, [activated, more, loading, loadingMore, images.length, loadMore])

  const fmtDate = (unixSec: number) => {
    if (!unixSec) return ''
    try {
      return new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(unixSec * 1000)
    } catch {
      return ''
    }
  }

  // Editorial section header: a small tracked label, a hairline, a folio count.
  const header = (
    <div className="mb-8 flex items-center gap-4">
      <h2 data-gallery-caption className="flex shrink-0 items-center gap-2 text-[var(--text-xs)] font-medium uppercase tracking-[0.16em] text-[var(--color-fg-subtle)]">
        <ImageIcon size={13} strokeWidth={1.5} aria-hidden />
        {t('gallery.heading', { defaultValue: 'My gallery' })}
      </h2>
      <span
        ref={reduce ? undefined : reveal}
        data-shown={reduce ? 'true' : 'false'}
        aria-hidden
        className="h-1 flex-1"
      />
      {!loading && images.length > 0 ? (
        <span data-gallery-caption className="shrink-0 text-[var(--text-xs)] tabular-nums text-[var(--color-fg-faint)]">
          {images.length}
          {more ? '+' : ''}
        </span>
      ) : null}
    </div>
  )

  const aspects = useMemo(() => images.map(tileAspect), [images])
  const columns = useMemo(
    () => packColumns(images.map((img, i) => ({ img, aspect: aspects[i] })), aspects, columnCount),
    [images, aspects, columnCount],
  )

  // Skeletons use the same packed columns as the real grid.
  const skeletons = (aspectList: string[]) => (
    <div className="flex items-start gap-4">
      {packColumns(aspectList.map((ar, i) => ({ ar, i })), aspectList, columnCount).map((col, c) => (
        <div key={c} className="flex min-w-0 flex-1 flex-col gap-4">
          {col.map(({ ar, i }) => (
            <div key={i} style={{ aspectRatio: ar }} className={cn('w-full overflow-hidden rounded-[var(--radius-lg)]', SHIMMER)} />
          ))}
        </div>
      ))}
    </div>
  )

  return (
    <div data-my-gallery>
      {header}

      {!activated ? (
        /* Deferred: heading + a "scroll to view" hint; no fetch until scrolled in. */
        <div className="flex flex-col items-center gap-2 rounded-[var(--radius-lg)] border border-dashed border-[var(--color-border-subtle)] bg-[var(--color-surface)]/40 px-5 py-12 text-center">
          <ChevronDown
            size={20}
            strokeWidth={1.5}
            aria-hidden
            className={cn('text-[var(--color-fg-faint)]', !reduce && 'animate-[bob_1.6s_ease-in-out_infinite]')}
          />
          <p className="text-sm text-[var(--color-fg-muted)]">
            {t('gallery.scrollHint', { defaultValue: '下拉查看我的画廊' })}
          </p>
        </div>
      ) : loading ? (
        skeletons(SKELETON_ASPECTS)
      ) : images.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] bg-[var(--color-surface)] px-5 py-14 text-center">
          <ImageIcon size={24} strokeWidth={1.5} className="mx-auto text-[var(--color-fg-faint)]" aria-hidden />
          <p className="mt-3 text-sm text-[var(--color-fg-muted)]">
            {t('gallery.empty', { defaultValue: 'No images yet — draw something above.' })}
          </p>
        </div>
      ) : (
        <div className="flex items-start gap-4">
          {columns.map((col, c) => (
            <div key={c} className="flex min-w-0 flex-1 flex-col gap-4">
              {col.map(({ img, aspect }) => (
                <GalleryTile
                  key={img.id}
                  img={img}
                  aspect={aspect}
                  reduce={reduce}
                  reveal={reveal}
                  date={fmtDate(img.created_at)}
                  onOpen={() => navigate(`/chat/${encodeURIComponent(img.conversation_id)}`)}
                />
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Bottom sentinel — drives activation + infinite scroll. While more pages
          are loading it shimmers so the reveal never looks stalled. */}
      {(!activated || more) && (
        <div ref={tailRef} className="pt-6" aria-hidden>
          {loadingMore ? skeletons(SKELETON_ASPECTS.slice(0, columnCount)) : null}
        </div>
      )}
    </div>
  )
}

function GalleryTile({
  img,
  aspect,
  date,
  reduce,
  reveal,
  onOpen,
}: {
  img: ApiAdminImage
  aspect: string
  date: string
  reduce: boolean
  reveal: (el: Element | null) => void
  onOpen: () => void
}) {
  // A tile reserves its final shape from the start (the server reports the
  // real size), so nothing moves when the picture arrives. It shows a blurred
  // 32px preview first, then the 512px thumbnail; the original only loads when
  // the conversation is opened. Files the server could not measure load the
  // original and keep their placeholder shape (cropped), so they never move
  // the tiles below them either.
  const thumb = img.thumb_url
  const [thumbFailed, setThumbFailed] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const useThumb = Boolean(thumb) && !thumbFailed
  const src = useThumb ? `${thumb}?w=${THUMB_TILE}` : img.url

  return (
    // Wrapper owns the scroll-reveal (fade + rise); the button owns hover (lift).
    <div
      ref={reduce ? undefined : reveal}
      data-shown={reduce ? 'true' : 'false'}
      className={cn(
        'transition-[opacity,transform] duration-[var(--duration-slow)] ease-[var(--ease-out)]',
        !reduce && 'translate-y-3 opacity-0 data-[shown=true]:translate-y-0 data-[shown=true]:opacity-100',
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        title={img.conversation_title || ''}
        data-gallery-tile={img.id}
        style={{ aspectRatio: aspect }}
        className="group relative block w-full overflow-hidden rounded-[var(--radius-lg)] bg-[var(--color-bg-muted)] interactive will-change-transform transition-[transform,box-shadow,border-color] duration-[var(--duration-slow)] ease-[var(--ease-out)] hover:-translate-y-[3px] hover:shadow-[var(--shadow-md)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
      >
        {/* Shimmer until something can be shown. */}
        {!loaded && !previewReady ? <div aria-hidden className={cn('absolute inset-0', SHIMMER)} /> : null}
        {/* Stays under the sharp image, so its fade-in never shows a gap. */}
        {useThumb ? (
          <img
            src={`${thumb}?w=${THUMB_TINY}`}
            alt=""
            aria-hidden
            decoding="async"
            onLoad={() => setPreviewReady(true)}
            className={cn(
              'absolute inset-0 size-full scale-125 object-cover blur-[10px] transition-opacity duration-[var(--duration-base)] ease-[var(--ease-out)]',
              previewReady ? 'opacity-100' : 'opacity-0',
            )}
          />
        ) : null}
        <img
          src={src}
          alt={img.conversation_title || ''}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={(e) => {
            if (useThumb) {
              // No thumbnail for this file: fall back to the original.
              setThumbFailed(true)
              return
            }
            e.currentTarget.style.visibility = 'hidden'
            setLoaded(true)
          }}
          className={cn(
            'absolute inset-0 size-full object-cover transition-[opacity,transform] duration-[var(--duration-slow)] ease-[var(--ease-out)] group-hover:scale-[1.04]',
            loaded ? 'opacity-100' : 'opacity-0',
          )}
        />
        {/* Hover caption — title + date, under a token ink scrim. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 translate-y-1 bg-gradient-to-t from-[var(--color-overlay)] to-transparent p-3 pt-9 opacity-0 transition duration-[var(--duration-base)] ease-[var(--ease-out)] group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100">
          {img.conversation_title ? (
            <p className="line-clamp-2 text-[var(--text-sm)] font-medium leading-snug text-[var(--color-fg-inverted)]">
              {img.conversation_title}
            </p>
          ) : null}
          {date ? (
            <p className="mt-0.5 text-[var(--text-xs)] tabular-nums tracking-wide text-[var(--color-fg-inverted)] opacity-70">
              {date}
            </p>
          ) : null}
        </div>
      </button>
    </div>
  )
}
