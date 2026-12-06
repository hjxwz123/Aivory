import { useTranslation } from 'react-i18next'
import type { Citation } from '@/types/chat'
import { safeSearchImageUrl, searchResultImages } from '@/lib/citations'
import { ImageMosaic } from './image-gallery'

/**
 * Pictures found by web search, shown above the answer as a mosaic. Each tile
 * names its source site; the viewer shows the full image with a link to the
 * page. Pictures that cannot load are dropped silently.
 */
export function SearchImages({ citations }: { citations: Citation[] }) {
  const { t } = useTranslation('chat')
  const images = searchResultImages(citations)
  if (!images.length) return null
  return (
    <ImageMosaic
      data-image-search-gallery
      className="mb-4 max-w-[40rem]"
      label={t('sources.images')}
      images={images.map(({ citation, original, thumbnail }) => ({
        key: original,
        src: thumbnail,
        full: original,
        alt: citation.title,
        caption: citation.title,
        href: safeSearchImageUrl(citation.url),
        showSite: true,
      }))}
    />
  )
}
