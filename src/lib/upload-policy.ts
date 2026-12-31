import { api } from '@/api/client'
import { IMAGE_UPLOAD_PASSTHROUGH_BYTES, IMAGE_UPLOAD_TARGET_BYTES } from '@/lib/image-upload'

export interface UploadLimits {
  recording_enabled?: boolean
  max_recording_minutes?: number
  max_recording_bytes?: number
  max_image_bytes: number
  max_file_bytes?: number
}

// Share simultaneous lookups only. A later selection must pick up admin
// changes without reloading the page. If the lookup fails, keep an image
// compression target and let /files enforce the actual file size limit.
const DEFAULT_IMAGE_BYTES = 5 * 1024 * 1024
let inFlight: Promise<UploadLimits> | undefined

export function getUploadLimits(): Promise<UploadLimits> {
  if (!inFlight) {
    inFlight = api<Partial<UploadLimits>>('/me/upload-policy')
      .then((p) => ({
        recording_enabled: p.recording_enabled,
        max_recording_bytes: p.max_recording_bytes,
        max_recording_minutes: p.max_recording_minutes,
        max_image_bytes: p.max_image_bytes ?? DEFAULT_IMAGE_BYTES,
        max_file_bytes: p.max_file_bytes,
      }))
      .catch(() => ({ max_image_bytes: DEFAULT_IMAGE_BYTES }))
      .finally(() => { inFlight = undefined })
  }
  return inFlight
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
