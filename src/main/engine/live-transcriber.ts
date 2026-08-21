import { scoped } from '../logger'
import { peakAmplitude } from '../audio/wav'
import { SilenceTracker } from '../audio/silence-tracker'
import { previousSegmentTail } from '../postprocess/text-pipeline'
import { AUDIO_SAMPLE_RATE } from '@shared/ipc'
import type { RecordingBuffer } from '../audio/recording-buffer'

const log = scoped('live')

export interface LiveWindowOptions {
  minSilenceMs: number
  minSpanMs: number
  maxWindowMs: number
  previewMinNewMs: number
}

/** One window decode: the pipeline supplies warm-up, prompt and params. */
export type WindowTranscribe = (
  samples: Float32Array,
  carry: string,
  signal: AbortSignal
) => Promise<string>

export interface FinalizeResult {
  text: string
  spans: number
  /** The release tail reused a preview decode that already covered it. */
  reusedPreview: boolean
}

/** Below this peak a window is treated as silence and never sent to whisper. */
const SILENT_PEAK = 0.005
/** The preview waits for this much audible speech before its first decode. */
const MIN_PREVIEW_WINDOW_MS = 1_000
/** Trailing audio the tail may skip when reusing a preview: must be quiet. */
const REUSE_SLACK_MS = 1_500

function samplesFor(ms: number): number {
  return Math.max(1, Math.round((ms / 1000) * AUDIO_SAMPLE_RATE))
}

/**
 * Live transcription over a sliding window instead of fire-and-forget
 * pause-cut segments. Two kinds of decode share one whisper-server queue:
 *
 * - **Preview** decodes re-run the whole open window as speech arrives. Each
 *   one sees the full audio context of the window, so the displayed text can
 *   revise itself — it is never pasted, only shown.
 * - **Span** decodes are authoritative. When the open window outgrows
 *   `maxWindowMs`, the latest pause of `minSilenceMs` becomes a boundary: the
 *   audio before it is decoded once, permanently, and the window advances.
 *   Cuts land mid-silence, so no word is ever split; the previous span's tail
 *   rides along as prompt carry for textual continuity.
 *
 * On release only the open window remains. If the freshest preview already
 * covers every audible sample — the common case, since people pause before
 * releasing the key — it *is* the tail and the paste is immediate; otherwise
 * one last window decode runs. A dictation shorter than `maxWindowMs` is
 * therefore pasted from a genuine single-shot of the full buffer.
 */
export class LiveTranscriber {
  private readonly tracker: SilenceTracker
  private readonly minSpan: number
  private readonly maxWindow: number
  private readonly previewMinNew: number

  private spans: string[] = []
  private windowStart = 0
  private hypothesis = ''
  private hypothesisFrom = -1
  private hypothesisTo = 0
  private previewAbort: AbortController | null = null
  private previewSnapshotFrom = -1
  private previewSnapshotTo = -1
  private activeKind: 'preview' | 'span' | null = null
  private pumping: Promise<void> = Promise.resolve()
  private stopped = false

  failed = false

  constructor(
    private readonly buffer: RecordingBuffer,
    private readonly signal: AbortSignal,
    private readonly transcribe: WindowTranscribe,
    private readonly onUpdate: () => void,
    opts: LiveWindowOptions
  ) {
    this.tracker = new SilenceTracker(opts.minSilenceMs)
    this.minSpan = samplesFor(opts.minSpanMs)
    this.maxWindow = samplesFor(opts.maxWindowMs)
    this.previewMinNew = samplesFor(opts.previewMinNewMs)
  }

  /** Finalized spans plus the volatile preview, for the mini recorder. */
  get displayText(): string {
    return [...this.spans, this.hypothesis].filter(Boolean).join(' ')
  }

  get spanCount(): number {
    return this.spans.length
  }

  push(chunk: Float32Array): void {
    this.tracker.push(chunk)
    this.schedule()
  }

  private schedule(): void {
    if (this.activeKind !== null || this.stopped || this.failed || this.signal.aborted) return
    const cut = this.dueCut()
    if (cut !== null) {
      this.activeKind = 'span'
      this.pumping = this.finalizeSpan(cut).finally(() => {
        this.activeKind = null
        this.schedule()
      })
      return
    }
    if (this.previewDue()) {
      this.activeKind = 'preview'
      this.pumping = this.preview().finally(() => {
        this.activeKind = null
        this.schedule()
      })
    }
  }

  /** Where the window should be cut right now, or null when it fits. */
  private dueCut(): number | null {
    const total = this.buffer.samples
    if (total - this.windowStart <= this.maxWindow) return null
    const run = this.tracker.latestQuietRun(this.windowStart + this.minSpan)
    if (run) return Math.round((run.startSample + run.endSample) / 2)
    // No usable pause yet: let the window keep growing up to twice the
    // ceiling, then cut at the quietest frame rather than never.
    if (total - this.windowStart > 2 * this.maxWindow) {
      return this.tracker.quietestPoint(this.windowStart + this.minSpan, total - this.minSpan)
    }
    return null
  }

