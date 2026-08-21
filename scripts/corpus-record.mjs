// Real-voice corpus intake for ST-101. TTS clips stay in the manifest with a
// `tts` tag; this script adds `real` recordings without regenerating them.
//
// Audio is gitignored. Record with Sound Recorder or Audacity into
// eval/corpus/raw/<id>.wav (any common format), then import. The import path
// is the one a later session can rerun; interactive capture is optional.
//
// Usage:
//   node scripts/corpus-record.mjs list
//   node scripts/corpus-record.mjs status
//   node scripts/corpus-record.mjs import [raw-dir]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const CORPUS = join(ROOT, 'eval', 'corpus')
const AUDIO = join(CORPUS, 'audio')
const RAW = join(CORPUS, 'raw')
const MANIFEST = join(CORPUS, 'manifest.jsonl')
const PREP = join(ROOT, 'scripts', 'corpus-prep.mjs')

const BUCKETS = ['normal', 'short', 'jargon', 'code-switch', 'degraded', 'immediate', 'gate']

/**
 * Script of clips to record on the user's own mic. Same refs as the TTS set
 * where they overlap, so reports can split real-vs-tts on identical text.
 * New refs fill buckets the v0 TTS set never covered.
 *
 * @type {{id:string,kind:'speech'|'silence'|'noise',lang:string,ref:string,entities:string[],tags:string[],hint:string}[]}
 */
