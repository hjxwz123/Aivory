import { api } from '@/api/client'
import { IMAGE_UPLOAD_PASSTHROUGH_BYTES, IMAGE_UPLOAD_TARGET_BYTES } from '@/lib/image-upload'

export interface UploadLimits {
  max_image_bytes: number
  max_file_bytes: number
}

// §4.6-A upload size caps. The /api/files handler is authoritative; the image
// limit is used as a compression target instead of a client-side rejection.
// Non-image files still use the admin-configured hard pre-check. The policy is
// cached for the page so attaching never pays repeated round trips.
const DEFAULT_UPLOAD_LIMITS: UploadLimits = { max_image_bytes: 5 * 1024 * 1024, max_file_bytes: 50 * 1024 * 1024 }
let uploadLimitsCache: Promise<UploadLimits> | null = null

export function getUploadLimits(): Promise<UploadLimits> {
  if (!uploadLimitsCache) {
    uploadLimitsCache = api<{ max_image_bytes?: number; max_file_bytes?: number }>('/me/upload-policy')
      .then((p) => ({
        max_image_bytes: p.max_image_bytes ?? DEFAULT_UPLOAD_LIMITS.max_image_bytes,
        max_file_bytes: p.max_file_bytes ?? DEFAULT_UPLOAD_LIMITS.max_file_bytes,
      }))
      .catch(() => DEFAULT_UPLOAD_LIMITS)
  }
  return uploadLimitsCache
}

/**
 * How prepareImageForUpload sizes a chat image. Compatible formats through
 * 3 MiB pass through byte for byte; larger images are compressed under both
 * the provider target and the admin cap, which stays authoritative when it is
 * stricter.
 */
export function imageUploadSizing(limits: UploadLimits): { passthroughBytes: number; targetBytes: number } {
  const headroom = Math.min(64 * 1024, Math.max(1, Math.floor(limits.max_image_bytes * 0.02)))
  return {
    passthroughBytes: Math.max(1, Math.min(IMAGE_UPLOAD_PASSTHROUGH_BYTES, limits.max_image_bytes)),
    targetBytes: Math.max(1, Math.min(IMAGE_UPLOAD_TARGET_BYTES, limits.max_image_bytes - headroom)),
  }
}
