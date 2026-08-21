/**
 * Generates resources/icon.png without an image dependency.
 *
 * Draws a rounded-square badge with a microphone glyph, supersampled 3x for
 * smooth edges, then emits a 24-bit-plus-alpha PNG by hand.
 */
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SIZE = 256
const SS = 3 // supersampling factor
const W = SIZE * SS

const BG_TOP = [0x1a, 0x1c, 0x2e]
const BG_BOTTOM = [0x0b, 0x0b, 0x0f]
const ACCENT = [0x8b, 0x95, 0xff]
const GLYPH = [0xf2, 0xf3, 0xff]

const clamp01 = (v) => Math.max(0, Math.min(1, v))

/** Signed distance to a rounded rectangle centred on the canvas. */
function roundedRectSdf(x, y, halfW, halfH, radius) {
  const dx = Math.abs(x) - (halfW - radius)
  const dy = Math.abs(y) - (halfH - radius)
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0))
  return outside + Math.min(Math.max(dx, dy), 0) - radius
}

/** Signed distance to a capsule between (x1,y1) and (x2,y2). */
function capsuleSdf(px, py, x1, y1, x2, y2, radius) {
  const ax = px - x1
  const ay = py - y1
  const bx = x2 - x1
  const by = y2 - y1
  const t = clamp01((ax * bx + ay * by) / (bx * bx + by * by))
  return Math.hypot(ax - bx * t, ay - by * t) - radius
}

/** Signed distance to the outline of a circle of the given radius. */
function ringSdf(px, py, radius, thickness) {
  return Math.abs(Math.hypot(px, py) - radius) - thickness
}

function mix(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t)
  ]
}

function over(dst, src, alpha) {
  return [
    Math.round(dst[0] * (1 - alpha) + src[0] * alpha),
    Math.round(dst[1] * (1 - alpha) + src[1] * alpha),
    Math.round(dst[2] * (1 - alpha) + src[2] * alpha)
  ]
}

// --- render at supersampled resolution ------------------------------------
const hi = new Float64Array(W * W * 4)

const half = W / 2
const badgeHalf = W * 0.46
const badgeRadius = W * 0.22

for (let py = 0; py < W; py += 1) {
  for (let px = 0; px < W; px += 1) {
    const x = px - half + 0.5
    const y = py - half + 0.5

    const badge = roundedRectSdf(x, y, badgeHalf, badgeHalf, badgeRadius)
    // 1px-equivalent antialiasing band at this resolution.
    const badgeAlpha = clamp01(0.5 - badge / (1.5 * SS))
    if (badgeAlpha <= 0) continue

    let color = mix(BG_TOP, BG_BOTTOM, clamp01((y + badgeHalf) / (2 * badgeHalf)))

    // Microphone capsule.
    const capsule = capsuleSdf(x, y, 0, -W * 0.20, 0, W * 0.02, W * 0.105)
    const capsuleAlpha = clamp01(0.5 - capsule / (1.5 * SS))
    color = over(color, GLYPH, capsuleAlpha)

    // Cradle: lower half of a ring, plus the stem and the base.
    const ring = ringSdf(x, y, W * 0.20, W * 0.026)
    const lowerHalf = y > -W * 0.01 ? 1 : 0
    const cradleAlpha = clamp01(0.5 - ring / (1.5 * SS)) * lowerHalf
    const stem = capsuleSdf(x, y, 0, W * 0.20, 0, W * 0.29, W * 0.026)
    const stemAlpha = clamp01(0.5 - stem / (1.5 * SS))
    const base = capsuleSdf(x, y, -W * 0.085, W * 0.30, W * 0.085, W * 0.30, W * 0.026)
    const baseAlpha = clamp01(0.5 - base / (1.5 * SS))
    const accentAlpha = Math.max(cradleAlpha, stemAlpha, baseAlpha)
    color = over(color, ACCENT, accentAlpha)

    const index = (py * W + px) * 4
    hi[index] = color[0]
    hi[index + 1] = color[1]
    hi[index + 2] = color[2]
    hi[index + 3] = badgeAlpha * 255
  }
}

// --- downsample to the final size -----------------------------------------
const out = Buffer.alloc(SIZE * SIZE * 4)
for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    let r = 0
    let g = 0
    let b = 0
    let a = 0
    for (let sy = 0; sy < SS; sy += 1) {
      for (let sx = 0; sx < SS; sx += 1) {
        const i = ((y * SS + sy) * W + (x * SS + sx)) * 4
        const alpha = hi[i + 3] / 255
        r += hi[i] * alpha
        g += hi[i + 1] * alpha
        b += hi[i + 2] * alpha
        a += alpha
      }
    }
    const samples = SS * SS
    const o = (y * SIZE + x) * 4
    if (a > 0) {
      out[o] = Math.round(r / a)
      out[o + 1] = Math.round(g / a)
      out[o + 2] = Math.round(b / a)
    }
    out[o + 3] = Math.round((a / samples) * 255)
  }
}

// --- encode PNG -----------------------------------------------------------
function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body) >>> 0, 0)
  return Buffer.concat([length, body, crc])
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let c = -1
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  }
  return c ^ -1
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // colour type: RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1))
for (let y = 0; y < SIZE; y += 1) {
  raw[y * (SIZE * 4 + 1)] = 0 // filter: none
  out.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4)
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])

const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'icon.png')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, png)
console.log(`wrote ${target} (${png.length} bytes, ${SIZE}x${SIZE})`)
