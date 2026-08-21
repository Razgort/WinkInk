import { AUDIO_SAMPLE_RATE } from '@shared/ipc'

/**
 * Microphone capture graph.
 *
 * The AudioContext is created at 16 kHz so Chromium's own resampler does the
 * rate conversion whisper.cpp requires, rather than us writing one. Samples
 * leave here as Float32 batches; the main process turns them into a WAV.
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
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioNode | null = null
  private workletUrl: string | null = null
  private handlers: CaptureHandlers

  constructor(handlers: CaptureHandlers) {
    this.handlers = handlers
  }

  get active(): boolean {
    return this.context !== null
  }

  async start(deviceId: string | null): Promise<void> {
    await this.stop()

    this.stream = await navigator.mediaDevices.getUserMedia({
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

    const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE })
    this.context = context
    if (context.state === 'suspended') await context.resume()

    this.source = context.createMediaStreamSource(this.stream)

    try {
      await this.startWorklet(context)
    } catch (err) {
      console.warn('AudioWorklet unavailable, falling back to ScriptProcessor', err)
      this.startScriptProcessor(context)
    }
  }

  private async startWorklet(context: AudioContext): Promise<void> {
    const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' })
    this.workletUrl = URL.createObjectURL(blob)
    await context.audioWorklet.addModule(this.workletUrl)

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
    // gain node keeps it alive without playing the microphone back.
    const silence = context.createGain()
    silence.gain.value = 0
    processor.connect(silence)
    silence.connect(context.destination)
    this.node = processor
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
      this.source?.disconnect()
      for (const track of this.stream?.getTracks() ?? []) track.stop()
      if (this.context && this.context.state !== 'closed') await this.context.close()
    } catch (err) {
      console.warn('error while tearing down the capture graph', err)
    } finally {
      if (this.workletUrl) URL.revokeObjectURL(this.workletUrl)
      this.workletUrl = null
      this.node = null
      this.source = null
      this.stream = null
      this.context = null
    }
  }
}
