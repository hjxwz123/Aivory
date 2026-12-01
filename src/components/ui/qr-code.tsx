import { useMemo } from 'react'
import { encodeQr, qrPath, type QrErrorCorrection } from '@/lib/qr-code'
import { cn } from '@/lib/utils'

interface QrCodeProps {
  value: string
  /** Rendered edge length in CSS pixels. */
  size?: number
  errorCorrection?: QrErrorCorrection
  label: string
  className?: string
}

/**
 * QR code drawn locally as SVG. Scanners need dark modules on a light field,
 * so the code keeps a white quiet zone in both themes.
 */
export function QrCode({ value, size = 200, errorCorrection = 'M', label, className }: QrCodeProps) {
  const qr = useMemo(() => {
    try {
      return encodeQr(value, errorCorrection)
    } catch {
      return null
    }
  }, [value, errorCorrection])
  if (!qr) return null
  const margin = 4
  const extent = qr.size + margin * 2
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${extent} ${extent}`}
      shapeRendering="crispEdges"
      className={cn('block rounded-[10px] bg-white', className)}
    >
      <rect width={extent} height={extent} fill="#fff" />
      <path d={qrPath(qr, margin)} fill="#000" />
    </svg>
  )
}
