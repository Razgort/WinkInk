# WinkInk — Quality Roadmap

Sequenced plan to reach a *measured* transcription pipeline. The ordering is
deliberate: nothing after Phase 1 should be tuned by feel.

**Status (2026-08-21 evening, aligned with stories.md).** The dictation loop
ships: whisper-server v1.9.2 sidecar with VAD, CUDA runtime verified on the
Blackwell GPU (PTX JIT), sha256-verified downloads, `large-v3-turbo-q8_0`
active, language pinned `fr`, decoder fallback ladder plus `--max-context 0`,
prompt budget, and delivery hardening (focus verification, UIPI detection,
modifier-release gate, clipboard sequence-number restore, Win+V exclusion).
Eval harness v0 exists with a 29-clip TTS set plus 32 real-voice clips and
split reports. ST-101 and ST-201 are done on disk (decoder profile unchanged
after the one-axis sweep). ST-203 settings knobs and ST-301 per-app paste
chords are in the tree. Still open, in the order stories.md gives: ST-302
delivery gate run (needs a live Terminal paste check for ST-301 AC), then
Phase 4/5. Phase S code is in the working tree and is not closed. Three of
the five open questions are answered — see the bottom section.

**Original state (2026-08-21 am), for context.** Scaffold only; the entry
points named in `electron.vite.config.ts` did not exist and `npm run dev` did
not boot.

**How to read a phase.** Each has a goal, tasks with stable IDs, an exit gate
that is a *number or a checklist*, and a rough solo-dev effort. A phase is not
done because the code exists; it is done when its gate passes.

| Phase | Theme | Effort | Blocks |
|---|---|---|---|
| 0 | Engine boundary + whisper runtime, headless | 2–3 d | 1, 2 |
| 1 | Eval harness + corpus v0 | 2–3 d | 2, 4, 5 |
| 2 | Server launch profile, swept | 1.5 d | — |
| 3 | App vertical slice + delivery reliability | 4–6 d | 4 |
| 4 | Capture latency, then opt-in pre-roll | 1–2 d | — |
| 5 | Per-request dictionary + FR phonetic pass | 2–3 d | — |
| 6 | Draft/refine | deferred | — |

---

## Phase 0 — Engine boundary and headless runtime

**Goal.** A function `transcribe(wavPath, params) => { text, ms }` that runs
under plain `node`/`tsx`, with no Electron in the import graph. This is the
prerequisite for Phase 1; without it the harness can only ever run inside the
packaged app, which kills CI and makes sweeps impractical.

**Why the boundary matters.** `src/main/paths.ts` resolves through
`app.getPath('userData')` and `src/main/logger.ts` pulls `electron-log/main`.
Any engine code importing either becomes Electron-only. Fix it now, while there
are three call sites, not later.

### Tasks

- **P0.1 — Create `src/engine/`, Electron-free by contract.**
  Layout: `engine/runtime/` (release download, extract, verify, spawn),
  `engine/transcribe/` (HTTP client for `/inference`), `engine/audio/`
  (WAV read/write, resample, RMS), `engine/text/` (post-process pipeline).
  Every module takes its directories and logger via parameters:

  ```ts
  export interface EngineDirs { runtime: string; models: string; audio: string }
  export interface EngineLog { debug: F; info: F; warn: F; error: F }
  ```

  `src/main/` constructs these from `paths`/`scoped` and passes them down. Add
  an ESLint `no-restricted-imports` rule (or a `tsconfig.engine.json` with a
  narrowed `types` array) so an accidental `import { app } from 'electron'`
  inside `src/engine/` fails the build rather than being noticed in three weeks.

- **P0.2 — Runtime manifest, pinned and checksummed.**
  `resources/runtime-manifest.json`, committed:

  ```json
  {
    "whisperRelease": "<tag>",
    "assets": {
      "cpu":    { "file": "<asset>.zip", "sha256": "..." },
      "cublas": { "file": "<asset>.zip", "sha256": "..." }
    },
    "vadModel": { "file": "ggml-silero-v5.1.2.bin", "url": "...", "sha256": "..." },
    "models": [
      { "id": "large-v3-turbo-q5_0", "file": "...", "url": "...", "sha256": "...", "bytes": 0 }
    ]
  }
  ```

  Exact asset names and hashes must be read off the release page, not guessed
  (see *Open questions*). Verify sha256 after download and refuse to extract on
  mismatch — a corrupted runtime otherwise surfaces as mysterious transcription
  failures.

