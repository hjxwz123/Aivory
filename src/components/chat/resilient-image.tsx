import { useState, type ImgHTMLAttributes } from 'react'
import { imageCandidates } from '@/lib/image-proxy'

/**
 * A web image that tries each address in turn: the image itself, then the
 * server's copy when the direct request is refused (hotlink protection, Referer
 * or cross-origin rules), then the same for `fallbackSrc`. It reports a failure
 * only after every attempt. Remount with a new `key` to retry a new src.
 */
export function ResilientImage({ src, fallbackSrc, onFailed, onLoad, ...rest }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError'> & {
  src: string
  fallbackSrc?: string
  onFailed?: () => void
}) {
  const candidates = imageCandidates(src, fallbackSrc)
  const [attempt, setAttempt] = useState(0)
  const current = candidates[attempt]
  if (!current) return null
  return (
    <img
      {...rest}
      src={current.url}
      referrerPolicy="no-referrer"
      loading={rest.loading ?? 'lazy'}
      decoding={rest.decoding ?? 'async'}
      data-image-source={current.via}
      onLoad={onLoad}
      onError={() => {
        if (attempt + 1 < candidates.length) setAttempt(attempt + 1)
        else {
          setAttempt(candidates.length)
          onFailed?.()
        }
      }}
    />
  )
}
