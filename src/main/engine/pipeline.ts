import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { scoped } from '../logger'
import { paths } from '../paths'
import { settingsStore } from '../settings/store'
import { RecordingBuffer } from '../audio/recording-buffer'
import { AUDIBLE_RMS_FLOOR, recordCaptureLatency } from '../audio/capture-metrics'
import { encodeWav } from '../audio/wav'
import { captureContext, type RecordingContext } from '../context/recording-context'
import { deliverText } from '../delivery/cursor-paster'
import { processTranscript, buildInitialPrompt } from '../postprocess/text-pipeline'
import { LiveTranscriber } from './live-transcriber'
import { insertTranscription } from '../db/history-repo'
import { modelManager } from './sidecar/model-manager'
import { whisperRuntime } from './sidecar/whisper-runtime'
import { WhisperServerEngine, decodeParamsFrom } from './engines/whisper-server-engine'
import { TranscriptionError } from './transcription-engine'
import type { ToastMessage } from '@shared/ipc'
import type { PipelineStatus, RecordingState, Settings } from '@shared/types'

type ToastKind = ToastMessage['kind']

const log = scoped('pipeline')

type SessionTrigger = 'push-to-talk' | 'toggle'

/**
 * Capture latency probes (quality-roadmap P4.1). All deltas are relative to
 * the arming transition, which for push-to-talk sits `pushToTalkHoldMs` after
 * the physical key-down — the hook callback itself must stay allocation-free,
 * so the stamp is taken here, not in the hook.
 */
interface SessionTiming {
  armedAt: number
  streamReadyMs: number | null
  firstChunkMs: number | null
  firstAudibleMs: number | null
}

interface Session {
  id: string
  buffer: RecordingBuffer
  context: RecordingContext
  trigger: SessionTrigger
  timing: SessionTiming
  abort: AbortController
  maxDurationTimer: NodeJS.Timeout | null
  /** Resolved when the renderer confirms it has flushed the last chunk. */
  audioEnded: Promise<void>
  resolveAudioEnded: () => void
  live: LiveTranscriber | null
}

export interface PipelineEvents {
  status: [PipelineStatus]
  /** Ask the renderer to open the capture graph. */
  audioStart: [{ sessionId: string; deviceId: string | null }]
  audioStop: [{ sessionId: string }]
  toast: [{ kind: ToastKind; text: string }]
  transcribed: [{ id: number }]
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The dictation state machine: hotkey -> capture -> transcribe -> post-process
 * -> paste -> history. Equivalent to VoiceInk's VoiceInkEngine plus
 * TranscriptionPipeline, collapsed into one place while there is a single
 * backend.
 */
class DictationPipeline extends EventEmitter {
  private engine = new WhisperServerEngine()
  private state: RecordingState = 'idle'
  private session: Session | null = null
  private message: string | null = null
  private lastText: string | null = null
  private warming: Promise<void> | null = null

  status(): PipelineStatus {
    return {
      state: this.state,
      sessionId: this.session?.id ?? null,
      startedAt: this.session?.buffer.startedAt ?? null,
      message: this.message,
      lastText: this.lastText,
      liveText: this.session?.live?.displayText || null
    }
  }

  private setState(state: RecordingState, message: string | null = null): void {
    this.state = state
    this.message = message
    this.emit('status', this.status())
  }

  private toast(kind: ToastKind, text: string): void {
    this.emit('toast', { kind, text })
  }

  isRecording(): boolean {
    return this.state === 'recording'
  }

  isBusy(): boolean {
    return this.state === 'transcribing' || this.state === 'delivering'
  }

  // --- readiness ----------------------------------------------------------

