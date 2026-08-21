import { appendFile } from 'node:fs/promises'
import { scoped } from '../logger'
import { paths } from '../paths'

const log = scoped('capture')

/**
 * Batch RMS above this counts as audible speech. Matches the silence
 * tracker's SPEECH_RMS_MIN so "first audible frame" and "speech started"
 * agree with each other; the renderer already computes this RMS for the level
 * meter, so the probe costs no extra pass over samples.
 */
export const AUDIBLE_RMS_FLOOR = 0.012

export interface CaptureLatencySample {
  /** ISO timestamp of the arming transition. */
  at: string
  sessionId: string
  trigger: 'push-to-talk' | 'toggle'
  /** arming -> renderer capture graph wired (getUserMedia resolved, worklet connected). */
  streamReadyMs: number | null
  /** arming -> first PCM batch received by the main process. */
  firstChunkMs: number | null
  /** arming -> first batch whose RMS crossed the audible floor. */
  firstAudibleMs: number | null
  durationMs: number
}

/**
 * Appends one JSON line per dictation session, so p50/p95 accumulate from
 * normal use (`npm run latency:report` reads them back). Fire-and-forget by
 * design: instrumentation must never delay or fail a session.
 */
export function recordCaptureLatency(sample: CaptureLatencySample): void {
  log.info(
    `session ${sample.sessionId}: stream-ready +${sample.streamReadyMs ?? '?'}ms, ` +
      `first-chunk +${sample.firstChunkMs ?? '?'}ms, ` +
      `first-audible +${sample.firstAudibleMs ?? '?'}ms`
  )
  appendFile(paths.captureLatencyFile, `${JSON.stringify(sample)}\n`).catch((err) => {
    log.warn('failed to append capture latency sample:', err)
  })
}