- **P0.3 — Runtime manager.** Download → verify → extract into
  `paths.runtime` → spawn `whisper-server.exe` on an ephemeral port → poll
  until healthy → expose `RuntimeStatus` (already typed in
  `src/shared/types.ts`). Requirements: kill the child on process exit
  *including* on crash (`process.on('exit')` plus a Windows job object or a
  PID file swept at next launch, otherwise orphaned servers accumulate and hold
  the port); serialize model switches (a switch means restart, see Phase 2);
  surface stderr into the log.

- **P0.4 — Transcribe client.** `POST /inference` multipart,
  `response_format=json`, with an explicit timeout and one retry on
  connection-refused (covers the server still warming). Return wall-clock ms
  alongside the text.

- **P0.5 — `scripts/engine-cli.mjs`.** `node scripts/engine-cli.mjs transcribe <wav> [--flags]`
  using a temp directory for `EngineDirs`. This is both the smoke test for
  Phase 0 and the executable that Phase 1 drives.

**Exit gate.** `engine-cli transcribe sample.wav` prints text, headless, from a
cold start (no runtime installed) in one command. Killing the CLI mid-run
leaves no `whisper-server.exe` behind — check Task Manager.

---

## Phase 1 — Eval harness and corpus v0

**Goal.** A committed, git-diffable baseline. From here on, every change in
Phase 2/4/5 is accepted or rejected by a number.

### Corpus

`eval/corpus/manifest.jsonl`, one record per clip:

```json
{"id":"0001","audio":"audio/0001.wav","kind":"speech","lang":"fr","ref":"On déploie Alomelis sur la préprod ce soir.","entities":["Alomelis"],"tags":["jargon","short"]}
```

- `kind`: `speech` | `silence` | `noise`. Non-speech clips carry `ref: ""` and
  are scored only for hallucination.
- Audio: 16 kHz mono s16le WAV.
- Target 40–60 clips. Coverage that actually matters, roughly:

| Bucket | Count | Why |
|---|---|---|
| Normal FR dictation, 5–20 s | 12 | the baseline case |
| Very short, 1–3 s ("oui", "annule ça") | 8 | worst case for language detection |
| Jargon / proper nouns (`entities` filled) | 10 | what users actually notice |
| FR/EN code-switching | 6 | your own daily usage |
| Degraded: fan noise, far mic, whisper | 6 | robustness |
| Speech starting *immediately* on keypress | 4 | Phase 4's truncation probe |
| Silence only | 3 | hallucination gate |
| Noise only, no speech (keyboard, street) | 3 | hallucination gate |

- **Recording.** Manual, with Windows Sound Recorder or Audacity, then
  `scripts/corpus-prep.mjs` to normalize into 16 kHz mono s16le via `ffmpeg`
  (dev-only dependency, on PATH — not shipped). Budget 1–2 h of reading aloud.
- **Do not commit the audio** if it contains anything personal: keep
  `eval/corpus/audio/` gitignored, commit `manifest.jsonl` only, and document
  how to regenerate. The reports are what needs version control.
- **Self-feeding later.** Once Phase 3 ships with `privacy.storeAudio: true`
  opt-in, real sessions plus user corrections become corpus candidates. That is
  the long-term reason this format is worth getting right now.

### Metrics

- **`wer` / `cer`** — Levenshtein on normalized tokens / characters.
  Normalization: NFC → lowercase → strip punctuation (keeping intra-word
  hyphens) → split on apostrophe (`l'app` → `l`, `app`) → collapse whitespace.
  The apostrophe choice is arbitrary; consistency is what counts, so document
  it and never change it silently.
- **`wer_strict`** — same alignment with casing and punctuation preserved. The
  gap between `wer` and `wer_strict` *is* your punctuation/casing quality, and
  it is the metric Phase 5's ITN work moves.
- **`entity_recall`** — fraction of `entities[]` present in the hypothesis
  (exact match, case-insensitive). Replaces the arbitrary "×10 weighted WER":
  no magic constant, directly interpretable, and it is the number Phase 5 is
  optimizing.
- **`halluc_clips` / `halluc_chars`** — on `kind != "speech"`, clips with any
  non-whitespace output, and total characters. Gate target: 0.