  /**
   * Loads the active model into the engine ahead of time. Called at startup and
   * whenever the model changes, so the first dictation is not the slow one.
   */
  async prewarm(): Promise<void> {
    const settings = settingsStore.get()
    const problem = this.readinessProblem(settings)
    if (problem) {
      log.info(`skipping prewarm: ${problem}`)
      return
    }
    const modelId = settings.activeModelId as string
    if (this.warming) return this.warming
    this.warming = this.engine
      .warm(modelId, modelManager.pathFor(modelId), settings)
      .catch((err) => {
        log.warn('prewarm failed:', err)
      })
      .finally(() => {
        this.warming = null
      })
    return this.warming
  }

  /** Human-readable reason the pipeline cannot run, or null when it can. */
  readinessProblem(settings: Settings = settingsStore.get()): string | null {
    if (whisperRuntime.installing) {
      return 'The speech engine is being updated. Try again in a moment.'
    }
    if (!whisperRuntime.isInstalled()) {
      return 'The speech engine is not installed yet. Open Models to download it.'
    }
    if (!settings.activeModelId) {
      return 'No transcription model selected. Open Models to choose one.'
    }
    if (!modelManager.isInstalled(settings.activeModelId)) {
      return `The model "${settings.activeModelId}" is not downloaded.`
    }
    return null
  }

  // --- recording ----------------------------------------------------------

  async toggle(): Promise<void> {
    if (this.state === 'recording') {
      await this.stop()
      return
    }
    if (this.state === 'idle' || this.state === 'error') {
      await this.start()
    }
    // Deliberately ignored while transcribing or delivering: a second toggle
    // there would race the in-flight session.
  }

  async start(trigger: SessionTrigger = 'toggle'): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'error') return

    const settings = settingsStore.get()
    const problem = this.readinessProblem(settings)
    if (problem) {
      this.setState('error', problem)
      this.toast('error', problem)
      return
    }

    const armedAt = Date.now()
    const id = randomUUID()

    // Ask the renderer for the stream before anything else: getUserMedia
    // dominates key-down -> first-frame latency (P4.2). Everything between
    // this emit and the session assignment below is synchronous, so no chunk
    // can arrive before the session exists.
    this.setState('arming')
    this.emit('audioStart', { sessionId: id, deviceId: settings.inputDeviceId })

    let resolveAudioEnded: () => void = () => undefined
    const audioEnded = new Promise<void>((resolve) => {
      resolveAudioEnded = resolve
    })

    const buffer = new RecordingBuffer(id)
    const abort = new AbortController()
    this.session = {
      id,
      buffer,
      context: captureContext(),
      trigger,
      timing: { armedAt, streamReadyMs: null, firstChunkMs: null, firstAudibleMs: null },
      abort,
      maxDurationTimer: null,
      audioEnded,
      resolveAudioEnded,
      live: settings.streaming.enabled
        ? new LiveTranscriber(
            buffer,
            abort.signal,
            (samples, carry, signal) => this.transcribeWindow(samples, carry, signal),
            () => this.emit('status', this.status()),
            settings.streaming
          )
        : null
    }

    // Warm in the background: the user can start speaking while the model
    // loads, and stop() waits for it before transcribing.
    void this.prewarm()
    this.setState('recording')
    log.info(`session ${id} recording, target=${this.session.context.appName ?? 'unknown'}`)

