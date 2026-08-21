import type { ModelDescriptor, RuntimeVariant } from '@shared/types'

/**
 * Pinned whisper.cpp release. The Windows packs ship whisper-server.exe,
 * whisper.dll, parakeet.dll and per-microarchitecture ggml-cpu-*.dll that are
 * selected at load time -- so one download covers every x64 CPU.
 *
 * Sizes and sha256 digests come from the GitHub release assets ("digest"
 * field of the releases API). The size gates the progress bar; the digest
 * gates installation.
 */
export const RUNTIME_VERSION = 'v1.9.2'

interface RuntimeAsset {
  variant: RuntimeVariant
  asset: string
  sizeBytes: number
  sha256: string
  label: string
  notes: string
}

export const RUNTIME_ASSETS: Record<RuntimeVariant, RuntimeAsset> = {
  cpu: {
    variant: 'cpu',
    asset: 'whisper-bin-x64.zip',
    sizeBytes: 8_194_445,
    sha256: '49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a',
    label: 'CPU (AVX2 / AVX-512 auto-selected)',
    notes: 'Works on every x64 machine. No GPU required.'
  },
  cublas: {
    variant: 'cublas',
    asset: 'whisper-cublas-12.4.0-bin-x64.zip',
    sizeBytes: 670_611_449,
    sha256: '443110ddaad70d4290ab2e77179e31cf712035bbc4fad56bb4519a90c917b39c',
    label: 'NVIDIA CUDA 12.4',
    notes:
      'Requires an NVIDIA GPU with a recent driver. Much faster on large models. ' +
      'Blackwell GPUs (compute 12.0) run through PTX JIT -- verified working.'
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
  sizeBytes: 885_098,
  sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf'
} as const

const HF = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

function whisperModel(
  name: string,
  label: string,
  sizeBytes: number,
  sha256: string,
  multilingual: boolean,
  notes: string,
  recommended = false
): ModelDescriptor {
  return {
    id: name,
    label,
    family: 'whisper',
    sizeBytes,
    sha256,
    url: `${HF}/${name}.bin`,
    multilingual,
    recommended,
    notes
  }
}

/** Sizes and sha256 verified against the Hugging Face LFS metadata. */
export const MODEL_CATALOG: ModelDescriptor[] = [
  whisperModel(
    'ggml-tiny',
    'Tiny (multilingual)',
    77_691_713,
    'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21',
    true,
    'Fastest and smallest. Useful on very old hardware or for testing.'
  ),
  whisperModel(
    'ggml-base',
    'Base (multilingual)',
    147_951_465,
    '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
    true,
    'Good starting point: quick to download, real-time on any modern CPU.'
  ),
  whisperModel(
    'ggml-base.en',
    'Base (English only)',
    147_964_211,
    'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002',
    false,
    'Slightly more accurate than Base for English, and will not drift to other languages.'
  ),
  whisperModel(
    'ggml-small',
    'Small (multilingual)',
    487_601_967,
    '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
    true,
    'Noticeably better punctuation and proper nouns than Base.'
  ),
  whisperModel(
    'ggml-small.en',
    'Small (English only)',
    487_614_201,
    'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d',
    false,
    'English-only counterpart of Small.'
  ),
  whisperModel(
    'ggml-large-v3-turbo-q5_0',
    'Large v3 Turbo (q5_0)',
    574_041_195,
    '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    true,
    'Smallest download of the Turbo family; slightly lossier than q8_0.'
  ),
  whisperModel(
    'ggml-large-v3-turbo-q8_0',
    'Large v3 Turbo (q8_0)',
    874_188_075,
    '317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1',
    true,
    'Near-lossless quantization of Turbo. Recommended default for dictation.',
    true
  ),
  whisperModel(
    'ggml-medium',
    'Medium (multilingual)',
    1_533_763_059,
    '6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208',
    true,
    'Superseded by Large v3 Turbo for most uses; kept for comparison.'
  ),
  whisperModel(
    'ggml-large-v3-turbo',
    'Large v3 Turbo (full precision)',
    1_624_555_275,
    '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
    true,
    'Same model as the quantized builds without the compression loss.'
  ),
  whisperModel(
    'ggml-large-v3',
    'Large v3',
    3_095_033_483,
    '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2',
    true,
    'Highest accuracy, slowest. Best with a CUDA runtime.'
  )
]

export function findModel(id: string): ModelDescriptor | undefined {
  return MODEL_CATALOG.find((m) => m.id === id)
}