- **`insertion_burst`** — on speech clips, longest run of consecutive inserted
  tokens. Catches boilerplate tails appended to otherwise-correct speech, which
  a low average WER hides.
- **`rtf`** — `transcribeMs / durationMs`, reported p50/p95. Absolute latency is
  hardware-bound; the ratio is comparable across runs on the same machine.

### Tasks

- **P1.1 — `eval/` package.** `scripts/eval.mjs run|diff|report`. Pure Node,
  drives `src/engine/` directly (not the app).
- **P1.2 — Two-stage scoring.** `--stage asr` (raw model output) and
  `--stage full` (after `engine/text/` post-process). Same corpus, two result
  sets. This is what will catch `removeFillerWords` and `wordReplacements`
  regressions, which are more likely to hurt you than the model itself.
- **P1.3 — Report with a reproducibility header.** `eval/reports/<iso>-<label>.json`
  must record: whisper release tag, binary sha256, model id + sha256, full
  launch flags, full per-request params, thread count, CPU/GPU name, corpus
  revision. Two reports without this are not comparable, and you will compare
  them anyway.
- **P1.4 — `eval diff <a> <b>`.** Aggregate deltas plus a per-clip regression
  list. The per-clip view is the one you will actually use: an unchanged mean
  WER routinely hides two clips getting much better and two much worse.
- **P1.5 — Determinism.** Pin `temperature: 0` and a fixed thread count for all
  eval runs. Verify by running the same config twice and asserting
  byte-identical output; if it is not identical, find out why before trusting
  any comparison.

**Exit gate.** `npm run eval` produces a committed baseline report. You can
state today's number for: `wer`, `entity_recall`, `halluc_clips`, `rtf` p95.
Expect `halluc_clips > 0` at this point — that is the finding, not a failure.

---

## Phase 2 — Server launch profile

**Goal.** Pick the launch flags on evidence. Cheap phase: one place in the
code, and Phase 1 now says whether each flag helped.

**Hard constraint.** For `whisper-server`, most quality knobs are
**launch-time flags, not per-request fields**. The documented per-request set is
`file`, `temperature`, `temperature_inc`, `prompt`, `carry_initial_prompt`,
`response_format`. Everything below is therefore a property of the *running
server*, and changing it costs a restart plus a model reload. Design the runtime
manager around a "profile" object that keys the server instance — Phase 5 and
any per-app language setting depend on this.

### Tasks

- **P2.1 — Probe what is actually per-request.** Read `get_req_parameters` in
  the pinned release's `examples/server/server.cpp` and write the real list into
  this document. Do not build per-app language switching until this is settled
  (see *Open questions*).
- **P2.2 — Launch profile type + wiring.** Flags to expose:
  `--language` (pinned, see below), `--vad` + `--vad-model`, `--no-context`,
  `--entropy-thold`, `--logprob-thold`, `--suppress-nst`, `--no-speech-thold`,
  `--beam-size`, `--threads`, `--flash-attn`, and GPU on/off.
- **P2.3 — Pin the language by default.** Change `language: 'auto'` in
  `settings-defaults.ts` to an explicit code seeded from the OS locale. Whisper's
  detection runs on the first window and is unreliable on 1–3 s utterances,
  which is a large share of real dictation. Keep `'auto'` selectable, but do not
  ship it as the default. The short-clip bucket in the corpus will quantify this.
- **P2.4 — Enable VAD.** Use whisper.cpp's built-in Silero support rather than
  reimplementing it. Tune `--vad-threshold`, `--vad-min-speech-duration-ms`,
  `--vad-min-silence-duration-ms`, `--vad-speech-pad-ms` against the corpus.
  Watch for the failure mode: aggressive VAD clips soft word onsets, so a
  hallucination win can hide a WER loss. Check both columns.
- **P2.5 — `--no-context`.** Set it. Note the honest scope: it only affects
  conditioning *across 30 s windows*, so for typical short dictation it changes
  nothing, and its value is confined to long sessions (`maxDurationMs` is
  currently 5 min). Not a headline fix; just a correct default.
- **P2.6 — Sweep.** A small matrix, one axis at a time: `beam_size` ∈ {1, 2, 5},
  `entropy_thold` ∈ {2.4, 2.8}, `logprob_thold` ∈ {−1.0, −0.5}, VAD on/off,
  temperature fallback on/off. Record every run; commit the winning profile
  *with the report that justifies it*.
