// Generates the v0 evaluation corpus: SAPI text-to-speech for speech clips,
// synthetic silence and white noise for the hallucination gate.
//
// TTS clips are CLEAN audio -- they exercise the pipeline and give stable
// regression numbers, but they do not represent a real microphone. Replace or
// augment them with real recordings over time (see docs/quality-roadmap.md).
//
// Usage: node scripts/corpus-gen.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const CORPUS = join(ROOT, 'eval', 'corpus')
const AUDIO = join(CORPUS, 'audio')

const SAMPLE_RATE = 16_000

/** @type {{id:string,kind:'speech'|'silence'|'noise',lang:string,ref:string,entities:string[],tags:string[],seconds?:number}[]} */
const CLIPS = [
  // -- normal dictation ------------------------------------------------------
  { id: '0001', kind: 'speech', lang: 'fr', ref: "Bonjour, est-ce que tu peux préparer le compte rendu de la réunion de ce matin ?", entities: [], tags: ['normal'] },
  { id: '0002', kind: 'speech', lang: 'fr', ref: "Je pense qu'on devrait déplacer la mise en production à jeudi prochain.", entities: [], tags: ['normal'] },
  { id: '0003', kind: 'speech', lang: 'fr', ref: "Merci pour ton retour, je corrige le document et je te le renvoie avant midi.", entities: [], tags: ['normal'] },
  { id: '0004', kind: 'speech', lang: 'fr', ref: "Le client souhaite ajouter une page de statistiques avec un export au format CSV.", entities: ['CSV'], tags: ['normal'] },
  { id: '0005', kind: 'speech', lang: 'fr', ref: "N'oublie pas de vérifier les droits d'accès avant de partager le dossier.", entities: [], tags: ['normal'] },
  { id: '0006', kind: 'speech', lang: 'fr', ref: "La facture du mois de juillet a été envoyée hier en fin d'après-midi.", entities: [], tags: ['normal'] },
  { id: '0007', kind: 'speech', lang: 'fr', ref: "On se retrouve demain à quatorze heures trente pour faire le point sur l'avancement.", entities: [], tags: ['normal', 'numbers'] },
  { id: '0008', kind: 'speech', lang: 'fr', ref: "Peux-tu relancer le fournisseur au sujet de la commande en retard ?", entities: [], tags: ['normal'] },
  { id: '0009', kind: 'speech', lang: 'fr', ref: "Il faudra prévoir une sauvegarde complète avant la migration du serveur.", entities: [], tags: ['normal'] },
  { id: '0010', kind: 'speech', lang: 'fr', ref: "Le rapport annuel doit être relu par deux personnes avant publication.", entities: [], tags: ['normal'] },
  // -- very short: worst case for language detection --------------------------
  { id: '0011', kind: 'speech', lang: 'fr', ref: 'Oui.', entities: [], tags: ['short'] },
  { id: '0012', kind: 'speech', lang: 'fr', ref: "D'accord.", entities: [], tags: ['short'] },
  { id: '0013', kind: 'speech', lang: 'fr', ref: 'Annule ça.', entities: [], tags: ['short'] },
  { id: '0014', kind: 'speech', lang: 'fr', ref: 'Envoie le message.', entities: [], tags: ['short'] },
  // -- jargon and proper nouns -------------------------------------------------
  { id: '0015', kind: 'speech', lang: 'fr', ref: "L'application WinkInk transcrit la voix en texte localement.", entities: ['WinkInk'], tags: ['jargon'] },
  { id: '0016', kind: 'speech', lang: 'fr', ref: 'Chez Kietus, on déploie Alomelis sur la préproduction ce soir.', entities: ['Kietus', 'Alomelis'], tags: ['jargon'] },
  { id: '0017', kind: 'speech', lang: 'fr', ref: "Le projet utilise TypeScript et Electron pour l'interface.", entities: ['TypeScript', 'Electron'], tags: ['jargon'] },
  { id: '0018', kind: 'speech', lang: 'fr', ref: 'Le moteur whisper tourne sur le GPU avec le runtime CUDA.', entities: ['whisper', 'CUDA'], tags: ['jargon'] },
  { id: '0019', kind: 'speech', lang: 'fr', ref: 'Ouvre le monorepo Nx et lance le build de la librairie partagée.', entities: ['Nx'], tags: ['jargon'] },
  // -- French/English code-switching ------------------------------------------
  { id: '0020', kind: 'speech', lang: 'fr', ref: "J'ai ouvert une pull request pour le fix du clipboard, tu peux review ?", entities: ['pull request'], tags: ['code-switch'] },
  { id: '0021', kind: 'speech', lang: 'fr', ref: 'Le sprint review est décalé, on fera la démo pendant le daily de vendredi.', entities: [], tags: ['code-switch'] },
  { id: '0022', kind: 'speech', lang: 'fr', ref: "Ce feature flag reste désactivé en production jusqu'à la fin du rollout.", entities: [], tags: ['code-switch'] },
  // -- hallucination gate ------------------------------------------------------
  { id: '0023', kind: 'silence', lang: 'fr', ref: '', entities: [], tags: ['gate'], seconds: 2 },
  { id: '0024', kind: 'silence', lang: 'fr', ref: '', entities: [], tags: ['gate'], seconds: 5 },
  { id: '0025', kind: 'noise', lang: 'fr', ref: '', entities: [], tags: ['gate'], seconds: 2 },
  { id: '0026', kind: 'noise', lang: 'fr', ref: '', entities: [], tags: ['gate'], seconds: 5 }
]

