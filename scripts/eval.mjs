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
//   node scripts/eval.mjs diff <reportA.json> <reportB.json>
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
    '--model', modelPath,
    '--host', '127.0.0.1',
    '--port', String(port),
    '--inference-path', '/inference',
    '--no-timestamps',
    // v1.9.2 has no --no-context; --max-context 0 is the exact equivalent.
    '--max-context', '0',
    '--threads', String(opts.threads)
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
    else if (a === '--param') {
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
  const label = opts.label ?? `${modelId}${opts.gpu ? '' : '-cpu'}`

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

  const results = []
  for (const clip of clips) {
    const wavPath = join(CORPUS, clip.audio)
    const audio = readFileSync(wavPath)
    const form = new FormData()
    form.append('file', new Blob([audio], { type: 'audio/wav' }), `${clip.id}.wav`)
    form.append('language', opts.language ?? clip.lang)
    for (const [k, v] of Object.entries(requestParams)) form.append(k, v)

    const started = Date.now()
    const response = await fetch(`http://127.0.0.1:${server.port}/inference`, {
      method: 'POST',
      body: form
    })
    const elapsedMs = Date.now() - started
    if (!response.ok) throw new Error(`clip ${clip.id}: HTTP ${response.status}`)
    const payload = await response.json()
    let text = (payload.text ?? '').trim()
    if (opts.stage === 'full') text = postProcess(text)

    const durationMs = wavDurationMs(wavPath)
    const score = scoreClip(clip, text)
    results.push({ id: clip.id, kind: clip.kind, tags: clip.tags, text, elapsedMs, durationMs, ...score })
    const werStr = clip.kind === 'speech' ? `wer=${(score.wer * 100).toFixed(0).padStart(3)}%` : score.hallucinated ? 'HALLUCINATED' : 'clean       '
    console.log(`${clip.id} ${clip.kind.padEnd(7)} ${werStr} ${String(elapsedMs).padStart(6)}ms  ${text.slice(0, 60)}`)
  }
  server.kill()

  // -- aggregates ----------------------------------------------------------------
  const speech = results.filter((r) => r.kind === 'speech')
  const gate = results.filter((r) => r.kind !== 'speech')
  const sum = (arr, f) => arr.reduce((acc, x) => acc + f(x), 0)
  const rtfs = speech.map((r) => r.elapsedMs / r.durationMs).sort((a, b) => a - b)
  const withEntities = speech.filter((r) => r.entities > 0)

  const aggregate = {
    wer: sum(speech, (r) => r.errors) / Math.max(1, sum(speech, (r) => r.refTokens)),
    wer_strict: sum(speech, (r) => r.strictErrors) / Math.max(1, sum(speech, (r) => r.strictRefTokens)),
    cer: sum(speech, (r) => r.cerErrors) / Math.max(1, sum(speech, (r) => r.cerChars)),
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
      threads: opts.threads,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      corpus: { clips: clips.length, manifestSha }
    },
    aggregate,
    clips: results
  }

  mkdirSync(REPORTS, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
  const file = join(REPORTS, `${stamp}-${label}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2), 'utf8')

  console.log('\n== aggregate ==')
  console.log(`wer            ${(aggregate.wer * 100).toFixed(1)}%`)
  console.log(`wer_strict     ${(aggregate.wer_strict * 100).toFixed(1)}%`)
  console.log(`cer            ${(aggregate.cer * 100).toFixed(1)}%`)
  console.log(`entity_recall  ${aggregate.entity_recall === null ? 'n/a' : (aggregate.entity_recall * 100).toFixed(0) + '%'}`)
  console.log(`halluc_clips   ${aggregate.halluc_clips} (${aggregate.halluc_chars} chars)`)
  console.log(`insertion_max  ${aggregate.insertion_burst_max}`)
  console.log(`rtf p50/p95    ${aggregate.rtf_p50.toFixed(2)} / ${aggregate.rtf_p95.toFixed(2)}`)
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
    console.log(`${key.padEnd(20)} ${va.toFixed(3).padStart(8)} -> ${vb.toFixed(3).padStart(8)}  ${arrow} ${delta.toFixed(3)}`)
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
      console.log(`${r.id}  ${(r.was * 100).toFixed(0)}% -> ${(r.now * 100).toFixed(0)}%  ${r.text.slice(0, 60)}`)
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
