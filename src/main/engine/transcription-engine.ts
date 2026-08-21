import type { Settings } from '@shared/types'

export interface TranscribeRequest {
  /** 16 kHz mono PCM WAV bytes. Encoded in memory so segments never hit disk. */
  wav: Buffer
  language: string
  translate: boolean
  /** Personal dictionary + user prompt, fed to the decoder as context. */
  initialPrompt: string
  /** Backend-specific decoder knobs that do not warrant reloading the model. */
  decodeParams: Record<string, string>
  signal: AbortSignal
}

export interface TranscribeResult {
  text: string
  /** Wall-clock inference time in milliseconds. */
  elapsedMs: number
  modelId: string
}

/**
 * The seam every backend implements. VoiceInk has one of these per provider
 * (local whisper, Parakeet, and 14 cloud services); WinkInk starts with the
 * local whisper.cpp sidecar and keeps the interface open for the rest.
 */
export interface TranscriptionEngine {
  readonly id: string
  /** Load the model and keep it resident. Idempotent. */
  warm(modelId: string, modelPath: string, settings: Settings): Promise<void>
  transcribe(request: TranscribeRequest): Promise<TranscribeResult>
  isWarm(): boolean
  loadedModelId(): string | null
  dispose(): Promise<void>
}

export class TranscriptionError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'TranscriptionError'
  }
}