/**
 * Long-dictation bucket (wispr-parity Phase S.1): spliced from the normal
 * sentences with real silence gaps, so stop-to-text latency can be measured as
 * a function of duration and Phase S has natural pause boundaries to segment.
 */
const LONG_CLIPS = [
  { id: '0027', from: ['0001', '0002', '0003', '0004'], pauseMs: 700, tags: ['long'] },
  { id: '0028', from: ['0001', '0002', '0003', '0004', '0005', '0006', '0007'], pauseMs: 800, tags: ['long'] },
  { id: '0029', from: ['0001', '0002', '0003', '0004', '0005', '0006', '0007', '0008', '0009', '0010'], pauseMs: 800, tags: ['long'] }
]

// --- WAV helpers -------------------------------------------------------------

function wavFromSamples(samples) {
  const header = Buffer.alloc(44)
  const dataSize = samples.length * 2
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataSize, 40)
  const body = Buffer.alloc(dataSize)
  for (let i = 0; i < samples.length; i++) body.writeInt16LE(samples[i], i * 2)
  return Buffer.concat([header, body])
}

/** Deterministic PRNG so the noise clips are identical on every regeneration. */
function mulberry32(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function silence(seconds) {
  return new Int16Array(SAMPLE_RATE * seconds)
}

function whiteNoise(seconds, seed) {
  const random = mulberry32(seed)
  const samples = new Int16Array(SAMPLE_RATE * seconds)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.round((random() * 2 - 1) * 1500)
  }
  return samples
}

/** Asserts the fmt chunk says 16 kHz mono s16le; SAPI format types are magic numbers. */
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

// --- generation ---------------------------------------------------------------

mkdirSync(AUDIO, { recursive: true })

const speechJobs = CLIPS.filter((c) => c.kind === 'speech').map((c) => ({
  out: join(AUDIO, `${c.id}.wav`),
  text: c.ref,
  lang: c.lang
}))

const jobsFile = join(AUDIO, '_tts-jobs.json')
// BOM required: Windows PowerShell 5.1 reads BOM-less files as ANSI, which
// turns every UTF-8 accent into mojibake the TTS then speaks aloud
// ("é" -> "Ã©" -> Hortense saying "symbole copyright").
writeFileSync(jobsFile, '﻿' + JSON.stringify(speechJobs), 'utf8')

