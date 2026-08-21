import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { scoped } from '../../logger'
import { whisperRuntime } from '../sidecar/whisper-runtime'
import {
  TranscriptionError,
  type TranscribeRequest,
  type TranscribeResult,
  type TranscriptionEngine
} from '../transcription-engine'
import type { Settings } from '@shared/types'

const log = scoped('whisper-server')

/** Params that live on the command line and therefore require a restart. */
interface ProcessConfig {
  modelPath: string
  threads: number
  useGpu: boolean
  useVad: boolean
  noContext: boolean
}

function configSignature(config: ProcessConfig): string {
  return [config.modelPath, config.threads, config.useGpu, config.useVad, config.noContext].join(
    '|'
  )
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') {
        const { port } = address
        server.close(() => resolve(port))
      } else {
        server.close(() => reject(new Error('could not determine a free port')))
      }
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Runs whisper-server.exe from the pinned whisper.cpp release as a long-lived
 * child process. The model stays resident in RAM between utterances, which is
 * what makes dictation feel instant -- the same property VoiceInk gets by
 * linking whisper.cpp in-process, without needing a C++ toolchain here.
 */
export class WhisperServerEngine implements TranscriptionEngine {
  readonly id = 'whisper-server'

  private child: ChildProcess | null = null
  private port: number | null = null
  private signature: string | null = null
  private modelId: string | null = null
  private ready = false
  private starting: Promise<void> | null = null
  private lastStderr = ''

  isWarm(): boolean {
    return this.ready && this.child !== null && !this.child.killed
  }

  loadedModelId(): string | null {
    return this.isWarm() ? this.modelId : null
  }

  currentPort(): number | null {
    return this.isWarm() ? this.port : null
  }

