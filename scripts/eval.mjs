// Evaluation harness: measures transcription quality against eval/corpus and
// writes a git-diffable report. Drives whisper-server.exe directly from the
// installed runtime (%APPDATA%/WinkInk), bypassing the app -- the request
// parameters below MUST mirror decodeParamsFrom() in
// src/main/engine/engines/whisper-server-engine.ts.
//
// Usage:
//   node scripts/eval.mjs run [--model <id>] [--label <name>] [--no-gpu]
//                             [--no-vad] [--threads N] [--stage asr|full]
//                             [--language xx] [--param key=value]...
//                             [--sim stream]
//   node scripts/eval.mjs diff <reportA.json> <reportB.json>
//
// --sim stream replays each clip through the sliding-window streaming path
// (src/main/engine/live-transcriber.ts): the window is cut mid-silence once it
// outgrows maxWindowMs, each span is decoded once with the previous span's
// tail as prompt carry, and the last request is the release tail. latency_ms
// then reports the tail decode alone — the user-perceived stop→text — while
// elapsedMs keeps the total compute.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const USER_DATA = join(process.env.APPDATA ?? '', 'WinkInk')
const RUNTIME = join(USER_DATA, 'runtime')
const MODELS = join(USER_DATA, 'models')
const CORPUS = join(ROOT, 'eval', 'corpus')
const REPORTS = join(ROOT, 'eval', 'reports')

// --- text normalisation and metrics ------------------------------------------

/**
 * Normalisation for the headline WER: NFC, lowercase, apostrophes split,
 * punctuation stripped except intra-word hyphens. Documented in
 * docs/quality-roadmap.md -- never change silently, it breaks comparability.
 */
function normalize(text) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]/g, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/(^|\s)-+|-+(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(text) {
  return text ? text.split(' ') : []
}

/** Levenshtein with backtrace: substitutions/insertions/deletions + longest insertion run. */
function align(ref, hyp) {
  const n = ref.length
  const m = hyp.length
  const d = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = 0; i <= n; i++) d[i][0] = i
  for (let j = 0; j <= m; j++) d[0][j] = j
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sub = d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1)
      d[i][j] = Math.min(sub, d[i - 1][j] + 1, d[i][j - 1] + 1)
    }
  }
  // Backtrace for error classes and the longest run of consecutive insertions.
  let i = n
  let j = m
  let subs = 0
  let ins = 0
  let dels = 0
  let insRun = 0
  let maxInsRun = 0
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1)) {
      if (ref[i - 1] !== hyp[j - 1]) subs++
      insRun = 0
      i--
      j--
    } else if (j > 0 && d[i][j] === d[i][j - 1] + 1) {
      ins++
      insRun++
      maxInsRun = Math.max(maxInsRun, insRun)
      j--
    } else {
      dels++
      insRun = 0
      i--
    }
  }
  return { distance: d[n][m], subs, ins, dels, maxInsRun }
}

function scoreClip(clip, hypothesis) {
  const refNorm = tokens(normalize(clip.ref))
  const hypNorm = tokens(normalize(hypothesis))
  const norm = align(refNorm, hypNorm)

  const refStrict = tokens(clip.ref.trim().replace(/\s+/g, ' '))
  const hypStrict = tokens(hypothesis.trim().replace(/\s+/g, ' '))
  const strict = align(refStrict, hypStrict)

  const refChars = [...normalize(clip.ref).replace(/ /g, '')]
  const hypChars = [...normalize(hypothesis).replace(/ /g, '')]

  const entitiesFound = clip.entities.filter((e) =>
    normalize(hypothesis).includes(normalize(e))
  ).length

  return {
    refTokens: refNorm.length,
    errors: norm.distance,
    wer: refNorm.length ? norm.distance / refNorm.length : hypNorm.length ? 1 : 0,
    subs: norm.subs,
    ins: norm.ins,
    dels: norm.dels,
    maxInsRun: norm.maxInsRun,
    strictRefTokens: refStrict.length,
    strictErrors: strict.distance,
    cerErrors: align(refChars, hypChars).distance,
    cerChars: refChars.length,
    entities: clip.entities.length,
    entitiesFound,
    hallucinated: clip.kind !== 'speech' && hypothesis.trim().length > 0,
    hallucChars: clip.kind !== 'speech' ? hypothesis.trim().length : 0
  }
}

