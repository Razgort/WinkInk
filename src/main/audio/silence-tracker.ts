import { AUDIO_SAMPLE_RATE } from '@shared/ipc'

export interface QuietRun {
  startSample: number
  endSample: number
}

const FRAME_MS = 32
/**
 * The speech threshold floats on a slow-rising noise-floor estimate so a noisy
 * room raises it, but it never sinks below the close-mic constant shared with
 * capture-metrics' AUDIBLE_RMS_FLOOR, and never rises past a ceiling that
 * would swallow quiet speech.
 */
const SPEECH_RMS_MIN = 0.012
const SPEECH_RMS_MAX = 0.05
const FLOOR_RISE_PER_FRAME = 0.0004

function samplesFor(ms: number): number {
  return Math.max(1, Math.round((ms / 1000) * AUDIO_SAMPLE_RATE))
}

function rms(frame: Float32Array): number {
  if (frame.length === 0) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) {
    const x = frame[i] ?? 0
    sum += x * x
  }
  return Math.sqrt(sum / frame.length)
}

/**
 * Records where the pauses are while the user speaks, so the live transcriber
 * can cut its window in the middle of a real silence — the one place a cut
 * cannot split a word. Silero VAD still runs per request on whisper-server;
 * this only has to notice pauses and the absence of trailing speech.
 */
export class SilenceTracker {
  private readonly frame = samplesFor(FRAME_MS)
  private readonly minSilence: number
  private pending = new Float32Array(0)
  private frameLevels: number[] = []
  private runs: QuietRun[] = []
  private openRunStart: number | null = null
  private openRunQuiet = 0
  private noiseFloor = 0.003
  private processedSamples = 0

  /** End of the last frame that crossed the speech threshold. */
  lastAudibleSample = 0

  constructor(minSilenceMs: number) {
    this.minSilence = samplesFor(minSilenceMs)
  }

  push(chunk: Float32Array): void {
    if (chunk.length === 0) return
    const joined = new Float32Array(this.pending.length + chunk.length)
    joined.set(this.pending)
    joined.set(chunk, this.pending.length)

    let offset = 0
    while (offset + this.frame <= joined.length) {
      const level = rms(joined.subarray(offset, offset + this.frame))
      offset += this.frame
      const frameStart = this.processedSamples
      this.processedSamples += this.frame
      this.frameLevels.push(level)

      this.noiseFloor = Math.min(level, this.noiseFloor + FLOOR_RISE_PER_FRAME)
      const speech = Math.min(SPEECH_RMS_MAX, Math.max(SPEECH_RMS_MIN, this.noiseFloor * 3.5))
      const quiet = speech / 2

      if (level >= speech) {
        this.lastAudibleSample = this.processedSamples
        if (this.openRunStart !== null && this.openRunQuiet >= this.minSilence) {
          this.runs.push({ startSample: this.openRunStart, endSample: frameStart })
        }
        this.openRunStart = null
        this.openRunQuiet = 0
      } else if (level < quiet) {
        if (this.openRunStart === null) this.openRunStart = frameStart
        this.openRunQuiet += this.frame
      }
      // Levels between the two thresholds extend the current state either way.
    }
    this.pending = new Float32Array(joined.subarray(offset))
  }

  /**
   * Latest pause whose midpoint sits at or after `afterSample`. The still-open
   * run counts once it has accumulated enough quiet, so a user who just went
   * silent offers a boundary immediately.
   */
  latestQuietRun(afterSample: number): QuietRun | null {
    if (this.openRunStart !== null && this.openRunQuiet >= this.minSilence) {
      const open = { startSample: this.openRunStart, endSample: this.processedSamples }
      if ((open.startSample + open.endSample) / 2 >= afterSample) return open
    }
    for (let i = this.runs.length - 1; i >= 0; i--) {
      const run = this.runs[i]
      if (run && (run.startSample + run.endSample) / 2 >= afterSample) return run
    }
    return null
  }

  /** True when nothing audible arrived after `sample`. */
  quietSince(sample: number): boolean {
    return this.lastAudibleSample <= sample
  }

  /** Quietest frame in [fromSample, toSample] — the forced-cut fallback. */
  quietestPoint(fromSample: number, toSample: number): number {
    const first = Math.max(0, Math.floor(fromSample / this.frame))
    const last = Math.min(this.frameLevels.length - 1, Math.floor(toSample / this.frame))
    let best = first
    let bestLevel = Number.POSITIVE_INFINITY
    for (let i = first; i <= last; i++) {
      const level = this.frameLevels[i] ?? Number.POSITIVE_INFINITY
      if (level < bestLevel) {
        bestLevel = level
        best = i
      }
    }
    return best * this.frame + Math.floor(this.frame / 2)
  }
}