  private previewDue(): boolean {
    const audible = this.tracker.lastAudibleSample
    if (audible <= Math.max(this.hypothesisTo, this.windowStart)) return false
    if (audible - this.windowStart < samplesFor(MIN_PREVIEW_WINDOW_MS)) return false
    return this.buffer.samples - Math.max(this.hypothesisTo, this.windowStart) >= this.previewMinNew
  }

  private carry(): string {
    return previousSegmentTail(this.spans)
  }

  private async finalizeSpan(cut: number): Promise<void> {
    const slice = this.buffer.slice(this.windowStart, cut)
    try {
      const text =
        peakAmplitude(slice) < SILENT_PEAK
          ? ''
          : await this.transcribe(slice, this.carry(), this.signal)
      if (this.signal.aborted) return
      if (text) this.spans.push(text)
      this.windowStart = cut
      this.hypothesis = ''
      this.hypothesisFrom = -1
      this.hypothesisTo = cut
      this.onUpdate()
    } catch (err) {
      if (this.signal.aborted) return
      this.fail(err)
    }
  }

  private async preview(): Promise<void> {
    const end = this.buffer.samples
    const slice = this.buffer.slice(this.windowStart, end)
    if (peakAmplitude(slice) < SILENT_PEAK) {
      this.hypothesisTo = end
      return
    }
    this.previewAbort = new AbortController()
    this.previewSnapshotFrom = this.windowStart
    this.previewSnapshotTo = end
    const signal = AbortSignal.any([this.signal, this.previewAbort.signal])
    try {
      const text = await this.transcribe(slice, this.carry(), signal)
      if (this.signal.aborted) return
      this.hypothesis = text
      this.hypothesisFrom = this.windowStart
      this.hypothesisTo = end
      this.onUpdate()
    } catch (err) {
      // An aborted preview is routine — release jumps the queue this way.
      if (signal.aborted) return
      this.fail(err)
    } finally {
      this.previewAbort = null
      this.previewSnapshotFrom = -1
      this.previewSnapshotTo = -1
    }
  }

  private fail(err: unknown): void {
    this.failed = true
    this.hypothesis = ''
    log.warn(`live decode failed, falling back to single-shot: ${String(err)}`)
    this.onUpdate()
  }

  /** A decode of [from → to] can stand in for the release tail. */
  private coversTail(from: number, to: number): boolean {
    return (
      from === this.windowStart &&
      this.tracker.quietSince(to) &&
      this.buffer.samples - to <= samplesFor(REUSE_SLACK_MS)
    )
  }

  /**
   * Called once recording has stopped and the buffer is complete. Returns the
   * final raw text, or null when live decoding failed and the caller should
   * single-shot the whole buffer instead.
   */
  async finalize(): Promise<FinalizeResult | null> {
    this.stopped = true

    // An in-flight preview that already covers everything audible is exactly
    // the tail decode we are about to issue — wait for it. Anything else in
    // flight is cancelled so the tail does not queue behind stale work.
    if (
      this.activeKind === 'preview' &&
      !this.coversTail(this.previewSnapshotFrom, this.previewSnapshotTo)
    ) {
      this.previewAbort?.abort()
    }
    await this.pumping.catch(() => undefined)

    // Replay faster than realtime (doctor) can leave several cuts pending.
    let cut = this.dueCut()
    while (cut !== null && !this.failed && !this.signal.aborted) {
      await this.finalizeSpan(cut)
      cut = this.dueCut()
    }
    if (this.failed || this.signal.aborted) return null

    const end = this.buffer.samples
    let tail: string
    let reusedPreview = false
    if (this.hypothesis && this.coversTail(this.hypothesisFrom, this.hypothesisTo)) {
      tail = this.hypothesis
      reusedPreview = true
    } else {
      const slice = this.buffer.slice(this.windowStart, end)
      try {
        tail =
          peakAmplitude(slice) < SILENT_PEAK
            ? ''
            : await this.transcribe(slice, this.carry(), this.signal)
      } catch (err) {
        if (!this.signal.aborted) this.fail(err)
        return null
      }
    }

    const parts = [...this.spans, tail].map((t) => t.trim()).filter(Boolean)
    return {
      text: parts.join(' '),
      spans: parts.length,
      reusedPreview
    }
  }

  /** Drains every due decode — replay/testing helper, not used live. */
  async idle(): Promise<void> {
    for (;;) {
      await this.pumping.catch(() => undefined)
      if (this.failed || this.signal.aborted || this.stopped) return
      if (this.activeKind === null) {
        this.schedule()
        if (this.activeKind === null) return
      }
    }
  }

  /** Stops scheduling and waits out any in-flight decode. */
  async dispose(): Promise<void> {
    this.stopped = true
    this.previewAbort?.abort()
    await this.pumping.catch(() => undefined)
  }
}