- **P2.7 — Model comparison.** `large-v3-turbo` quantized vs Parakeet TDT 0.6B v3
  on the same corpus. Different error profiles, and Parakeet emits punctuation
  and casing natively, which shifts `wer_strict` more than `wer`. Decide on your
  numbers, not on published benchmarks.

**Exit gate.** `halluc_clips == 0` on silence and noise. `wer` no worse than the
Phase 1 baseline, and `rtf` p95 no worse. The chosen profile is committed with a
one-line rationale per flag.

---

## Phase 3 — App vertical slice, with delivery built in correctly

**Goal.** Hotkey → capture → transcribe → text at the cursor, where "at the
cursor" is *verified*, not assumed. A perfect transcript delivered into the
wrong window is a total failure from the user's point of view, so reliability
is part of building the path, not a later hardening pass.

### Tasks

- **P3.1 — Boot the app.** `src/main/index.ts`, `src/preload/index.ts`, the two
  renderer entries. Wire the existing `IPC` channels and the settings store.
- **P3.2 — Capture graph.** Per the existing contract, the renderer captures and
  streams PCM to main (`IPC.audioChunk`, `AUDIO_SAMPLE_RATE = 16_000`).
  Constraints must be explicit and settings-controlled:

  ```ts
  { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  ```

  Then **measure** each one on the degraded corpus bucket rather than assuming
  off is better — AGC in particular sometimes helps and sometimes eats
  sentence endings. Use `new AudioContext({ sampleRate: 16000 })` and an
  AudioWorklet (never the main thread) for framing and RMS.
- **P3.3 — Hotkey state machine.** `uiohook-napi` for key-down *and* key-up
  (push-to-talk needs the release, which Electron's `globalShortcut` cannot
  see). Honor `pushToTalkHoldMs` for the short-press-means-toggle behavior
  already in the defaults.
- **P3.4 — Capture the delivery target early.** At the *end* of recording, take
  `GetForegroundWindow()` + process name and store it on the session. Do not
  resolve the target after transcription — focus moves during those seconds.
- **P3.5 — Verify focus before pasting.** Immediately before injection, compare
  the current foreground window against the captured target. On mismatch: do
  **not** paste. Leave the text in the overlay with an explicit "paste anyway"
  action. This is the single most valuable check in the phase.
- **P3.6 — Wait for modifiers to be released.** If the user is still holding
  Right Ctrl (push-to-talk) when `SendInput` fires Ctrl+V, the injected chord
  combines with the physical one and lands as garbage — or as an unintended
  shortcut in the target app. Gate injection on all modifiers being physically
  up (uiohook knows), with a timeout, and explicitly send key-up for any
  modifier you cannot confirm.
- **P3.7 — Detect UIPI up front.** Injection into an elevated window from a
  non-elevated process fails *silently* — `SendInput` reports success and
  nothing happens. So detect ahead of time: `OpenProcessToken` +
  `GetTokenInformation(TokenIntegrityLevel)` on the target via koffi, compare
  with our own. If the target is higher, skip injection and toast "elevated
  app — text is in the clipboard". Never let this fail quietly.
- **P3.8 — Clipboard restore by sequence number, not by timer.**
  `paste.restoreClipboardMs: 400` races the user. Instead: snapshot
  `GetClipboardSequenceNumber()` after writing our payload; before restoring,
  read it again. If it changed, someone else wrote to the clipboard — abandon
  the restore rather than clobbering their copy. Keep the delay as a floor, not
  as the mechanism.
- **P3.9 — Keep the transcript out of clipboard history.** Register and set the
  `ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory`
  and `CanUploadToCloudClipboard` clipboard formats so Win+V history, cloud
  clipboard, and third-party managers do not retain dictated text. Direct
  consequence of the "100% local" positioning; without it, every transcript is
  persisted and possibly synced by the OS.
- **P3.10 — Per-app paste keystroke.** Ctrl+V is not universal (Windows
  Terminal and other consoles want Ctrl+Shift+V; some apps intercept Ctrl+V).
  Add a per-app override table plus the existing `clipboard-only` fallback.
