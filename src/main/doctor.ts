import { app } from 'electron'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { paths } from './paths'
import { scoped } from './logger'
import { settingsStore } from './settings/store'
import { whisperRuntime } from './engine/sidecar/whisper-runtime'
import { modelManager } from './engine/sidecar/model-manager'
import { MODEL_CATALOG, RUNTIME_VERSION } from './engine/sidecar/catalog'
import { WhisperServerEngine, decodeParamsFrom } from './engine/engines/whisper-server-engine'
import { LiveTranscriber } from './engine/live-transcriber'
import { RecordingBuffer } from './audio/recording-buffer'
import { decodeWav, encodeWav } from './audio/wav'
import { buildInitialPrompt } from './postprocess/text-pipeline'
import { getForegroundWindow } from './win32/api'
import { db } from './db/index'
import { AUDIO_SAMPLE_RATE } from '@shared/ipc'

const log = scoped('doctor')

/**
 * Headless self-check, run with `--doctor`.
 *
 * Exercises every part of the pipeline that does not need a live microphone:
 * native bindings, the database, runtime install, model download, model load,
 * and one real inference pass. Point it at a WAV with `--wav <path>` to check
 * transcription quality end to end.
 *
 * Exits non-zero if any step fails, so it works as a CI or post-install gate.
 */

interface Step {
  name: string
  ok: boolean
  detail: string
}

const steps: Step[] = []

function record(name: string, ok: boolean, detail: string): void {
  steps.push({ name, ok, detail })
  const mark = ok ? 'PASS' : 'FAIL'
  process.stdout.write(`${mark}  ${name.padEnd(26)} ${detail}\n`)
}

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag)
  if (index === -1 || index + 1 >= process.argv.length) return null
  return process.argv[index + 1] ?? null
}

/** A short silent WAV, used when no sample was supplied. */
function silentWav(seconds = 1): Buffer {
  const rate = 16_000
  const samples = rate * seconds
  const buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + samples * 2, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(samples * 2, 40)
  return buffer
}