// --- post-process replica for --stage full -------------------------------------
// Keep in sync with normaliseWhitespace/capitaliseFirst in
// src/main/postprocess/text-pipeline.ts (default settings: no filler removal,
// no replacements).
function postProcess(text) {
  const cleaned = text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/([,.;:!?]){2,}/g, '$1')
    .replace(/(^|[.!?]\s+)[,;:]\s*/g, '$1')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return cleaned ? cleaned[0].toUpperCase() + cleaned.slice(1) : cleaned
}

// --- server management ----------------------------------------------------------

function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') {
        const { port } = address
        server.close(() => resolvePort(port))
      } else {
        server.close(() => reject(new Error('no free port')))
      }
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startServer(modelPath, opts) {
  const port = await findFreePort()
  const args = [
    '--model',
    modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--inference-path',
    '/inference',
    '--no-timestamps',
    // v1.9.2 has no --no-context; --max-context 0 is the exact equivalent.
    '--max-context',
    '0',
    '--threads',
    String(opts.threads)
  ]
  if (!opts.gpu) args.push('--no-gpu')
  if (opts.vad) args.push('--vad', '--vad-model', join(RUNTIME, 'ggml-silero-v5.1.2.bin'))

  const child = spawn(join(RUNTIME, 'whisper-server.exe'), args, {
    cwd: RUNTIME,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (c) => {
    stderr = (stderr + c).slice(-4000)
  })
  let exited = false
  child.on('exit', () => {
    exited = true
  })
  const kill = () => {
    if (!exited) child.kill('SIGKILL')
  }
  process.on('exit', kill)
  process.on('SIGINT', () => {
    kill()
    process.exit(130)
  })

  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    if (exited) throw new Error(`whisper-server exited early.\n${stderr}`)
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) })
      return { port, kill, args }
    } catch {
      await sleep(150)
    }
  }
  kill()
  throw new Error('whisper-server did not become ready')
}

// --- streaming simulation -------------------------------------------------------
// Mirrors SilenceTracker + LiveTranscriber window planning. Keep the constants
// in sync with src/main/audio/silence-tracker.ts and settings-defaults.ts.

const STREAM_SIM = {
  frameMs: 32,
  speechRmsMin: 0.012,
  speechRmsMax: 0.05,
  floorRisePerFrame: 0.0004,
  silentPeak: 0.005,
  minSilenceMs: 600,
  minSpanMs: 4_000,
  maxWindowMs: 18_000,
  carryChars: 240
}

function pcmData(buf) {
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'data') return { dataStart: offset + 8, sampleCount: Math.floor(size / 2) }
    offset += 8 + size + (size % 2)
  }
  throw new Error('no data chunk')
}

function pcmToFloat(buf, { dataStart, sampleCount }) {
  const out = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) out[i] = buf.readInt16LE(dataStart + i * 2) / 32768
  return out
}

/**
 * Slices the original 16-bit PCM byte-for-byte, so a clip that fits one
 * window posts audio identical to the single-shot run — no re-quantization
 * noise in the comparison.
 */
function wavFromRange(buf, dataStart, startSample, endSample) {
  const data = buf.subarray(dataStart + startSample * 2, dataStart + endSample * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16_000, 24)
  header.writeUInt32LE(32_000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function peakOf(samples) {
  let peak = 0
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]))
  return peak
}

const samplesFor = (ms) => Math.max(1, Math.round((ms / 1000) * 16_000))