- **P3.11 — History persistence.** `better-sqlite3` per `TranscriptionRecord`,
  storing both `rawText` and `text`. Make "revert to raw" a first-class action
  with a shortcut — it is the user-facing guard rail against post-processing
  and, later, LLM rewriting.

**Exit gate.** A checklist, run manually: 20 consecutive push-to-talk sessions
across Notepad, VS Code, Windows Terminal, Chrome, and Outlook/Teams, with
**0** mis-deliveries, **0** clipboard clobbers, and the elevated-app case
producing a visible toast instead of silence. Plus: focus deliberately moved
mid-transcription in 3 of those sessions, and nothing was pasted.

---

## Phase 4 — Capture latency, then opt-in pre-roll

**Goal.** Stop losing the first syllable. Measure before fixing — there are two
distinct causes and only one of them justifies a privacy tradeoff.

- **Cause A: stream open latency.** The audio stream takes time to start after
  key-down (often 100–500 ms). Fixable with no privacy cost.
- **Cause B: the user speaks before pressing.** Only fixable by keeping the mic
  permanently open, which lights the Windows mic indicator continuously and
  contradicts the product's privacy stance.

### Tasks

- **P4.1 — Instrument.** Log the delta between the uiohook key-down timestamp
  and the first audio frame whose RMS exceeds the noise floor. Collect over 20
  presses; report p50/p95. Also log stream-ready time separately from
  first-audible-frame, so A and B are distinguishable.
- **P4.2 — Fix A first.** Open the stream at `arming` rather than at
  `recording`, or keep an `AudioContext` warm with the track disabled between
  sessions. Re-measure; this alone may close the gap.
- **P4.3 — Quantify B.** Use the "speech starting immediately" corpus bucket to
  measure word-initial truncation. If the rate is low after P4.2, stop here.
- **P4.4 — Opt-in pre-roll.** Only if P4.3 justifies it: a 500 ms ring buffer,
  `audio.preRollMs: 300`, gated behind `audio.keepStreamOpen: false` by
  default, with the mic-indicator consequence stated plainly in the UI.

**Exit gate.** p50/p95 open latency documented before and after. Truncation rate
on the dedicated bucket documented. Pre-roll shipped off by default.

### Status (2026-08-21) — P4.1 and P4.2 landed (ST-401)

**What is measured.** Every dictation session appends one JSON line to
`%APPDATA%/WinkInk/metrics/capture-latency.jsonl` (path owned by
`paths.captureLatencyFile`) and logs the same deltas via `scoped('capture')`:

- `streamReadyMs` — arming → the renderer's capture graph is wired
  (getUserMedia resolved, worklet connected). This is Cause A in isolation.
- `firstChunkMs` — arming → first PCM batch received by the main process.
- `firstAudibleMs` — arming → first batch whose RMS crossed the audible floor
  (0.012, same value as the silence tracker's `SPEECH_RMS_MIN`; the RMS is the one the
  renderer already computes for the level meter, so the probe adds no pass
  over samples). The gap between `streamReadyMs` and `firstAudibleMs` is
  Cause B territory: the user was not yet audible when the stream was live.

All deltas are relative to the **arming transition** (the stamp is taken in
the pipeline, not in the keyboard hook, which must stay allocation-free). For
push-to-talk sessions arming sits `pushToTalkHoldMs` (default 250 ms) after
the physical key-down; each line carries a `trigger` field so the two paths
can be separated.

**How to read the numbers.** `npm run latency:report` prints count/p50/p95
(plus min/max) for the three deltas, with an optional `--since YYYY-MM-DD`
filter and an optional explicit path. Numbers accumulate automatically from
normal use — no dedicated measurement session needed, though the original
"collect over 20 presses" target still applies before quoting a p95.

**What P4.2 changed.**

- `audioStart` is now emitted at the top of the arming transition, before the
  session object (and its Win32 `captureContext()` call) is assembled, so the
  renderer starts acquiring as early as possible after the key-down.
- The renderer keeps one warm `AudioContext` (and its compiled worklet module)
  across sessions: suspended between sessions, resumed concurrently with
  `getUserMedia` on start. Only the `MediaStream` is per-session — its tracks
  still stop on every release, so the Windows mic indicator behaves exactly as
  before. Chromium context creation + worklet compile no longer sit on the
  key-down path after the first session.