export async function runDoctor(): Promise<void> {
  process.stdout.write(`\nWinkInk ${app.getVersion()} self-check\n`)
  process.stdout.write(`userData: ${paths.userData}\n`)
  process.stdout.write(`whisper.cpp target: ${RUNTIME_VERSION}\n\n`)

  const engine = new WhisperServerEngine()
  let exitCode = 0

  try {
    // --- native bindings --------------------------------------------------
    try {
      const window = getForegroundWindow()
      record(
        'win32 bindings',
        window !== null,
        window ? `foreground: ${window.processName || 'unknown'}` : 'no foreground window'
      )
    } catch (err) {
      record('win32 bindings', false, String(err))
    }

    try {
      const row = db().prepare('SELECT COUNT(*) AS n FROM transcriptions').get() as { n: number }
      record('sqlite database', true, `${row.n} transcriptions stored`)
    } catch (err) {
      record('sqlite database', false, String(err))
    }

    try {
      const { uIOhook } = await import('uiohook-napi')
      record('keyboard hook', typeof uIOhook.start === 'function', 'uiohook-napi loaded')
    } catch (err) {
      record('keyboard hook', false, String(err))
    }

    // --- runtime ----------------------------------------------------------
    if (!whisperRuntime.isInstalled()) {
      process.stdout.write('....  installing the whisper.cpp runtime\n')
      try {
        await whisperRuntime.install('cpu', (progress) => {
          if (progress.phase === 'download' && progress.total > 0) {
            const percent = Math.round((progress.received / progress.total) * 100)
            process.stdout.write(`\r      download ${percent}%   `)
          }
        })
        process.stdout.write('\r')
      } catch (err) {
        record('runtime install', false, String(err))
        throw err
      }
    }
    const manifest = await whisperRuntime.manifest()
    record(
      'runtime install',
      whisperRuntime.isInstalled(),
      `${manifest?.version ?? 'unknown'} (${manifest?.variant ?? '?'}), vad=${whisperRuntime.hasVadModel()}`
    )

    // --- model ------------------------------------------------------------
    const settings = settingsStore.get()
    let modelId = settings.activeModelId
    if (!modelId || !modelManager.isInstalled(modelId)) {
      // Smallest catalog entry: enough to prove the pipeline without a big download.
      const smallest = [...MODEL_CATALOG].sort((a, b) => a.sizeBytes - b.sizeBytes)[0]
      modelId = smallest?.id ?? null
      if (!modelId) throw new Error('the model catalog is empty')
      if (!modelManager.isInstalled(modelId)) {
        process.stdout.write(`....  downloading ${modelId}\n`)
        await modelManager.download(modelId, (received, total) => {
          if (total > 0) {
            process.stdout.write(`\r      download ${Math.round((received / total) * 100)}%   `)
          }
        })
        process.stdout.write('\r')
      }
      settingsStore.patch({ activeModelId: modelId })
    }
    record('model available', modelManager.isInstalled(modelId), modelId)

    // --- engine -----------------------------------------------------------
    const warmStart = Date.now()
    await engine.warm(modelId, modelManager.pathFor(modelId), settingsStore.get())
    record(
      'engine warm',
      engine.isWarm(),
      `loaded in ${Date.now() - warmStart} ms on 127.0.0.1:${engine.currentPort()}`
    )

    // --- inference --------------------------------------------------------
    const samplePath = argValue('--wav')
    const wavPath = samplePath ?? `${paths.audio}/doctor-silence.wav`
    let wav: Buffer
    if (samplePath) {
      wav = await readFile(wavPath)
    } else {
      wav = silentWav(1)
      const { writeFile } = await import('node:fs/promises')
      await writeFile(wavPath, wav)
    }
    const audioBytes = wav.length

    const current = settingsStore.get()
    const result = await engine.transcribe({
      wav,
      language: current.language,
      translate: current.translateToEnglish,
      initialPrompt: '',
      decodeParams: decodeParamsFrom(current),
      signal: AbortSignal.timeout(120_000)
    })
    record(
      'inference',
      true,
      `${result.elapsedMs} ms for ${audioBytes} bytes -> ${
        result.text ? JSON.stringify(result.text.slice(0, 90)) : '(no speech)'
      }`
    )

    const streamSim = process.argv.includes('--stream-sim')
    if (streamSim) {
      const longPath = samplePath ?? join(process.cwd(), 'eval', 'corpus', 'audio', '0029.wav')
      if (!existsSync(longPath)) {
        record('stream sim', false, `missing ${longPath}`)
      } else {
        const samples = decodeWav(await readFile(longPath))
        const buffer = new RecordingBuffer('doctor-stream')
        const abort = new AbortController()
        const live = new LiveTranscriber(
          buffer,
          abort.signal,
          async (slice, carry, signal) => {
            const seg = await engine.transcribe({
              wav: encodeWav(slice),
              language: current.language,
              translate: false,
              initialPrompt: buildInitialPrompt(current, carry),
              decodeParams: decodeParamsFrom(current),
              signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
            })
            return seg.text
          },
          () => undefined,
          current.streaming
        )
        const chunk = 1024
        for (let i = 0; i < samples.length; i += chunk) {
          const piece = new Float32Array(samples.subarray(i, Math.min(i + chunk, samples.length)))
          buffer.append(piece)
          live.push(piece)
        }
        // Replay pushes faster than realtime; drain the due decodes the way
        // recording time would have, then measure the release path alone.
        await live.idle()
        const spansBeforeStop = live.spanCount
        const audioMs = Math.round((samples.length / AUDIO_SAMPLE_RATE) * 1000)
        const stopStarted = Date.now()
        const final = await live.finalize()
        const stopToTextMs = Date.now() - stopStarted
        const ok = final !== null && final.text.length > 0 && stopToTextMs <= 4_000
        record(
          'stream sim',
          ok,
          `${spansBeforeStop} spans before stop${final?.reusedPreview ? ', tail reused' : ''}, ` +
            `stop→text ${stopToTextMs}ms / ${audioMs}ms audio -> ` +
            `${JSON.stringify((final?.text ?? '').slice(0, 90))}`
        )
      }
    }
  } catch (err) {
    log.error('doctor failed:', err)
    process.stdout.write(`\nFAIL  aborted: ${err instanceof Error ? err.message : String(err)}\n`)
    exitCode = 1
  } finally {
    await engine.dispose()
  }

  const failed = steps.filter((s) => !s.ok)
  process.stdout.write(
    `\n${steps.length - failed.length}/${steps.length} checks passed${
      failed.length > 0 ? `: ${failed.map((s) => s.name).join(', ')} failed` : ''
    }\n\n`
  )
  app.exit(failed.length > 0 ? 1 : exitCode)
}