/** Frame RMS walk with the tracker's adaptive thresholds → quiet runs. */
function analyzeSilence(samples) {
  const frame = samplesFor(STREAM_SIM.frameMs)
  const minSilence = samplesFor(STREAM_SIM.minSilenceMs)
  const runs = []
  const frameLevels = []
  let noiseFloor = 0.003
  let openStart = null
  let openQuiet = 0
  let processed = 0
  for (let offset = 0; offset + frame <= samples.length; offset += frame) {
    let sum = 0
    for (let i = offset; i < offset + frame; i++) sum += samples[i] * samples[i]
    const level = Math.sqrt(sum / frame)
    const frameStart = processed
    processed += frame
    frameLevels.push(level)
    noiseFloor = Math.min(level, noiseFloor + STREAM_SIM.floorRisePerFrame)
    const speech = Math.min(
      STREAM_SIM.speechRmsMax,
      Math.max(STREAM_SIM.speechRmsMin, noiseFloor * 3.5)
    )
    if (level >= speech) {
      if (openStart !== null && openQuiet >= minSilence) {
        runs.push({ start: openStart, end: frameStart })
      }
      openStart = null
      openQuiet = 0
    } else if (level < speech / 2) {
      if (openStart === null) openStart = frameStart
      openQuiet += frame
    }
  }
  if (openStart !== null && openQuiet >= minSilence) runs.push({ start: openStart, end: processed })
  return { runs, frameLevels, frame }
}

/** Offline replay of LiveTranscriber.dueCut over the clip's timeline. */
function planCuts(samples, { runs, frameLevels, frame }) {
  const maxWindow = samplesFor(STREAM_SIM.maxWindowMs)
  const minSpan = samplesFor(STREAM_SIM.minSpanMs)
  const quietestPoint = (from, to) => {
    const first = Math.max(0, Math.floor(from / frame))
    const last = Math.min(frameLevels.length - 1, Math.floor(to / frame))
    let best = first
    for (let i = first; i <= last; i++) if (frameLevels[i] < frameLevels[best]) best = i
    return best * frame + Math.floor(frame / 2)
  }
  const cuts = []
  let windowStart = 0
  while (samples.length - windowStart > maxWindow) {
    const eligible = runs.filter((r) => (r.start + r.end) / 2 >= windowStart + minSpan)
    // The pause the pump would have seen when the window first overflowed...
    let cut = null
    for (const r of eligible) {
      if (r.end <= windowStart + maxWindow) cut = Math.round((r.start + r.end) / 2)
    }
    if (cut === null) {
      // ...else the first pause to complete before the 2x hard cap, else the
      // quietest frame once the cap is hit.
      const upcoming = eligible.find((r) => r.end <= windowStart + 2 * maxWindow)
      if (upcoming) cut = Math.round((upcoming.start + upcoming.end) / 2)
      else if (samples.length - windowStart > 2 * maxWindow)
        cut = quietestPoint(windowStart + minSpan, windowStart + 2 * maxWindow - minSpan)
      else break
    }
    if (cut === null || cut <= windowStart + minSpan) break
    cuts.push(cut)
    windowStart = cut
  }
  return cuts
}

function carryTail(text) {
  if (text.length <= STREAM_SIM.carryChars) return text
  return text.slice(-STREAM_SIM.carryChars).replace(/^\S*\s+/, '')
}

async function streamSimClip(wavBuf, request) {
  const pcm = pcmData(wavBuf)
  const samples = pcmToFloat(wavBuf, pcm)
  const cuts = planCuts(samples, analyzeSilence(samples))
  const boundaries = [...cuts, samples.length]
  const spans = []
  let prev = 0
  let carry = ''
  let totalMs = 0
  let tailMs = 0
  for (const boundary of boundaries) {
    let text = ''
    let elapsed = 0
    if (peakOf(samples.subarray(prev, boundary)) >= STREAM_SIM.silentPeak) {
      const result = await request(wavFromRange(wavBuf, pcm.dataStart, prev, boundary), carry)
      text = result.text
      elapsed = result.elapsedMs
    }
    totalMs += elapsed
    tailMs = elapsed
    if (text) {
      spans.push(text)
      carry = carryTail(text)
    }
    prev = boundary
  }
  return { text: spans.join(' '), spans: spans.length, totalMs, tailMs }
}

// --- run ---------------------------------------------------------------------------

function wavDurationMs(path) {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'data') return (size / 2 / 16_000) * 1000
    offset += 8 + size + (size % 2)
  }
  throw new Error(`${path}: no data chunk`)
}

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, idx)]
}

function sourceOf(clip) {
  const tags = clip.tags ?? []
  if (tags.includes('real')) return 'real'
  return 'tts'
}