// SAPI via COM works identically in Windows PowerShell 5.1 and pwsh; COM is
// used (not System.Speech) so no assembly loading is involved.
// SPSTREAMFORMAT 18 = SPSF_16kHz16BitMono; voices silently renegotiate the
// stream format unless AllowAudioOutputFormatChangesOnNextSet is false.
// verifyWav() below double-checks the result.
const psScript = `
$ErrorActionPreference = 'Stop'
$jobs = Get-Content -Raw '${jobsFile.replace(/\\/g, '\\\\').replace(/'/g, "''")}' | ConvertFrom-Json
$voice = New-Object -ComObject SAPI.SpVoice
$voice.AllowAudioOutputFormatChangesOnNextSet = $false
$voices = $voice.GetVoices()
$byLang = @{}
for ($i = 0; $i -lt $voices.Count; $i++) {
  $v = $voices.Item($i)
  $langId = $v.GetAttribute('Language')
  if ($langId -match '40C' -and -not $byLang['fr']) { $byLang['fr'] = $v }
  if ($langId -match '409' -and -not $byLang['en']) { $byLang['en'] = $v }
}
foreach ($job in $jobs) {
  if ($byLang[$job.lang]) { $voice.Voice = $byLang[$job.lang] }
  else { Write-Output "WARN no voice for lang $($job.lang), using default" }
  $fs = New-Object -ComObject SAPI.SpFileStream
  $fs.Format.Type = 18
  $fs.Open($job.out, 3, $false)
  $voice.AudioOutputStream = $fs
  [void]$voice.Speak($job.text)
  $fs.Close()
}
Write-Output "VOICES fr=$($byLang['fr'].GetDescription()) en=$($byLang['en'].GetDescription())"
`

console.log(`Synthesising ${speechJobs.length} speech clips via SAPI...`)
const psOut = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
  encoding: 'utf8'
})
console.log(psOut.trim())

for (const clip of CLIPS) {
  const path = join(AUDIO, `${clip.id}.wav`)
  if (clip.kind === 'silence') {
    writeFileSync(path, wavFromSamples(silence(clip.seconds)))
  } else if (clip.kind === 'noise') {
    writeFileSync(path, wavFromSamples(whiteNoise(clip.seconds, Number(clip.id))))
  }
  verifyWav(path)
}

function readWavSamples(path) {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'data') {
      const samples = new Int16Array(size / 2)
      for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(offset + 8 + i * 2)
      return samples
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`${path}: no data chunk`)
}

const longRecords = LONG_CLIPS.map((spec) => {
  const gap = new Int16Array((SAMPLE_RATE * spec.pauseMs) / 1000)
  const parts = []
  const refs = []
  for (const id of spec.from) {
    if (parts.length) parts.push(gap)
    parts.push(readWavSamples(join(AUDIO, `${id}.wav`)))
    refs.push(CLIPS.find((c) => c.id === id).ref)
  }
  const total = parts.reduce((n, p) => n + p.length, 0)
  const joined = new Int16Array(total)
  let cursor = 0
  for (const part of parts) {
    joined.set(part, cursor)
    cursor += part.length
  }
  writeFileSync(join(AUDIO, `${spec.id}.wav`), wavFromSamples(joined))
  verifyWav(join(AUDIO, `${spec.id}.wav`))
  return {
    id: spec.id,
    audio: `audio/${spec.id}.wav`,
    kind: 'speech',
    lang: 'fr',
    ref: refs.join(' '),
    entities: [],
    tags: [...spec.tags, 'tts'],
    seconds: Math.round(total / SAMPLE_RATE)
  }
})

function existingRealRecords() {
  const path = join(CORPUS, 'manifest.jsonl')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((c) => Array.isArray(c.tags) && c.tags.includes('real'))
}

const realRecords = existingRealRecords()
const manifest = [
  ...CLIPS.map((c) => ({
    id: c.id,
    audio: `audio/${c.id}.wav`,
    kind: c.kind,
    lang: c.lang,
    ref: c.ref,
    entities: c.entities,
    tags: [...c.tags, 'tts']
  })),
  ...longRecords,
  ...realRecords
]
  .map((c) => JSON.stringify(c))
  .join('\n')
writeFileSync(join(CORPUS, 'manifest.jsonl'), manifest + '\n', 'utf8')

console.log(
  `OK: ${CLIPS.length + LONG_CLIPS.length} tts clips in ${AUDIO} ` +
    `(long: ${longRecords.map((r) => `${r.id}=${r.seconds}s`).join(', ')}), ` +
    `${realRecords.length} real clip(s) preserved, manifest written.`
)
