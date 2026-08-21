import type { ModelDescriptor, RuntimeVariant } from '@shared/types'

/**
 * Pinned whisper.cpp release. The Windows packs ship whisper-server.exe,
 * whisper.dll, parakeet.dll and per-microarchitecture ggml-cpu-*.dll that are
 * selected at load time -- so one download covers every x64 CPU.
 *
 * Sizes were read from the GitHub release assets; they gate the progress bar.
 */
export const RUNTIME_VERSION = 'v1.9.2'

interface RuntimeAsset {
  variant: RuntimeVariant
  asset: string
  sizeBytes: number
  label: string
  notes: string
}

export const RUNTIME_ASSETS: Record<RuntimeVariant, RuntimeAsset> = {
  cpu: {
    variant: 'cpu',
    asset: 'whisper-bin-x64.zip',
    sizeBytes: 8_194_445,
    label: 'CPU (AVX2 / AVX-512 auto-selected)',
    notes: 'Works on every x64 machine. No GPU required.'
  },
  cublas: {
    variant: 'cublas',
    asset: 'whisper-cublas-12.4.0-bin-x64.zip',
    sizeBytes: 670_611_449,
    label: 'NVIDIA CUDA 12.4',
    notes: 'Requires an NVIDIA GPU with a recent driver. Much faster on large models.'
  }
}

export function runtimeAssetUrl(variant: RuntimeVariant): string {
  const asset = RUNTIME_ASSETS[variant]
  return `https://github.com/ggml-org/whisper.cpp/releases/download/${RUNTIME_VERSION}/${asset.asset}`
}

/**
 * Silero VAD, the same model VoiceInk bundles as ggml-silero-v5.1.2.bin.
 * Lets whisper-server drop silence before inference instead of decoding it.
 */
export const VAD_MODEL = {
  id: 'silero-v5.1.2',
  fileName: 'ggml-silero-v5.1.2.bin',
  url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin',
  sizeBytes: 885_098
} as const

const HF = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

function whisperModel(
  name: string,
  label: string,
  sizeBytes: number,
  multilingual: boolean,
  notes: string,
  recommended = false
): ModelDescriptor {
  return {
    id: name,
    label,
    family: 'whisper',
    sizeBytes,
    url: `${HF}/${name}.bin`,
    multilingual,
    recommended,
    notes
  }
}

/** Sizes verified against the Hugging Face Content-Length headers. */
export const MODEL_CATALOG: ModelDescriptor[] = [
  whisperModel(
    'ggml-tiny',
    'Tiny (multilingual)',
    77_691_713,
    true,
    'Fastest and smallest. Useful on very old hardware or for testing.'
  ),
  whisperModel(
    'ggml-base',
    'Base (multilingual)',
    147_951_465,
    true,
    'Good starting point: quick to download, real-time on any modern CPU.'
  ),
  whisperModel(
    'ggml-base.en',
    'Base (English only)',
    147_964_211,
    false,
    'Slightly more accurate than Base for English, and will not drift to other languages.'
  ),
  whisperModel(
    'ggml-small',
    'Small (multilingual)',
    487_601_967,
    true,
    'Noticeably better punctuation and proper nouns than Base.'
  ),
  whisperModel(
    'ggml-small.en',
    'Small (English only)',
    487_614_201,
    false,
    'English-only counterpart of Small.'
  ),
  whisperModel(
    'ggml-large-v3-turbo-q5_0',
    'Large v3 Turbo (quantized)',
    574_041_195,
    true,
    'Best accuracy per megabyte. Recommended default for dictation.',
    true
  ),
  whisperModel(
    'ggml-medium',
    'Medium (multilingual)',
    1_533_763_059,
    true,
    'Superseded by Large v3 Turbo for most uses; kept for comparison.'
  ),
  whisperModel(
    'ggml-large-v3-turbo',
    'Large v3 Turbo (full precision)',
    1_624_555_275,
    true,
    'Same model as the quantized build without the compression loss.'
  ),
  whisperModel(
    'ggml-large-v3',
    'Large v3',
    3_095_033_483,
    true,
    'Highest accuracy, slowest. Best with a CUDA runtime.'
  )
]

export function findModel(id: string): ModelDescriptor | undefined {
  return MODEL_CATALOG.find((m) => m.id === id)
}