// Stop→text wall clock as f(duration), for the wispr-parity Phase S gate (ST-601).
// In the harness "stop" is the moment the finished WAV is posted, so latency is
// the /inference round-trip; the app adds post-process + paste on top (~tens of ms).
const LATENCY_BUCKETS = [
  { bucket: '~5 s', maxMs: 10_000 },
  { bucket: '~30 s', maxMs: 45_000 },
  { bucket: '~60 s', maxMs: Number.POSITIVE_INFINITY }
]

function latencyByDuration(results) {
  let minMs = 0
  return LATENCY_BUCKETS.map(({ bucket, maxMs }) => {
    const latencies = results
      .filter((r) => r.kind === 'speech' && r.durationMs >= minMs && r.durationMs < maxMs)
      .map((r) => r.latency_ms)
      .sort((a, b) => a - b)
    minMs = maxMs
    return {
      bucket,
      clips: latencies.length,
      latency_p50_ms: percentile(latencies, 50),
      latency_max_ms: latencies.length ? latencies[latencies.length - 1] : 0
    }
  })
}

function aggregateOf(results) {
  if (!results.length) {
    return {
      wer: null,
      wer_strict: null,
      cer: null,
      entity_recall: null,
      halluc_clips: 0,
      halluc_chars: 0,
      insertion_burst_max: 0,
      rtf_p50: null,
      rtf_p95: null,
      clips: 0
    }
  }
  const speech = results.filter((r) => r.kind === 'speech')
  const gate = results.filter((r) => r.kind !== 'speech')
  const sum = (arr, f) => arr.reduce((acc, x) => acc + f(x), 0)
  const rtfs = speech.map((r) => r.elapsedMs / r.durationMs).sort((a, b) => a - b)
  const withEntities = speech.filter((r) => r.entities > 0)
  return {
    wer:
      sum(speech, (r) => r.errors) /
      Math.max(
        1,
        sum(speech, (r) => r.refTokens)
      ),
    wer_strict:
      sum(speech, (r) => r.strictErrors) /
      Math.max(
        1,
        sum(speech, (r) => r.strictRefTokens)
      ),
    cer:
      sum(speech, (r) => r.cerErrors) /
      Math.max(
        1,
        sum(speech, (r) => r.cerChars)
      ),
    entity_recall: withEntities.length
      ? sum(withEntities, (r) => r.entitiesFound) / sum(withEntities, (r) => r.entities)
      : null,
    halluc_clips: gate.filter((r) => r.hallucinated).length,
    halluc_chars: sum(gate, (r) => r.hallucChars),
    insertion_burst_max: Math.max(0, ...speech.map((r) => r.maxInsRun)),
    rtf_p50: percentile(rtfs, 50),
    rtf_p95: percentile(rtfs, 95),
    clips: results.length
  }
}

function parseArgs(argv) {
  const opts = { params: {}, stage: 'asr', threads: 8, gpu: true, vad: true }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--model') opts.model = argv[++i]
    else if (a === '--label') opts.label = argv[++i]
    else if (a === '--language') opts.language = argv[++i]
    else if (a === '--stage') opts.stage = argv[++i]
    else if (a === '--threads') opts.threads = Number(argv[++i])
    else if (a === '--no-gpu') opts.gpu = false
    else if (a === '--no-vad') opts.vad = false
    else if (a === '--sim') {
      opts.sim = argv[++i]
      if (opts.sim !== 'stream') throw new Error(`unknown sim mode: ${opts.sim}`)
    } else if (a === '--param') {
      const [k, v] = argv[++i].split('=')
      opts.params[k] = v
    } else throw new Error(`unknown argument: ${a}`)
  }
  return opts
}