const REAL_CLIPS = [
  // -- normal FR dictation ---------------------------------------------------
  {
    id: '0030',
    kind: 'speech',
    lang: 'fr',
    ref: 'Bonjour, est-ce que tu peux préparer le compte rendu de la réunion de ce matin ?',
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0031',
    kind: 'speech',
    lang: 'fr',
    ref: "Je pense qu'on devrait déplacer la mise en production à jeudi prochain.",
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0032',
    kind: 'speech',
    lang: 'fr',
    ref: 'Merci pour ton retour, je corrige le document et je te le renvoie avant midi.',
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0033',
    kind: 'speech',
    lang: 'fr',
    ref: 'Le client souhaite ajouter une page de statistiques avec un export au format CSV.',
    entities: ['CSV'],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0034',
    kind: 'speech',
    lang: 'fr',
    ref: "N'oublie pas de vérifier les droits d'accès avant de partager le dossier.",
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0035',
    kind: 'speech',
    lang: 'fr',
    ref: "La facture du mois de juillet a été envoyée hier en fin d'après-midi.",
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0036',
    kind: 'speech',
    lang: 'fr',
    ref: "On se retrouve demain à quatorze heures trente pour faire le point sur l'avancement.",
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  {
    id: '0037',
    kind: 'speech',
    lang: 'fr',
    ref: 'Peux-tu relancer le fournisseur au sujet de la commande en retard ?',
    entities: [],
    tags: ['normal'],
    hint: 'Usual mic, 5-20 s, natural pace.'
  },
  // -- very short ------------------------------------------------------------
  {
    id: '0038',
    kind: 'speech',
    lang: 'fr',
    ref: 'Oui.',
    entities: [],
    tags: ['short'],
    hint: 'One word. Release as soon as it is said.'
  },
  {
    id: '0039',
    kind: 'speech',
    lang: 'fr',
    ref: "D'accord.",
    entities: [],
    tags: ['short'],
    hint: 'One short phrase, 1-3 s.'
  },
  {
    id: '0040',
    kind: 'speech',
    lang: 'fr',
    ref: 'Annule ça.',
    entities: [],
    tags: ['short'],
    hint: 'One short phrase, 1-3 s.'
  },
  {
    id: '0041',
    kind: 'speech',
    lang: 'fr',
    ref: 'Envoie le message.',
    entities: [],
    tags: ['short'],
    hint: 'One short phrase, 1-3 s.'
  },
  {
    id: '0042',
    kind: 'speech',
    lang: 'fr',
    ref: 'Stop.',
    entities: [],
    tags: ['short'],
    hint: 'One word. Release as soon as it is said.'
  },
  // -- jargon / proper nouns -------------------------------------------------
  {
    id: '0043',
    kind: 'speech',
    lang: 'fr',
    ref: "L'application WinkInk transcrit la voix en texte localement.",
    entities: ['WinkInk'],
    tags: ['jargon'],
    hint: 'Pronounce each proper noun the way you actually say it.'
  },
  {
    id: '0044',
    kind: 'speech',
    lang: 'fr',
    ref: 'Chez Kietus, on déploie Alomelis sur la préproduction ce soir.',
    entities: ['Kietus', 'Alomelis'],
    tags: ['jargon'],
    hint: 'Pronounce each proper noun the way you actually say it.'
  },
  {
    id: '0045',
    kind: 'speech',
    lang: 'fr',
    ref: "Le projet utilise TypeScript et Electron pour l'interface.",
    entities: ['TypeScript', 'Electron'],
    tags: ['jargon'],
    hint: 'Pronounce each proper noun the way you actually say it.'
  },
  {
    id: '0046',
    kind: 'speech',
    lang: 'fr',
    ref: 'Le moteur whisper tourne sur le GPU avec le runtime CUDA.',
    entities: ['whisper', 'CUDA'],
    tags: ['jargon'],
    hint: 'Pronounce each proper noun the way you actually say it.'
  },
  {
    id: '0047',
    kind: 'speech',
    lang: 'fr',
    ref: 'Ouvre le monorepo Nx et lance le build de la librairie partagée.',
    entities: ['Nx'],
    tags: ['jargon'],
    hint: 'Pronounce each proper noun the way you actually say it.'
  },
  {
    id: '0048',
    kind: 'speech',
    lang: 'fr',
    ref: 'Le ticket Azure DevOps 4812 est bloqué sur la pull request du bridge.',
    entities: ['Azure DevOps'],
    tags: ['jargon'],
    hint: 'Pronounce each proper noun the way you actually say it.'
  },
  // -- FR/EN code-switching --------------------------------------------------
  {
    id: '0049',
    kind: 'speech',
    lang: 'fr',
    ref: "J'ai ouvert une pull request pour le fix du clipboard, tu peux review ?",
    entities: ['pull request'],
    tags: ['code-switch'],
    hint: 'Keep the English words in English, do not translate them.'
  },
  {
    id: '0050',
    kind: 'speech',
    lang: 'fr',
    ref: 'Le sprint review est décalé, on fera la démo pendant le daily de vendredi.',
    entities: [],
    tags: ['code-switch'],
    hint: 'Keep the English words in English, do not translate them.'
  },
  {
    id: '0051',
    kind: 'speech',
    lang: 'fr',
    ref: "Ce feature flag reste désactivé en production jusqu'à la fin du rollout.",
    entities: [],
    tags: ['code-switch'],
    hint: 'Keep the English words in English, do not translate them.'
  },
  {
    id: '0052',
    kind: 'speech',
    lang: 'fr',
    ref: 'Je push sur main après le rebase, le CI doit rester green.',
    entities: [],
    tags: ['code-switch'],
    hint: 'Keep the English words in English, do not translate them.'
  },
  // -- degraded capture ------------------------------------------------------
  {
    id: '0053',
    kind: 'speech',
    lang: 'fr',
    ref: 'Il faudra prévoir une sauvegarde complète avant la migration du serveur.',
    entities: [],
    tags: ['degraded'],
    hint: 'Fan or HVAC on nearby. Same distance as a normal session.'
  },
  {
    id: '0054',
    kind: 'speech',
    lang: 'fr',
    ref: 'Le rapport annuel doit être relu par deux personnes avant publication.',
    entities: [],
    tags: ['degraded'],
    hint: 'Sit farther from the mic than usual, still intelligible.'
  },
  {
    id: '0055',
    kind: 'speech',
    lang: 'fr',
    ref: 'Peux-tu relancer le fournisseur au sujet de la commande en retard ?',
    entities: [],
    tags: ['degraded'],
    hint: 'Whisper. Still the full sentence, just quiet.'
  },
  // -- speech starting immediately ------------------------------------------
  {
    id: '0056',
    kind: 'speech',
    lang: 'fr',
    ref: "Oui c'est noté.",
    entities: [],
    tags: ['immediate'],
    hint: 'Start speaking the instant the recording starts. No breath-in.'
  },
  {
    id: '0057',
    kind: 'speech',
    lang: 'fr',
    ref: 'Annule ça.',
    entities: [],
    tags: ['immediate'],
    hint: 'Start speaking the instant the recording starts. No breath-in.'
  },
  // -- hallucination gates (mic open, no speech) -----------------------------
  {
    id: '0058',
    kind: 'silence',
    lang: 'fr',
    ref: '',
    entities: [],
    tags: ['gate'],
    hint: '2 s of room silence. Mic open, do not speak.'
  },
  {
    id: '0059',
    kind: 'silence',
    lang: 'fr',
    ref: '',
    entities: [],
    tags: ['gate'],
    hint: '5 s of room silence. Mic open, do not speak.'
  },
  {
    id: '0060',
    kind: 'noise',
    lang: 'fr',
    ref: '',
    entities: [],
    tags: ['gate'],
    hint: '2 s of keyboard or street noise. No speech.'
  },
  {
    id: '0061',
    kind: 'noise',
    lang: 'fr',
    ref: '',
    entities: [],
    tags: ['gate'],
    hint: '5 s of keyboard or street noise. No speech.'
  }
]

function loadManifest() {
  if (!existsSync(MANIFEST)) return []
  return readFileSync(MANIFEST, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function writeManifest(clips) {
  writeFileSync(MANIFEST, clips.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8')
}

function sourceOf(clip) {
  const tags = clip.tags ?? []
  if (tags.includes('real')) return 'real'
  return 'tts'
}

function bucketOf(clip) {
  const tags = clip.tags ?? []
  if (tags.includes('gate') || clip.kind === 'silence' || clip.kind === 'noise') return 'gate'
  return BUCKETS.find((b) => b !== 'gate' && tags.includes(b)) ?? 'other'
}

function clipWav(id) {
  return join(AUDIO, `${id}.wav`)
}

function findRaw(rawDir, id) {
  const wav = join(rawDir, `${id}.wav`)
  if (existsSync(wav)) return wav
  const candidates = ['.mp3', '.m4a', '.flac', '.ogg', '.aac', '.wma']
  for (const ext of candidates) {
    const path = join(rawDir, `${id}${ext}`)
    if (existsSync(path)) return path
  }
  return null
}

function status() {
  const clips = loadManifest()
  const tts = clips.filter((c) => sourceOf(c) === 'tts')
  const real = clips.filter((c) => sourceOf(c) === 'real')
  const wavPresent = REAL_CLIPS.filter((c) => existsSync(clipWav(c.id)))
  const realByBucket = Object.fromEntries(BUCKETS.map((b) => [b, 0]))
  for (const clip of real) {
    const bucket = bucketOf(clip)
    if (bucket in realByBucket) realByBucket[bucket]++
  }
  const missingBuckets = BUCKETS.filter((b) => realByBucket[b] === 0)
  console.log(`tts clips in manifest:  ${tts.length}`)
  console.log(`real clips in manifest: ${real.length} (need ≥ 30)`)
  console.log(`scripted real clips:    ${REAL_CLIPS.length}`)
  console.log(`scripted wav on disk:   ${wavPresent.length}`)
  console.log('real per bucket:')
  for (const bucket of BUCKETS) {
    const scripted = REAL_CLIPS.filter((c) => bucketOf(c) === bucket).length
    console.log(`  ${bucket.padEnd(12)} ${String(realByBucket[bucket]).padStart(2)} / ${scripted}`)
  }
  if (missingBuckets.length) {
    console.log(`buckets with no real clip: ${missingBuckets.join(', ')}`)
  }
  const ok = real.length >= 30 && missingBuckets.length === 0
  if (!ok) {
    console.log(
      `ST-101 incomplete. Record into ${RAW}\\<id>.wav then: node scripts/corpus-record.mjs import`
    )
  }
  return ok
}

function list() {
  console.log(`${REAL_CLIPS.length} clips to record into ${RAW}\\<id>.wav\n`)
  for (const clip of REAL_CLIPS) {
    const has = existsSync(clipWav(clip.id)) ? 'have' : 'need'
    const preview = clip.ref || `(${clip.kind})`
    console.log(`${clip.id}  [${has}]  ${bucketOf(clip)}`)
    console.log(`       ${preview}`)
    console.log(`       ${clip.hint}`)
  }
}

function importRaw(rawDir) {
  if (!existsSync(rawDir)) throw new Error(`${rawDir}: directory not found`)
  mkdirSync(AUDIO, { recursive: true })
  const clips = loadManifest()
  const byId = new Map(clips.map((c) => [c.id, c]))
  let imported = 0
  for (const spec of REAL_CLIPS) {
    const raw = findRaw(rawDir, spec.id)
    if (!raw) continue
    const out = clipWav(spec.id)
    execFileSync('node', [PREP, raw, out], { stdio: 'inherit' })
    byId.set(spec.id, {
      id: spec.id,
      audio: `audio/${spec.id}.wav`,
      kind: spec.kind,
      lang: spec.lang,
      ref: spec.ref,
      entities: spec.entities,
      tags: [...spec.tags, 'real']
    })
    imported++
    console.log(`imported ${spec.id} from ${basename(raw)}`)
  }
  if (!imported) throw new Error(`${rawDir}: no files matching scripted ids (0030.wav … 0061.wav)`)
  const scriptedIds = new Set(REAL_CLIPS.map((c) => c.id))
  const tts = clips.filter((c) => sourceOf(c) === 'tts' && !scriptedIds.has(c.id))
  const scriptedReal = REAL_CLIPS.map((spec) => byId.get(spec.id)).filter(
    (c) => c && sourceOf(c) === 'real'
  )
  const extraReal = clips.filter((c) => sourceOf(c) === 'real' && !scriptedIds.has(c.id))
  writeManifest([...tts, ...scriptedReal, ...extraReal])
  console.log(`OK: ${imported} real clip(s) imported`)
}

const [command, ...rest] = process.argv.slice(2)
try {
  if (command === 'list') list()
  else if (command === 'status') process.exit(status() ? 0 : 2)
  else if (command === 'import') importRaw(resolve(rest[0] ?? RAW))
  else {
    console.log(
      'usage: node scripts/corpus-record.mjs list | status | import [raw-dir]'
    )
    process.exit(2)
  }
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
