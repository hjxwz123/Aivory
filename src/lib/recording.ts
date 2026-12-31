import type { TFunction } from 'i18next'
import type { ApiDocument } from '@/api/types'

export function isRecordingFile(name: string) {
  return /\.(mp3|m4a|wav|aac|ogg|oga|opus|flac|webm|amr|wma|aiff|aif)$/i.test(name)
}

const recordingErrors: Record<string, string> = {
  recording_cancelled: 'cancelled',
  recording_failed: 'failed',
  recording_timeout: 'timeout',
  recording_empty: 'empty',
  recording_quota: 'quota',
  recording_insufficient_credits: 'insufficientCredits',
  recording_permission: 'permission',
  recording_unavailable: 'unavailable',
  recording_invalid: 'invalidFile',
}

export function recordingError(t: TFunction, error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const minutes = message.match(/recording_too_long:(\d+)/)?.[1]
  if (minutes) return t('chat:recording.tooLong', { minutes })
  const key = recordingErrors[message]
  return key ? t(`chat:recording.${key}`) : undefined
}

export function recordingStatus(t: TFunction, status?: ApiDocument['status'], error?: string) {
  switch (status) {
    case 'ready': return t('chat:recording.ready')
    case 'transcribing': return t('chat:recording.transcribing')
    case 'failed': return recordingError(t, error) ?? t('chat:recording.failed')
    default: return t('chat:composer.indexing')
  }
}

// Metadata is only a fast preflight. Unsupported codecs, slow reads and
// inaccurate headers are handled by the server's sample-count check.
export function recordingDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const audio = new Audio()
    const url = URL.createObjectURL(file)
    const finish = () => {
      clearTimeout(timer)
      const seconds = audio.duration
      audio.onerror = audio.onloadedmetadata = null
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(Number.isFinite(seconds) ? seconds : 0)
    }
    const timer = setTimeout(finish, 2500)
    audio.onerror = audio.onloadedmetadata = finish
    audio.preload = 'metadata'
    audio.src = url
  })
}