async function run(argv) {
  const opts = parseArgs(argv)
  const settings = JSON.parse(readFileSync(join(USER_DATA, 'settings.json'), 'utf8'))
  const modelId = opts.model ?? settings.activeModelId
  if (!modelId) throw new Error('no model: pass --model or set an active model in the app')
  const modelPath = join(MODELS, `${modelId}.bin`)
  const label = opts.label ?? `${modelId}${opts.gpu ? '' : '-cpu'}${opts.sim ? '-stream' : ''}`

  const manifestRaw = readFileSync(join(CORPUS, 'manifest.jsonl'), 'utf8')
  const clips = manifestRaw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

  // Mirrors decodeParamsFrom() + the pipeline's fixed fields.
  const requestParams = {
    response_format: 'json',
    temperature: '0.0',
    no_timestamps: 'true',
    translate: 'false',
    beam_size: '2',
    no_speech_thold: '0.6',
    suppress_nst: 'true',
    entropy_thold: '2.4',
    logprob_thold: '-1.0',
    temperature_inc: '0.2',
    ...opts.params
  }

  console.log(`starting whisper-server: ${modelId} (gpu=${opts.gpu}, vad=${opts.vad})...`)
  const server = await startServer(modelPath, opts)
  console.log(`ready on :${server.port}, ${clips.length} clips\n`)

  const postWav = async (wavBytes, name, language, carry) => {
    const form = new FormData()
    form.append('file', new Blob([wavBytes], { type: 'audio/wav' }), name)
    form.append('language', language)
    for (const [k, v] of Object.entries(requestParams)) form.append(k, v)
    if (carry) {
      // Mirrors WhisperServerEngine: the carry rides as prompt and survives
      // whisper's own 30 s window rotation.
      form.append('prompt', carry)
      form.append('carry_initial_prompt', 'true')
    }
    const started = Date.now()
    const response = await fetch(`http://127.0.0.1:${server.port}/inference`, {
      method: 'POST',
      body: form
    })
    const elapsedMs = Date.now() - started
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
    const payload = await response.json()
    return { text: (payload.text ?? '').trim(), elapsedMs }
  }

  const results = []
  for (const clip of clips) {
    const wavPath = join(CORPUS, clip.audio)
    const audio = readFileSync(wavPath)
    const language = opts.language ?? clip.lang

    let text
    let elapsedMs
    let latencyMs
    let spans = 1
    if (opts.sim === 'stream') {
      const sim = await streamSimClip(audio, (bytes, carry) =>
        postWav(bytes, `${clip.id}.wav`, language, carry)
      )
      text = sim.text
      elapsedMs = sim.totalMs
      latencyMs = sim.tailMs
      spans = sim.spans
    } else {
      const single = await postWav(audio, `${clip.id}.wav`, language, '')
      text = single.text
      elapsedMs = single.elapsedMs
      latencyMs = single.elapsedMs
    }
    if (opts.stage === 'full') text = postProcess(text)

    const durationMs = wavDurationMs(wavPath)
    const score = scoreClip(clip, text)
    const source = sourceOf(clip)
    results.push({
      id: clip.id,
      kind: clip.kind,
      source,
      tags: clip.tags,
      text,
      elapsedMs,
      // Perceived stop→text: whole request single-shot, tail decode when
      // simulating the streaming path.
      latency_ms: latencyMs,
      spans,
      durationMs,
      ...score
    })
    const werStr =
      clip.kind === 'speech'
        ? `wer=${(score.wer * 100).toFixed(0).padStart(3)}%`
        : score.hallucinated
          ? 'HALLUCINATED'
          : 'clean       '
    const spanStr = opts.sim ? ` ${String(spans).padStart(2)}sp` : ''
    console.log(
      `${clip.id} ${clip.kind.padEnd(7)} ${werStr} ${String(latencyMs).padStart(6)}ms${spanStr}  ${text.slice(0, 60)}`
    )
  }
  server.kill()

  const ttsResults = results.filter((r) => r.source === 'tts')
  const realResults = results.filter((r) => r.source === 'real')
  const aggregate = aggregateOf(results)
  const bySource = {
    tts: aggregateOf(ttsResults),
    real: aggregateOf(realResults)
  }

  const manifestSha = createHash('sha256').update(manifestRaw).digest('hex').slice(0, 12)
  const report = {
    meta: {
      label,
      date: new Date().toISOString(),
      model: { id: modelId, bytes: statSync(modelPath).size },
      runtime: JSON.parse(readFileSync(join(RUNTIME, 'runtime.json'), 'utf8')),
      launchArgs: server.args.filter((a) => !a.includes('\\')),
      requestParams,
      stage: opts.stage,
      sim: opts.sim ? { mode: opts.sim, ...STREAM_SIM } : null,
      threads: opts.threads,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      corpus: {
        clips: clips.length,
        tts: ttsResults.length,
        real: realResults.length,
        manifestSha
      }
    },
    aggregate,
    bySource,
    latency_by_duration: latencyByDuration(results),
    clips: results
  }

  mkdirSync(REPORTS, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
  const file = join(REPORTS, `${stamp}-${label}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2), 'utf8')

  const printAggregate = (title, stats) => {
    console.log(`\n== ${title} ==`)
    console.log(`clips          ${stats.clips}`)
    if (!stats.clips) return
    const recall =
      stats.entity_recall === null ? 'n/a' : (stats.entity_recall * 100).toFixed(0) + '%'
    console.log(`wer            ${(stats.wer * 100).toFixed(1)}%`)
    console.log(`wer_strict     ${(stats.wer_strict * 100).toFixed(1)}%`)
    console.log(`cer            ${(stats.cer * 100).toFixed(1)}%`)
    console.log(`entity_recall  ${recall}`)
    console.log(`halluc_clips   ${stats.halluc_clips} (${stats.halluc_chars} chars)`)
    console.log(`insertion_max  ${stats.insertion_burst_max}`)
    console.log(`rtf p50/p95    ${stats.rtf_p50.toFixed(2)} / ${stats.rtf_p95.toFixed(2)}`)
  }

  printAggregate('aggregate', aggregate)
  printAggregate('tts', bySource.tts)
  printAggregate('real', bySource.real)

  console.log('\n== latency vs duration (stop→text) ==')
  for (const row of report.latency_by_duration) {
    if (!row.clips) continue
    console.log(
      `${row.bucket.padEnd(6)} clips=${String(row.clips).padStart(2)}  p50=${row.latency_p50_ms}ms  max=${row.latency_max_ms}ms`
    )
  }
  console.log(`report: ${file}`)
}

// --- diff ---------------------------------------------------------------------------

function diff(argv) {
  const [fileA, fileB] = argv
  if (!fileA || !fileB) throw new Error('usage: eval.mjs diff <a.json> <b.json>')
  const a = JSON.parse(readFileSync(fileA, 'utf8'))
  const b = JSON.parse(readFileSync(fileB, 'utf8'))
  console.log(`A: ${a.meta.label} (${a.meta.date})`)
  console.log(`B: ${b.meta.label} (${b.meta.date})`)
  if (a.meta.corpus.manifestSha !== b.meta.corpus.manifestSha) {
    console.log('WARNING: different corpus revisions, comparison is not meaningful')
  }
  console.log('\n== aggregate deltas (B - A) ==')
  for (const key of Object.keys(a.aggregate)) {
    const va = a.aggregate[key]
    const vb = b.aggregate[key]
    if (typeof va !== 'number' || typeof vb !== 'number') continue
    const delta = vb - va
    const arrow = delta === 0 ? ' ' : delta < 0 ? '▼' : '▲'
    console.log(
      `${key.padEnd(20)} ${va.toFixed(3).padStart(8)} -> ${vb.toFixed(3).padStart(8)}  ${arrow} ${delta.toFixed(3)}`
    )
  }
  const byId = new Map(a.clips.map((c) => [c.id, c]))
  const regressions = b.clips
    .filter((c) => c.kind === 'speech' && byId.has(c.id))
    .map((c) => ({ id: c.id, was: byId.get(c.id).wer, now: c.wer, text: c.text }))
    .filter((c) => c.now !== c.was)
    .sort((x, y) => y.now - y.was - (x.now - x.was))
  if (regressions.length) {
    console.log('\n== per-clip changes (worst first) ==')
    for (const r of regressions) {
      console.log(
        `${r.id}  ${(r.was * 100).toFixed(0)}% -> ${(r.now * 100).toFixed(0)}%  ${r.text.slice(0, 60)}`
      )
    }
  } else {
    console.log('\nno per-clip WER changes')
  }
}

// --- entry --------------------------------------------------------------------------

const [command, ...rest] = process.argv.slice(2)
try {
  if (command === 'run') await run(rest)
  else if (command === 'diff') diff(rest)
  else {
    console.log('usage: node scripts/eval.mjs run [options] | diff <a> <b>')
    process.exit(2)
  }
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