**Before/after table.** Instrumentation and the fix landed in the same change,
so the "before" column cannot come from the JSONL; it needs a one-off run with
P4.2 reverted (or stands as "not measured"). The "after" column fills itself
from real use:

| Metric (arming-relative)  | Before (pre-P4.2) | After (P4.2) |
| ------------------------- | ----------------- | ------------ |
| stream-ready p50 / p95    | _not measured_    | _run `npm run latency:report`_ |
| first-audible p50 / p95   | _not measured_    | _run `npm run latency:report`_ |

**Still open (P4.3).** Word-initial truncation rate on the "speech starting
immediately" corpus bucket requires real recorded voice; run the eval on that
bucket once the clips exist and record the rate here. ST-402 (pre-roll) stays
blocked on that number.

---

## Phase 5 — Per-request dictionary and FR phonetic pass

**Goal.** Raise `entity_recall` without introducing false replacements. Two
independent mechanisms, one before the decoder and one after; the post-decoder
one is the more reliable of the two.

### Tasks

- **P5.1 — Prompt budget guard.** The initial prompt is truncated to
  ~224 tokens, and whisper keeps the **tail**, so the *first* dictionary entries
  are the ones silently dropped. Implement: token estimate, hard budget, ordering
  with the most important entries **last**, and a visible warning in the UI when
  the dictionary exceeds the budget. Today's `dictionary: string[]` dumped whole
  will overflow with no diagnostic.
- **P5.2 — Per-session selection.** Build the prompt per session from the global
  set plus the active app's set (`ActiveWindowInfo` is already typed). This is
  legitimately per-request (`prompt` is one of the few per-request fields), so it
  needs no server restart. Pass `carry_initial_prompt: true` so the dictionary
  survives across 30 s windows instead of being evicted by transcribed context.
- **P5.3 — Test the prompt format, do not assume it.** Natural sentence vs bare
  comma list: I claimed a list biases the decoder toward emitting lists — that is
  practitioner folklore, not established. Run both formats on the jargon bucket
  and let `entity_recall` decide.
- **P5.4 — FR phonetic post-pass.** `wordReplacements` is exact-match, so it
  misses "Kiétusse" / "Quiétus" / "Kietous". Build: phonetic key index over
  dictionary entries, then match hypothesis 1–3-grams (entities are often
  multiword) by phonetic key plus a bounded edit distance on the phonetic string.
- **P5.5 — Pick the FR algorithm on evidence.** Double Metaphone is calibrated
  for English and mediocre on French. Benchmark at least two French-aware
  options (e.g. Phonex, FONEM, or a phoneme-level distance) on the jargon bucket.
- **P5.6 — Trap list, mandatory.** A list of real French words phonetically near
  dictionary entries (`quiétude` vs `Kietus`, …) that must **never** be
  rewritten. Guard the replacement with a lexicon check: do not replace a token
  that is itself a valid word unless the match is exact. A false replacement is
  worse than a miss, because the user cannot tell it happened.
- **P5.7 — Deterministic ITN.** Numbers, dates, units, currency, and spoken
  punctuation commands ("point", "à la ligne"), by rules. Rules beat an LLM here
  on reproducibility, latency, and cost. Measured by `wer_strict`.
- **P5.8 — Narrow the filler defaults.** `DEFAULT_FILLER_WORDS` currently
  includes `like` and `genre`, which as word-boundary regexes will eat legitimate
  usage. Ship only unambiguous hesitations on by default (`euh`, `hmm`, `um`,
  `uh`, `erm`); make the rest opt-in per word. `removeFillerWords: false` is
  already the correct default — keep it.

**Exit gate.** `entity_recall` improved by a stated margin over the Phase 2
profile, with **0** replacements on the trap list, and `wer` on the normal
dictation bucket not regressed.

---

## Phase 6 — Draft/refine (SUPERSEDED)

> Superseded by [wispr-parity.md](wispr-parity.md): Phase S (incremental
> transcription during recording) captures the latency win without hypothesis
> revision, and Phase F (budgeted local LLM formatting pass) captures the
> output-quality win without a draft. The analysis below is kept for the
> record.

Two-pass "small model streams a draft, large model refines" is **overlay-only**.
Replacing text already pasted into a third-party app is not reliably possible on
Windows (re-selection and re-typing are fragile; UIPI blocks elevated targets),
so the draft must never be injected — it lives in the mini recorder and the
final text is what gets pasted. With push-to-talk the user is already waiting
1–2 s, so the perceived gain is modest. Revisit only after Phases 1–5 are green.

