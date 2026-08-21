import { AUDIO_SAMPLE_RATE } from '@shared/ipc'

/**
 * Microphone capture graph.
 *
 * The AudioContext is created at 16 kHz so Chromium's own resampler does the
 * rate conversion whisper.cpp requires, rather than us writing one. Samples
 * leave here as Float32 batches; the main process turns them into a WAV.
 *
 * The context (and its compiled worklet module) is created once and kept warm
 * across sessions — suspended between them, resumed on start. Only the
 * MediaStream is per-session: stopping its tracks is what turns the Windows
 * mic indicator off, so the privacy-visible part still closes every time.
 */

// 1024 samples at 16 kHz is ~64 ms: ~16 IPC messages per second, which is
// cheap and still fast enough for a responsive level meter.
const BATCH_SAMPLES = 1024

const WORKLET_SOURCE = `
class WinkInkCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.batchSize = options.processorOptions.batchSize
    this.buffer = new Float32Array(this.batchSize)
    this.offset = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i += 1) {
      this.buffer[this.offset] = channel[i]
      this.offset += 1
      if (this.offset === this.batchSize) {
        const out = this.buffer
        this.port.postMessage(out, [out.buffer])
        this.buffer = new Float32Array(this.batchSize)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('winkink-capture', WinkInkCaptureProcessor)
`

export interface CaptureHandlers {
  onBatch: (samples: Float32Array) => void
  onLevel: (rms: number) => void
  onError: (message: string) => void
}

function rootMeanSquare(samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] ?? 0
    sum += value * value
  }
  return Math.sqrt(sum / Math.max(1, samples.length))
}

export class MicrophoneCapture {
  private context: AudioContext | null = null
  private workletReady = false
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioNode | null = null
  private sink: GainNode | null = null
  private handlers: CaptureHandlers

  constructor(handlers: CaptureHandlers) {
    this.handlers = handlers
  }

  get active(): boolean {
    return this.stream !== null
  }

  async start(deviceId: string | null): Promise<void> {
    await this.stop()

    // Open the mic and wake the context concurrently: getUserMedia dominates
    // key-down -> first-frame latency, so the context resume (and, on the very
    // first session, the worklet compile) rides along for free.
    const [contextResult, streamResult] = await Promise.allSettled([
      this.ensureContext(),
      navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          channelCount: 1,
          // Chromium's own processing helps far more than it hurts for speech.
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      })
    ])

    if (streamResult.status === 'fulfilled') this.stream = streamResult.value
    if (contextResult.status === 'rejected') {
      // Never leave live tracks behind: they keep the mic indicator on.
      await this.stop()
      throw contextResult.reason instanceof Error
        ? contextResult.reason
        : new Error(String(contextResult.reason))
    }
    if (streamResult.status === 'rejected') {
      throw streamResult.reason instanceof Error
        ? streamResult.reason
        : new Error(String(streamResult.reason))
    }

    const context = contextResult.value
    this.source = context.createMediaStreamSource(streamResult.value)

    if (this.workletReady) {
      try {
        this.startWorklet(context)
      } catch (err) {
        console.warn('AudioWorklet node failed, falling back to ScriptProcessor', err)
        this.startScriptProcessor(context)
      }
    } else {
      this.startScriptProcessor(context)
    }
  }

  /** Reuses the warm context when there is one; builds and primes it otherwise. */
  private async ensureContext(): Promise<AudioContext> {
    if (this.context && this.context.state !== 'closed') {
      if (this.context.state === 'suspended') await this.context.resume()
      return this.context
    }

    const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE })
    this.context = context
    this.workletReady = false
    if (context.state === 'suspended') await context.resume()

    try {
      const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' })
      const url = URL.createObjectURL(blob)
      try {
        await context.audioWorklet.addModule(url)
        this.workletReady = true
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch (err) {
      console.warn('AudioWorklet unavailable, will fall back to ScriptProcessor', err)
    }
    return context
  }

  private startWorklet(context: AudioContext): void {
    const worklet = new AudioWorkletNode(context, 'winkink-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      processorOptions: { batchSize: BATCH_SAMPLES }
    })
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => this.handleBatch(event.data)
    worklet.onprocessorerror = () => this.handlers.onError('the audio worklet crashed')

    this.source?.connect(worklet)
    this.node = worklet
  }

  /** Older/edge cases: a plain ScriptProcessor still works, just on the main thread. */
  private startScriptProcessor(context: AudioContext): void {
    const processor = context.createScriptProcessor(BATCH_SAMPLES, 1, 1)
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0)
      this.handleBatch(new Float32Array(input))
    }
    this.source?.connect(processor)
    // A ScriptProcessorNode only runs when connected to a destination; a zero
    // gain node keeps it alive without playing the microphone back. Tracked in
    // `sink` so it does not pile up on the persistent context.
    const silence = context.createGain()
    silence.gain.value = 0
    processor.connect(silence)
    silence.connect(context.destination)
    this.node = processor
    this.sink = silence
  }

  private handleBatch(samples: Float32Array): void {
    this.handlers.onBatch(samples)
    this.handlers.onLevel(rootMeanSquare(samples))
  }

  async stop(): Promise<void> {
    try {
      if (this.node) {
        this.node.disconnect()
        if (this.node instanceof AudioWorkletNode) this.node.port.onmessage = null
      }
      this.sink?.disconnect()
      this.source?.disconnect()
      for (const track of this.stream?.getTracks() ?? []) track.stop()
      // Suspend rather than close: a warm context skips the device re-open and
      // the worklet re-compile on the next press (start() resumes it).
      if (this.context && this.context.state === 'running') await this.context.suspend()
    } catch (err) {
      console.warn('error while tearing down the capture graph', err)
    } finally {
      this.node = null
      this.sink = null
      this.source = null
      this.stream = null
    }
  }
}
