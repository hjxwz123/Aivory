import { withCaptureAbort } from './conversation-capture'

const STRIP_HEIGHT = 1024
const pngSignature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) {
    value = (value & 1) ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  }
  return value
})

/** PNG stores the length and CRC-32 of each chunk in network byte order. */
function pngChunk(type: 'IHDR' | 'IDAT' | 'IEND', data: Uint8Array) {
  const chunk = new Uint8Array(data.length + 12)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length)
  chunk.set(new TextEncoder().encode(type), 4)
  chunk.set(data, 8)
  let crc = 0xffffffff
  for (let i = 4; i < chunk.length - 4; i++) {
    crc = crcTable[(crc ^ chunk[i]) & 255] ^ (crc >>> 8)
  }
  view.setUint32(chunk.length - 4, crc ^ 0xffffffff)
  return chunk
}

/** Rasterize the same SVG layout in strips, feeding one continuous PNG data stream. */
export async function renderLongPNG(svg: string, { width, height }: { width: number; height: number }, signal?: AbortSignal): Promise<Blob> {
  const image = new Image()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = STRIP_HEIGHT
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('could not create image canvas')
  try {
    image.src = svg
    await withCaptureAbort(image.decode(), signal)
    const header = new Uint8Array(13)
    const size = new DataView(header.buffer)
    size.setUint32(0, width)
    size.setUint32(4, height)
    header[8] = 8 // 8 bits per channel
    header[9] = 6 // RGBA
    const chunks: BlobPart[] = [pngSignature, pngChunk('IHDR', header)]
    const stride = width * 4
    let top = 0
    const scanlines = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        signal?.throwIfAborted()
        const rows = Math.min(STRIP_HEIGHT, height - top)
        context.clearRect(0, 0, width, rows)
        context.drawImage(image, 0, top, width, rows, 0, 0, width, rows)
        const pixels = context.getImageData(0, 0, width, rows).data
        // Each PNG scanline starts with a zero byte for the "None" filter.
        const strip = new Uint8Array((stride + 1) * rows)
        for (let row = 0; row < rows; row++) {
          strip.set(pixels.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1)
        }
        controller.enqueue(strip)
        top += rows
        if (top === height) controller.close()
      },
    })
    await scanlines.pipeThrough(new CompressionStream('deflate')).pipeTo(new WritableStream({
      write(bytes) { chunks.push(pngChunk('IDAT', bytes)) },
    }), { signal })
    chunks.push(pngChunk('IEND', new Uint8Array()))
    return new Blob(chunks, { type: 'image/png' })
  } finally {
    image.removeAttribute('src')
    canvas.height = 0
  }
}
