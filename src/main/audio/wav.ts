import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE } from '@shared/ipc'

/**
 * Encodes Float32 PCM in [-1, 1] as a 16-bit little-endian mono WAV.
 * whisper.cpp expects exactly 16 kHz signed 16-bit PCM, so this is the one
 * format the whole pipeline speaks.
 */
export function encodeWav(
  samples: Float32Array,
  sampleRate = AUDIO_SAMPLE_RATE,
  channels = AUDIO_CHANNELS
): Buffer {
  const bytesPerSample = 2
  const dataBytes = samples.length * bytesPerSample
  const buffer = Buffer.allocUnsafe(44 + dataBytes)

  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8, 'ascii')

  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16) // fmt chunk size
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28) // byte rate
  buffer.writeUInt16LE(channels * bytesPerSample, 32) // block align
  buffer.writeUInt16LE(8 * bytesPerSample, 34) // bits per sample

  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataBytes, 40)

  let offset = 44
  for (let i = 0; i < samples.length; i += 1) {
    // Clamp before scaling: values slightly outside [-1, 1] would wrap around.
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0))
    buffer.writeInt16LE(Math.round(sample * 32767), offset)
    offset += bytesPerSample
  }

  return buffer
}

/**
 * Inverse of encodeWav. Rejects anything that is not 16 kHz mono s16le, because
 * whisper.cpp and the capture graph share that one contract.
 */
export function decodeWav(buf: Buffer, sampleRate = AUDIO_SAMPLE_RATE): Float32Array {
  if (buf.length < 44) throw new Error('WAV too short')
  let offset = 12
  let rate = 0
  let channels = 0
  let bits = 0
  let dataOffset = -1
  let dataBytes = 0
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'fmt ') {
      channels = buf.readUInt16LE(offset + 10)
      rate = buf.readUInt32LE(offset + 12)
      bits = buf.readUInt16LE(offset + 22)
    } else if (chunk === 'data') {
      dataOffset = offset + 8
      dataBytes = size
      break
    }
    offset += 8 + size + (size % 2)
  }
  if (dataOffset < 0) throw new Error('WAV has no data chunk')
  if (rate !== sampleRate || channels !== 1 || bits !== 16) {
    throw new Error(
      `WAV must be ${sampleRate} Hz mono s16le, got ${rate} Hz ${channels} ch ${bits} bit`
    )
  }
  const count = Math.floor(dataBytes / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    samples[i] = buf.readInt16LE(dataOffset + i * 2) / 32768
  }
  return samples
}

/** Duration in milliseconds of a Float32 mono buffer at the given rate. */
export function durationMs(sampleCount: number, sampleRate = AUDIO_SAMPLE_RATE): number {
  return Math.round((sampleCount / sampleRate) * 1000)
}

/** Peak amplitude, used to reject sessions that captured nothing but silence. */
export function peakAmplitude(samples: Float32Array): number {
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.abs(samples[i] ?? 0)
    if (value > peak) peak = value
  }
  return peak
}
