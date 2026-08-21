import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { scoped } from '../logger'
import { settingsStore } from '../settings/store'
import { RecordingBuffer } from '../audio/recording-buffer'
import { captureContext, type RecordingContext } from '../context/recording-context'
import { deliverText } from '../delivery/cursor-paster'
import { processTranscript, buildInitialPrompt } from '../postprocess/text-pipeline'
import { insertTranscription } from '../db/history-repo'
import { modelManager } from './sidecar/model-manager'
import { whisperRuntime } from './sidecar/whisper-runtime'
import { WhisperServerEngine, decodeParamsFrom } from './engines/whisper-server-engine'
import { TranscriptionError } from './transcription-engine'
import type { ToastMessage } from '@shared/ipc'
import type { PipelineStatus, RecordingState, Settings } from '@shared/types'

type ToastKind = ToastMessage['kind']

const log = scoped('pipeline')

interface Session {
  id: string
  buffer: RecordingBuffer
  context: RecordingContext
  abort: AbortController
  maxDurationTimer: NodeJS.Timeout | null
  /** Resolved when the renderer confirms it has flushed the last chunk. */
  audioEnded: Promise<void>
  resolveAudioEnded: () => void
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
      lastText: this.lastText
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

  async start(): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'error') return

    const settings = settingsStore.get()
    const problem = this.readinessProblem(settings)
    if (problem) {
      this.setState('error', problem)
      this.toast('error', problem)
      return
    }

    const id = randomUUID()
    let resolveAudioEnded: () => void = () => undefined
    const audioEnded = new Promise<void>((resolve) => {
      resolveAudioEnded = resolve
    })

    this.session = {
      id,
      buffer: new RecordingBuffer(id),
      context: captureContext(),
      abort: new AbortController(),
      maxDurationTimer: null,
      audioEnded,
      resolveAudioEnded
    }

    this.setState('arming')
    // Warm in the background: the user can start speaking while the model
    // loads, and stop() waits for it before transcribing.
    void this.prewarm()

    this.emit('audioStart', { sessionId: id, deviceId: settings.inputDeviceId })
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

  /** Audio arriving from the renderer capture graph. */
  pushChunk(sessionId: string, samples: Float32Array): void {
    if (this.session?.id !== sessionId) return
    this.session.buffer.append(samples)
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
    if (message) {
      this.setState('error', message)
      this.toast('error', message)
    } else {
      this.setState('idle')
    }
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
      wavPath = await session.buffer.flushToWav()

      // Block here if the model is still loading; the audio is already safe.
      if (this.warming) await this.warming
      const modelId = settings.activeModelId as string
      await this.engine.warm(modelId, modelManager.pathFor(modelId), settings)

      const result = await this.engine.transcribe({
        wavPath,
        language: settings.language,
        translate: settings.translateToEnglish,
        initialPrompt: buildInitialPrompt(settings),
        decodeParams: decodeParamsFrom(settings),
        signal: session.abort.signal
      })

      const processed = processTranscript(result.text, settings)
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
          target: session.context.target
        })
        // A guarded fallback (elevated app, lost focus, stuck modifier...) is
        // not an error: the text is on the clipboard, tell the user why.
        if (!delivery.pasted && delivery.detail) this.toast('info', delivery.detail)
      }

      const recordId = insertTranscription({
        createdAt: session.buffer.startedAt,
        durationMs,
        transcribeMs: result.elapsedMs,
        text: processed.text,
        rawText: processed.raw,
        modelId: result.modelId,
        language: settings.language,
        wordCount: processed.wordCount,
        appName: session.context.appName,
        appPath: session.context.appPath,
        windowTitle: session.context.windowTitle,
        audioPath: settings.privacy.storeAudio ? wavPath : null
      })

      if (!settings.privacy.storeAudio) {
        await unlink(wavPath).catch(() => undefined)
        wavPath = null
      }

      this.lastText = processed.text
      this.session = null
      this.setState('idle')
      this.emit('transcribed', { id: recordId })
      log.info(
        `session ${session.id} done: ${processed.wordCount} words, ` +
          `${durationMs}ms audio, ${result.elapsedMs}ms inference`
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
