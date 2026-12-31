import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getUploadLimits } from '@/lib/upload-policy'

const { api } = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('@/api/client', () => ({ api }))

const mib = 1024 * 1024

describe('getUploadLimits', () => {
  beforeEach(() => {
    api.mockReset()
  })

  it('shares a pending request, then refreshes both file and recording limits on the next selection', async () => {
    const first = { max_file_bytes: 50 * mib, max_recording_bytes: 50 * mib }
    const next = { max_file_bytes: 500 * mib, max_recording_bytes: 500 * mib }
    api.mockResolvedValueOnce(first).mockResolvedValueOnce(next)

    const pending = getUploadLimits()
    expect(getUploadLimits()).toBe(pending)
    await expect(pending).resolves.toMatchObject(first)
    await expect(getUploadLimits()).resolves.toMatchObject(next)
    expect(api).toHaveBeenCalledTimes(2)
    expect(api).toHaveBeenCalledWith('/me/upload-policy')
  })

  it('defers file validation to the server on lookup failure and retries on the next selection', async () => {
    api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ max_file_bytes: 500 * mib })
    const fallback = await getUploadLimits()
    expect(fallback.max_image_bytes).toBe(5 * mib)
    expect(fallback.max_file_bytes).toBeUndefined()
    expect(fallback.max_recording_bytes).toBeUndefined()
    await expect(getUploadLimits()).resolves.toMatchObject({ max_file_bytes: 500 * mib })
  })
})
