import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiUpload: vi.fn(),
  removeFile: vi.fn(),
  prepare: vi.fn(async (file: File) => file),
}))
vi.mock('@/api/client', () => ({ apiUpload: mocks.apiUpload, api: vi.fn(async () => ({ max_image_bytes: 4 << 20 })) }))
vi.mock('@/api/endpoints', () => ({ conversationsApi: { removeFile: mocks.removeFile } }))
vi.mock('@/lib/image-upload', () => ({
  IMAGE_UPLOAD_PASSTHROUGH_BYTES: 3 << 20,
  IMAGE_UPLOAD_TARGET_BYTES: (3 << 20) - (64 << 10),
  prepareImageForUpload: mocks.prepare,
}))

import { createMessageEditImageUploader } from '@/lib/message-edit-images'

describe('message edit picture uploads', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uploads a picture as an unsent draft of the conversation', async () => {
    mocks.apiUpload.mockResolvedValueOnce({ id: 'f_1', url: '/api/files/f_1', filename: 'shot.png', size_bytes: 42 })
    const file = new File(['png'], 'shot.png', { type: 'image/png' })

    const attachment = await createMessageEditImageUploader('c 1').upload(file, 'm_edited')

    const [path, form] = mocks.apiUpload.mock.calls[0] as [string, FormData]
    const query = new URLSearchParams(path.split('?')[1])
    expect(path.startsWith('/files?')).toBe(true)
    expect(Object.fromEntries(query)).toEqual({ conversation_id: 'c 1', draft: '1', branch_message_id: 'm_edited' })
    expect(form.get('file')).toBe(file)
    expect(mocks.prepare).toHaveBeenCalledWith(file, expect.objectContaining({ passthroughBytes: 3 << 20 }))
    expect(attachment).toEqual({ id: 'f_1', name: 'shot.png', kind: 'image', size: 42, previewUrl: '/api/files/f_1' })
  })

  it('deletes each discarded picture and ignores failures', () => {
    mocks.removeFile.mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce({ ok: true })
    createMessageEditImageUploader('c1').discard(['f_a', 'f_b'])
    expect(mocks.removeFile.mock.calls).toEqual([['c1', 'f_a'], ['c1', 'f_b']])
  })
})