---

## Consolidated settings changes

`src/shared/types.ts` and `src/shared/settings-defaults.ts`. Bump
`SETTINGS_VERSION` to 2 and add the migration — `migrations` in
`src/main/settings/store.ts` is currently an empty map, and `deepMerge` against
defaults means additive fields need no migration, but the `language` default
change does (an existing `'auto'` on disk must be distinguishable from an
intentional user choice; the simplest correct answer is to leave existing
installs alone and only change the default for fresh ones).

| Field | Change | Phase |
|---|---|---|
| `language` | `'auto'` → OS-locale code | P2.3 |
| `whisper.noContext` | new, `true` | P2.5 |
| `whisper.entropyThold` / `logprobThold` | new, swept values | P2.6 |
| `whisper.temperature` / `temperatureInc` | new (per-request capable) | P2.6 |
| `whisper.vad` | new: `{ enabled, model, threshold, minSpeechMs, minSilenceMs, speechPadMs }` | P2.4 |
| `audio.constraints` | new: `{ echoCancellation, noiseSuppression, autoGainControl }`, all `false` | P3.2 |
| `audio.keepStreamOpen` | new, `false` | P4.4 |
| `audio.preRollMs` | new, `300`, only active with `keepStreamOpen` | P4.4 |
| `paste.requireFocusMatch` | new, `true` | P3.5 |
| `paste.perAppKeystroke` | new, table | P3.10 |
| `paste.excludeFromClipboardHistory` | new, `true` | P3.9 |
| `postProcess.fillerWords` | narrow defaults to unambiguous hesitations | P5.8 |
| `postProcess.dictionary` | per-app sets + global, with token budget | P5.1 / P5.2 |

---

## Open questions — resolved 2026-08-21

1. **Per-request `/inference` fields — ANSWERED (read from `server.cpp`,
   master ≈ v1.9.2).** Nearly everything is per-request: `language`,
   `detect_language`, `translate`, `beam_size`, `best_of`, `temperature`,
   `temperature_inc`, `prompt`, `carry_initial_prompt`, `entropy_thold`,
   `logprob_thold`, `no_speech_thold`, `suppress_nst` / `suppress_non_speech`,
   `max_len`, `no_timestamps`, `max_context`, and all `vad_*` tuning fields.
   Launch-only: the **model** (plus `--vad`/`--vad-model` enablement).
   **Caveat found by the harness:** the v1.9.2 *binary* has no `--no-context`
   flag despite the master README listing one — `--max-context 0` is the exact
   equivalent (and `max_context` is also per-request). **Consequence:** per-app
   language and decoder profiles are free — one server, params per request;
   only a model switch costs a restart.
   The earlier README-based pessimism in Phase 2's preamble is obsolete; P2.2
   remains valid for defaults, but P2.1 is done.
2. **Release assets — ANSWERED (v1.9.2, 2026-08-04, sha256 from the GitHub
   API `digest` field).** `whisper-bin-x64.zip` (8.19 MB,
   `49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a`),
   `whisper-blas-bin-x64.zip` (20.98 MB, `ffe5b47c…`),
   `whisper-cublas-11.8.0-bin-x64.zip` (269 MB, `17766687…`),
   `whisper-cublas-12.4.0-bin-x64.zip` (670 MB, `443110dd…`). **No Vulkan
   build.** Caveat for this machine: the NVIDIA GPU is Blackwell; CUDA 12.4
   predates it, so the cublas pack works only if PTX JIT saves it — test
   before relying on it.
3. **VAD model filename — ANSWERED.** `ggml-silero-v5.1.2.bin`, confirmed on
   disk in the installed v1.9.2 runtime.
4. **AudioContext resampling — still to measure** (unchanged; now cheap to do
   since the pipeline runs: same source through the renderer graph vs offline
   ffmpeg 16 kHz, compare WER in the harness).
5. **VoiceInk eval harness — ANSWERED: none found.** Repo tree scanned
   (500+ files, listing truncated): no eval/benchmark/WER/corpus paths. The
   harness genuinely is the differentiator. (Truncation means "none found",
   not a hard proof.)