  async warm(modelId: string, modelPath: string, settings: Settings): Promise<void> {
    const config: ProcessConfig = {
      modelPath,
      threads: settings.whisper.threads,
      useGpu: settings.whisper.useGpu,
      useVad: whisperRuntime.hasVadModel(),
      noContext: settings.whisper.noContext
    }
    const signature = configSignature(config)

    if (this.isWarm() && this.signature === signature && this.modelId === modelId) return

    // Another call may already be starting the very process we want.
    if (this.starting) {
      await this.starting.catch(() => undefined)
      if (this.isWarm() && this.signature === signature && this.modelId === modelId) return
    }

    this.starting = this.start(modelId, config, signature)
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  private async start(modelId: string, config: ProcessConfig, signature: string): Promise<void> {
    await this.dispose()

    if (whisperRuntime.installing) {
      throw new TranscriptionError('The speech engine is being updated.')
    }
    if (!whisperRuntime.isInstalled()) {
      throw new TranscriptionError('The whisper.cpp runtime is not installed yet.')
    }

    const port = await findFreePort()
    const args = [
      '--model',
      config.modelPath,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--inference-path',
      '/inference',
      '--no-timestamps'
    ]
    // 0 means "let whisper.cpp decide", which it does from the core count.
    if (config.threads > 0) args.push('--threads', String(config.threads))
    if (!config.useGpu) args.push('--no-gpu')
    if (config.useVad) args.push('--vad', '--vad-model', whisperRuntime.vadModelPath)
    // Stops a badly decoded 30 s window from contaminating the following
    // ones. v1.9.2's server has no --no-context flag; --max-context 0 (zero
    // text-context tokens kept across windows) is the exact equivalent.
    if (config.noContext) args.push('--max-context', '0')

    log.info(`spawning whisper-server on port ${port} for ${modelId}`)
    const child = spawn(whisperRuntime.serverExe, args, {
      cwd: whisperRuntime.dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    this.child = child
    this.port = port
    this.signature = signature
    this.modelId = modelId
    this.ready = false
    this.lastStderr = ''

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => log.debug('stdout:', chunk.trim()))
    child.stderr?.on('data', (chunk: string) => {
      this.lastStderr = chunk.trim()
      log.debug('stderr:', this.lastStderr)
    })

    let exited: { code: number | null } | null = null
    child.on('exit', (code, signal) => {
      exited = { code }
      this.ready = false
      log.warn(`whisper-server exited (code=${code} signal=${signal})`)
    })
    child.on('error', (err) => log.error('spawn error:', err))

    // The server binds its port only once the model has finished loading, so a
    // successful connection is a genuine readiness signal. Large models on CPU
    // can take a while, hence the generous ceiling.
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      const dead = exited as { code: number | null } | null
      if (dead) {
        throw new TranscriptionError(
          `whisper-server exited before becoming ready (code ${dead.code}). ${this.lastStderr}`
        )
      }
      if (await this.probe(port)) {
        this.ready = true
        log.info(`whisper-server ready on port ${port}`)
        return
      }
      await sleep(150)
    }
    await this.dispose()
    throw new TranscriptionError('whisper-server did not become ready in time')
  }

  private async probe(port: number): Promise<boolean> {
    try {
      // Any HTTP status means the listener is up; the root path may well 404.
      await fetch(`http://127.0.0.1:${port}/`, {
        method: 'GET',
        signal: AbortSignal.timeout(1_000)
      })
      return true
    } catch {
      return false
    }
  }

  async transcribe(request: TranscribeRequest): Promise<TranscribeResult> {
    if (!this.isWarm() || this.port === null || this.modelId === null) {
      throw new TranscriptionError('The transcription engine is not running.')
    }

    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(request.wav)]), 'audio.wav')
    form.append('response_format', 'json')
    form.append('temperature', '0.0')
    form.append('no_timestamps', 'true')
    form.append('language', request.language)
    form.append('translate', request.translate ? 'true' : 'false')
    for (const [key, value] of Object.entries(request.decodeParams)) {
      form.append(key, value)
    }
    if (request.initialPrompt) {
      form.append('prompt', request.initialPrompt)
      // Keep the dictionary in the context across 30 s windows instead of
      // letting transcribed text evict it.
      form.append('carry_initial_prompt', 'true')
    }

    const startedAt = Date.now()
    let response: Response
    try {
      response = await fetch(`http://127.0.0.1:${this.port}/inference`, {
        method: 'POST',
        body: form,
        signal: request.signal
      })
    } catch (err) {
      if (request.signal.aborted) throw err
      throw new TranscriptionError('Could not reach whisper-server.', err)
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new TranscriptionError(
        `whisper-server returned ${response.status}: ${detail.slice(0, 200)}`
      )
    }

    const payload = (await response.json()) as { text?: string; error?: string }
    if (payload.error) throw new TranscriptionError(payload.error)

    return {
      text: (payload.text ?? '').trim(),
      elapsedMs: Date.now() - startedAt,
      modelId: this.modelId
    }
  }

  async dispose(): Promise<void> {
    const child = this.child
    this.child = null
    this.ready = false
    this.port = null
    this.signature = null
    this.modelId = null
    // `killed` is set as soon as kill() is called, not when the process dies,
    // so it must not be treated as "already gone" — CUDA DLLs stay mapped until
    // the process actually exits.
    if (!child || child.exitCode !== null) return

    await new Promise<void>((resolve) => {
      let settled = false
      const timers: ReturnType<typeof setTimeout>[] = []
      const finish = (): void => {
        if (settled) return
        settled = true
        for (const timer of timers) clearTimeout(timer)
        resolve()
      }
      // Console apps on Windows do not honour SIGTERM, so escalate, but still
      // wait for the real exit: callers rmdir the runtime tree next.
      timers.push(
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL')
        }, 2_000)
      )
      timers.push(setTimeout(finish, 8_000))
      child.once('exit', finish)
      child.kill()
    })
    log.info('whisper-server stopped')
  }
}

/** Request-level decoder knobs, applied per call so they need no restart. */
export function decodeParamsFrom(settings: Settings): Record<string, string> {
  return {
    beam_size: String(Math.max(1, settings.whisper.beamSize)),
    no_speech_thold: String(settings.whisper.noSpeechThreshold),
    suppress_nst: settings.whisper.suppressNonSpeech ? 'true' : 'false',
    // Fallback ladder: when a window decodes with high entropy or low mean
    // log-probability, whisper retries it at temperature + temperature_inc
    // instead of emitting the bad hypothesis.
    entropy_thold: String(settings.whisper.entropyThold),
    logprob_thold: String(settings.whisper.logprobThold),
    temperature_inc: String(Math.max(0, settings.whisper.temperatureInc))
  }
}