    const maxMs = settings.audio.maxDurationMs
    if (maxMs > 0) {
      this.session.maxDurationTimer = setTimeout(() => {
        log.warn(`session ${id} hit the ${maxMs}ms ceiling, stopping`)
        void this.stop()
      }, maxMs)
    }
  }

  /** The renderer's capture graph is wired and producing. */
  markStreamReady(sessionId: string): void {
    const session = this.session
    if (session?.id !== sessionId) return
    if (session.timing.streamReadyMs === null) {
      session.timing.streamReadyMs = Date.now() - session.timing.armedAt
    }
  }

  /**
   * Level batches double as the first-audible-frame probe: the renderer
   * already computes the RMS for the meter, so no extra pass here.
   */
  noteLevel(sessionId: string, rms: number): void {
    const session = this.session
    if (session?.id !== sessionId) return
    if (session.timing.firstAudibleMs === null && rms >= AUDIBLE_RMS_FLOOR) {
      session.timing.firstAudibleMs = Date.now() - session.timing.armedAt
    }
  }

  /** Audio arriving from the renderer capture graph. */
  pushChunk(sessionId: string, samples: Float32Array): void {
    const session = this.session
    if (session?.id !== sessionId) return
    if (session.timing.firstChunkMs === null) {
      session.timing.firstChunkMs = Date.now() - session.timing.armedAt
    }
    session.buffer.append(samples)
    session.live?.push(samples)
  }

  /** The renderer has flushed everything it had for this session. */
  markAudioEnded(sessionId: string): void {
    if (this.session?.id !== sessionId) return
    this.session.resolveAudioEnded()
  }

  reportAudioError(sessionId: string, message: string): void {
    if (this.session?.id !== sessionId) return
    log.error(`capture error in ${sessionId}: ${message}`)
    this.session.resolveAudioEnded()
    void this.abortSession(`Microphone error: ${message}`)
  }

  async cancel(): Promise<void> {
    if (!this.session) return
    log.info(`session ${this.session.id} cancelled by the user`)
    await this.abortSession(null)
  }

  private async abortSession(message: string | null): Promise<void> {
    const session = this.session
    if (!session) return
    if (session.maxDurationTimer) clearTimeout(session.maxDurationTimer)
    session.abort.abort()
    this.emit('audioStop', { sessionId: session.id })
    this.session = null
    await session.live?.dispose()
    if (message) {
      this.setState('error', message)
      this.toast('error', message)
    } else {
      this.setState('idle')
    }
  }

  /** One window decode for the live transcriber: warm engine, slice → text. */
  private async transcribeWindow(
    samples: Float32Array,
    carry: string,
    signal: AbortSignal
  ): Promise<string> {
    const settings = settingsStore.get()
    const modelId = settings.activeModelId
    if (!modelId) throw new TranscriptionError('No transcription model selected.')
    if (this.warming) await this.warming
    await this.engine.warm(modelId, modelManager.pathFor(modelId), settings)
    const result = await this.engine.transcribe({
      wav: encodeWav(samples),
      language: settings.language,
      translate: settings.translateToEnglish,
      initialPrompt: buildInitialPrompt(settings, carry),
      decodeParams: decodeParamsFrom(settings),
      signal
    })
    return result.text
  }

  async stop(): Promise<void> {
    const session = this.session
    if (!session || this.state !== 'recording') return

    if (session.maxDurationTimer) clearTimeout(session.maxDurationTimer)
    this.emit('audioStop', { sessionId: session.id })
    this.setState('transcribing')

    // Wait briefly for the renderer's trailing chunk; do not hang if the
    // window died mid-recording.
    await Promise.race([session.audioEnded, sleep(1_500)])

    const settings = settingsStore.get()
    const durationMs = session.buffer.durationMs

    // Recorded before the discard gates: a too-short or silent session still
    // measured how long the stream took to open.
    recordCaptureLatency({
      at: new Date(session.timing.armedAt).toISOString(),
      sessionId: session.id,
      trigger: session.trigger,
      streamReadyMs: session.timing.streamReadyMs,
      firstChunkMs: session.timing.firstChunkMs,
      firstAudibleMs: session.timing.firstAudibleMs,
      durationMs
    })

    if (durationMs < settings.audio.minDurationMs) {
      log.info(`session ${session.id} too short (${durationMs}ms), discarded`)
      this.session = null
      this.setState('idle')
      return
    }
    if (session.buffer.isSilent()) {
      log.info(`session ${session.id} was silent, discarded`)
      this.session = null
      this.setState('idle')
      this.toast('info', 'Nothing was recorded.')
      return
    }

    let wavPath: string | null = null
    try {
      // Finalize first: the tail is usually short, and a preview decode that
      // already covers the whole window is reused as-is — instant paste.
      const drainStarted = Date.now()
      const streamed = session.live ? await session.live.finalize() : null

      const wav = session.buffer.toWav()
      if (settings.privacy.storeAudio) {
        wavPath = join(paths.audio, `${session.id}.wav`)
        await writeFile(wavPath, wav)
      }

      if (this.warming) await this.warming
      const modelId = settings.activeModelId as string
      await this.engine.warm(modelId, modelManager.pathFor(modelId), settings)

      let rawText: string
      let transcribeMs: number
      let resultModelId: string

      if (streamed && streamed.text) {
        rawText = streamed.text
        transcribeMs = Date.now() - drainStarted
        resultModelId = this.engine.loadedModelId() ?? modelId
      } else {
        const result = await this.engine.transcribe({
          wav,
          language: settings.language,
          translate: settings.translateToEnglish,
          initialPrompt: buildInitialPrompt(settings),
          decodeParams: decodeParamsFrom(settings),
          signal: session.abort.signal
        })
        rawText = result.text
        transcribeMs = result.elapsedMs
        resultModelId = result.modelId
      }

      const processed = processTranscript(rawText, settings)
      if (!processed.text) {
        this.session = null
        this.setState('idle')
        this.toast('info', 'No speech was detected.')
        return
      }

      this.setState('delivering')
      if (settings.paste.autoPaste) {
        const delivery = await deliverText({
          text: processed.text,
          method: settings.paste.method,
          restoreClipboardMs: settings.paste.restoreClipboardMs,
          excludeFromClipboardHistory: settings.paste.excludeFromClipboardHistory,
          overrides: settings.paste.overrides,
          target: session.context.target
        })
        // A guarded fallback (elevated app, lost focus, stuck modifier...) is
        // not an error: the text is on the clipboard, tell the user why.
        if (!delivery.pasted && delivery.detail) this.toast('info', delivery.detail)
      }

      const recordId = insertTranscription({
        createdAt: session.buffer.startedAt,
        durationMs,
        transcribeMs,
        text: processed.text,
        rawText: processed.raw,
        modelId: resultModelId,
        language: settings.language,
        wordCount: processed.wordCount,
        appName: session.context.appName,
        appPath: session.context.appPath,
        windowTitle: session.context.windowTitle,
        audioPath: wavPath
      })

      this.lastText = processed.text
      this.session = null
      this.setState('idle')
      this.emit('transcribed', { id: recordId })
      log.info(
        `session ${session.id} done: ${processed.wordCount} words, ` +
          `${durationMs}ms audio, ${transcribeMs}ms stop→text` +
          (streamed && streamed.text
            ? ` (${streamed.spans} spans${streamed.reusedPreview ? ', tail reused' : ''})`
            : '')
      )
    } catch (err) {
      if (session.abort.signal.aborted) {
        this.session = null
        this.setState('idle')
        return
      }
      const detail =
        err instanceof TranscriptionError || err instanceof Error
          ? err.message
          : 'Transcription failed.'
      log.error(`session ${session.id} failed:`, err)
      this.session = null
      this.setState('error', detail)
      this.toast('error', detail)
    } finally {
      if (wavPath && !settingsStore.get().privacy.storeAudio) {
        await unlink(wavPath).catch(() => undefined)
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.session) await this.abortSession(null)
    await this.engine.dispose()
  }

  engineStatus(): { warm: boolean; modelId: string | null; port: number | null } {
    return {
      warm: this.engine.isWarm(),
      modelId: this.engine.loadedModelId(),
      port: this.engine.currentPort()
    }
  }

  /** Drops the loaded model so the next run picks up new settings. */
  async invalidateEngine(): Promise<void> {
    await this.engine.dispose()
  }
}

export const pipeline = new DictationPipeline()
