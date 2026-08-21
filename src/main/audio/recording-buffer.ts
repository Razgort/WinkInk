import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { paths } from '../paths'
import { AUDIO_SAMPLE_RATE } from '@shared/ipc'
import { durationMs, encodeWav, peakAmplitude } from './wav'

/**
 * Accumulates the Float32 chunks the renderer captures, then flushes them to a
 * WAV file for the engine. Chunks are kept as-is and concatenated once at the
 * end, which avoids reallocating a growing buffer on every 4096-sample packet.
 */
export class RecordingBuffer {
  private chunks: Float32Array[] = []
  private sampleCount = 0

  readonly sessionId: string
  readonly startedAt = Date.now()

  constructor(sessionId: string) {
    this.sessionId = sessionId
  }

  append(chunk: Float32Array): void {
    if (chunk.length === 0) return
    this.chunks.push(chunk)
    this.sampleCount += chunk.length
  }

  get samples(): number {
    return this.sampleCount
  }

  get durationMs(): number {
    return durationMs(this.sampleCount, AUDIO_SAMPLE_RATE)
  }

  slice(startSample: number, endSample: number): Float32Array {
    const all = this.merge()
    const start = Math.max(0, Math.min(startSample, all.length))
    const end = Math.max(start, Math.min(endSample, all.length))
    return new Float32Array(all.subarray(start, end))
  }

  toWav(): Buffer {
    return encodeWav(this.merge())
  }

  /** True when the capture never rose above the noise floor. */
  isSilent(threshold = 0.005): boolean {
    return peakAmplitude(this.merge()) < threshold
  }

  private merge(): Float32Array {
    if (this.chunks.length === 1) return this.chunks[0] as Float32Array
    const merged = new Float32Array(this.sampleCount)
    let offset = 0
    for (const chunk of this.chunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    // Collapse to a single chunk so repeated calls stay cheap.
    this.chunks = [merged]
    return merged
  }

  /** Writes the WAV and returns its path. */
  async flushToWav(): Promise<string> {
    const target = join(paths.audio, `${this.sessionId}.wav`)
    await writeFile(target, encodeWav(this.merge()))
    return target
  }

  reset(): void {
    this.chunks = []
    this.sampleCount = 0
  }
}
