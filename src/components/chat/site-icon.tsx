import { useState } from 'react'
import { cn } from '@/lib/utils'
import { markSiteIconMissing, siteFaviconURL, siteIconMissing, siteMonogram, siteName } from '@/lib/site-icon'
import { ResilientImage } from './resilient-image'

/** A source's favicon, falling back to a tinted letter. */
export function SiteIcon({ url, domain, size = 16, className }: { url?: string; domain?: string; size?: number; className?: string }) {
  const icon = siteFaviconURL(url)
  const [failed, setFailed] = useState(() => !icon || siteIconMissing(icon))
  const { letter, hue } = siteMonogram(siteName(url, domain))
  return (
    <span
      aria-hidden
      data-site-icon={failed ? 'letter' : 'image'}
      className={cn('inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--color-surface)] font-semibold leading-none', className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(8, Math.round(size * 0.56)),
        ...(failed ? { background: `oklch(62% 0.11 ${hue} / .18)`, color: `oklch(48% 0.12 ${hue})` } : null),
      }}
    >
      {failed || !icon ? letter : (
        <ResilientImage
          key={icon}
          src={icon}
          alt=""
          width={size}
          height={size}
          className="h-full w-full object-contain"
          onFailed={() => { markSiteIconMissing(icon); setFailed(true) }}
        />
      )}
    </span>
  )
}
