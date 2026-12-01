import { describe, expect, it } from 'vitest'
import { encodeQr, qrPath } from '@/lib/qr-code'

// Byte-mode capacities from the ISO/IEC 18004 capacity table.
const CAPACITY: Record<number, Record<'L' | 'M' | 'Q' | 'H', number>> = {
  1: { L: 17, M: 14, Q: 11, H: 7 },
  2: { L: 32, M: 26, Q: 20, H: 14 },
  5: { L: 106, M: 84, Q: 60, H: 44 },
  7: { L: 154, M: 122, Q: 86, H: 64 },
  10: { L: 271, M: 213, Q: 151, H: 119 },
}

function bchRemainder(value: number, generator: number, degree: number): number {
  let v = value
  for (let i = 31 - Math.clz32(v); i >= degree; i--) if ((v >>> i) & 1) v ^= generator << (i - degree)
  return v
}

describe('local QR encoder', () => {
  it('picks the smallest version that holds the payload', () => {
    for (const [version, levels] of Object.entries(CAPACITY)) {
      for (const [level, capacity] of Object.entries(levels) as Array<['L' | 'M' | 'Q' | 'H', number]>) {
        expect(encodeQr('a'.repeat(capacity), level).version).toBe(Number(version))
        expect(encodeQr('a'.repeat(capacity + 1), level).version).toBe(Number(version) + 1)
      }
    }
  })

  it('draws finder patterns, timing lines and a valid format word', () => {
    const qr = encodeQr('otpauth://totp/Aivory:user%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Aivory')
    const m = qr.modules
    expect(qr.size).toBe(qr.version * 4 + 17)
    // Top-left finder: dark ring, light ring, dark 3×3 core.
    expect([0, 1, 2, 3, 4, 5, 6].map((x) => m[0][x])).toEqual(Array(7).fill(true))
    expect([1, 2, 3, 4, 5].map((x) => m[1][x])).toEqual([false, false, false, false, false])
    expect(m[3][3]).toBe(true)
    for (let i = 8; i < qr.size - 8; i++) expect(m[6][i]).toBe(i % 2 === 0)
    expect(m[qr.size - 8][8]).toBe(true)

    const positions: Array<[number, number]> = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]]
    const format = positions.reduce((bits, [x, y], i) => bits | (Number(m[y][x]) << i), 0) ^ 0x5412
    expect(bchRemainder(format, 0x537, 10)).toBe(0)
    expect(format >>> 13).toBe(0) // level M
    expect((format >>> 10) & 7).toBe(qr.mask)
  })

  it('handles UTF-8 text and rejects payloads beyond version 40', () => {
    // 15 UTF-8 bytes: one more than version 1-M holds.
    expect(encodeQr('你好，Aivory').version).toBe(2)
    expect(encodeQr('你好').version).toBe(1)
    expect(() => encodeQr('a'.repeat(2332), 'M')).toThrow(RangeError)
  })

  it('emits one square per dark module inside the quiet zone', () => {
    const qr = encodeQr('A', 'L', 0)
    const dark = qr.modules.flat().filter(Boolean).length
    expect(qrPath(qr).match(/M/g)).toHaveLength(dark)
    expect(qrPath(qr)).toMatch(/^M4 4h1v1h-1z/)
  })
})
