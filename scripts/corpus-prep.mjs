// Normalizes any audio file to the eval contract: 16 kHz mono s16le WAV.
// ffmpeg is a dev-only PATH dependency and is not shipped with the app.
//
// Usage:
//   node scripts/corpus-prep.mjs <input> <output.wav>
//   node scripts/corpus-prep.mjs --dir <input-dir> <output-dir>
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'

const SAMPLE_RATE = 16_000
const AUDIO_EXTS = new Set(['.wav', '.wave', '.mp3', '.m4a', '.flac', '.ogg', '.aac', '.wma'])

function verifyWav(path) {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'fmt ') {
      const channels = buf.readUInt16LE(offset + 10)
      const rate = buf.readUInt32LE(offset + 12)
      const bits = buf.readUInt16LE(offset + 22)
      if (rate !== SAMPLE_RATE || channels !== 1 || bits !== 16) {
        throw new Error(`${path}: got ${rate} Hz, ${channels} ch, ${bits} bit`)
      }
      return
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`${path}: no fmt chunk found`)
}

function prepOne(input, output) {
  mkdirSync(dirname(resolve(output)), { recursive: true })
  execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      input,
      '-ac',
      '1',
      '-ar',
      String(SAMPLE_RATE),
      '-sample_fmt',
      's16',
      '-c:a',
      'pcm_s16le',
      output
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  verifyWav(output)
}

function prepDir(inputDir, outputDir) {
  mkdirSync(outputDir, { recursive: true })
  const files = readdirSync(inputDir).filter((name) => AUDIO_EXTS.has(extname(name).toLowerCase()))
  if (!files.length) throw new Error(`${inputDir}: no audio files`)
  for (const name of files) {
    const input = join(inputDir, name)
    if (!statSync(input).isFile()) continue
    const output = join(outputDir, `${basename(name, extname(name))}.wav`)
    prepOne(input, output)
    console.log(`${name} -> ${basename(output)}`)
  }
}

const argv = process.argv.slice(2)
try {
  if (argv[0] === '--dir') {
    const inputDir = argv[1]
    const outputDir = argv[2]
    if (!inputDir || !outputDir) throw new Error('usage: corpus-prep.mjs --dir <input-dir> <output-dir>')
    prepDir(resolve(inputDir), resolve(outputDir))
  } else {
    const input = argv[0]
    const output = argv[1]
    if (!input || !output) {
      throw new Error(
        'usage: corpus-prep.mjs <input> <output.wav> | --dir <input-dir> <output-dir>'
      )
    }
    prepOne(resolve(input), resolve(output))
    console.log(`OK ${output}`)
  }
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
