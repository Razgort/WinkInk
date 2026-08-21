# WinkInk — Wispr Flow Parity Plan

Companion to [quality-roadmap.md](quality-roadmap.md). That document builds a
*measured* pipeline; this one answers a different question: **what separates
WinkInk from Wispr Flow's perceived performance, and which of those gaps are
closable locally.** It adds three phases (S, F, L) that slot into the existing
sequence, and **supersedes Phase 6** (draft/refine) of the quality roadmap.

Same reading rules as the roadmap: each phase has a goal, tasks with stable
IDs, an exit gate that is a number or a checklist, and a rough solo-dev
effort. Nothing here is accepted by feel — every gate runs through the
Phase 1 harness.

---

## Decomposing Wispr Flow's "performance"

Wispr Flow's edge is not a faster ASR model. It is four separable properties,
with very different local reachability:

| # | Property | Mechanism | Locally closable? |
|---|---|---|---|
| 1 | Constant perceived latency (<~1 s stop→text, regardless of dictation length) | **Streaming ASR**: audio is transcribed *while the user speaks*; on release only the tail remains | **Yes** — Phase S |
| 2 | Text comes out *clean*, not just transcribed | **LLM formatting pass**: punctuation, filler removal, self-correction resolution ("Tuesday… no, Wednesday" → "Wednesday"), per-app tone | **Yes** — Phase F |
| 3 | Names and jargon come out right without configuration | Context awareness + dictionary **auto-learned from corrections** | **Mostly** — Phase L + roadmap P5.x |
| 4 | Raw ASR quality on dictation-style speech | Proprietary models fine-tuned on dictation, plus telemetry-scale correction data | **No** — see *What we do not chase* |

The strategic claim: (1) and (2) account for most of the perceived gap, both
are architectural rather than model-bound, and neither requires the cloud.

## Where WinkInk stands (2026-08-21)

The pipeline is strictly sequential
([pipeline.ts](../src/main/engine/pipeline.ts)): stop → flush WAV to disk →
**one** `/inference` call over the whole utterance → regex post-process →
paste. Consequences:

- **Stop→text latency grows linearly with dictation length.** A 60 s dictation
  waits for 60 s of audio to be inferred after release. Wispr's is ~constant.
  This is the number-one architectural gap.
- Shipping defaults are `language: 'auto'` + tiny model — most of today's raw
  WER gap lives there, not in whisper itself. Roadmap Phase 2 already covers
  this; it is the cheapest lever and comes first.
- The building blocks for streaming already exist: model-resident server,
  PCM chunks arriving continuously in the main process
  ([recording-buffer.ts](../src/main/audio/recording-buffer.ts)), and all
  decoder params confirmed per-request (roadmap, open question 1).

## Phase sequencing

| Phase | Theme | Effort | Requires | Position |
|---|---|---|---|---|
| S | Incremental transcription during recording | 3–4 d | Roadmap 1, 2 | after roadmap Phase 4 |
| F | Local LLM formatting pass | 3–4 d | Roadmap 1, 2; independent of S | after S (shares the latency budget) |
| L | Learning from corrections | 1–2 d | Roadmap Phase 3 (history UI) | any time after F |

Roadmap Phases 1 and 2 are hard prerequisites: Phase S trades a little WER for
a lot of latency, and only the harness can price that trade.

---

## Phase S — Incremental transcription during recording

**Goal.** Stop→paste latency becomes ~constant: on key release, only the audio
*since the last finalized segment* remains to transcribe. This is the single
change that makes WinkInk feel like Wispr on long-form dictation.

**Approach.** Segment at VAD silence boundaries. During recording, whenever a
segment is finalized (silence ≥ threshold), send it to the resident
whisper-server and store the partial text. On stop, transcribe the tail,
concatenate, then run the normal post-process/delivery path. No UI streaming
is required (the mini recorder *may* show partials later, but that is
cosmetic); the win is that the work overlaps with speech.

Not LocalAgreement/streaming-decoder territory: segments are only submitted
once *finalized* by a real silence, so there is no hypothesis revision and no
agreement policy needed. That keeps the implementation small and the failure
modes visible.

### Tasks

- **S.1 — Instrument the baseline.** Extend the harness with a long-dictation
  bucket (4–6 clips, 30–60 s, natural pauses). Record stop→text wall clock as
  a function of clip duration for the current single-shot path. This is the
  before picture the exit gate compares against.
- **S.2 — In-memory WAV.** Drop the disk round-trip: `flushToWav()` writes to
  disk and `transcribe()` reads it back
  ([whisper-server-engine.ts](../src/main/engine/engines/whisper-server-engine.ts)).
  Encode the WAV in memory and post the buffer directly. Small (~tens of ms)
  but free, and Phase S needs the in-memory path anyway for segments.
- **S.3 — Segmenter in the main process.** On top of `RecordingBuffer`: an
  RMS/VAD-based boundary detector that finalizes a segment after
  `streaming.minSilenceMs` of silence, with `streaming.minSegmentMs` and
  `streaming.maxSegmentMs` bounds and a short overlap pad
  (`streaming.segmentPadMs`) so word onsets at boundaries are not clipped.
  Note whisper.cpp's server already runs Silero VAD per request; the segmenter
  only needs to be good enough to find *pauses*, not speech edges.
- **S.4 — Segment queue + serialized inference.** whisper-server holds one
  model context and serializes inference; treat it as a strict FIFO queue.
  Submit finalized segments during recording; on stop, submit the tail and
  await the queue drain. If inference falls behind speech (slow model/CPU),
  the queue absorbs it — the floor is never worse than today's single-shot.
- **S.5 — Context across segments.** Each segment request carries the
  dictionary prompt (`carry_initial_prompt: true`, roadmap P5.2) **plus the
  tail of the previous segment's text** appended to the prompt, so
  cross-segment conditioning survives the split. Budget it inside the 224-token
  prompt window (roadmap P5.1 rules apply: important entries last).
- **S.6 — Price the WER cost.** Run the full corpus through segmented vs
  single-shot inference at the Phase 2 profile. The expected failure mode is
  boundary words and lost long-range context; `insertion_burst` and the
  per-clip diff (P1.4) are the detectors. If segmented WER regresses beyond
  the gate, tune S.3 bounds before touching anything else.
- **S.7 — Cancellation and error paths.** Escape mid-recording must abort
  queued segment requests (the existing `AbortController` per session covers
  the HTTP side); a failed segment request falls back to single-shot over the
  whole buffer — the audio is always still in `RecordingBuffer`, so streaming
  is purely an optimization layer with a lossless fallback.

### Settings

| Field | Default | Note |
|---|---|---|
| `streaming.enabled` | `true` once gated | falls back to single-shot when off or on error |
| `streaming.minSilenceMs` | ~600, swept | boundary trigger |
| `streaming.minSegmentMs` / `maxSegmentMs` | ~3 000 / ~25 000, swept | keep segments inside one 30 s window |
| `streaming.segmentPadMs` | ~150, swept | onset protection |

**Exit gate.** On the long-dictation bucket: stop→text p95 for a 60 s clip
within **1.5×** that of a 5 s clip (versus ~linear today), and corpus `wer`
regression versus single-shot **≤ 1 point absolute** with
`insertion_burst` not worse. Escape mid-recording leaves no in-flight
requests and no partial paste.

---

## Phase F — Local LLM formatting pass (supersedes roadmap Phase 6)

**Goal.** Close the *output quality* gap: transcripts leave the pipeline with
punctuation, casing, resolved self-corrections, and no hesitations — without
the cloud, and without ever blocking delivery on a slow model.

**Why this replaces draft/refine.** Roadmap Phase 6 proposed two-pass
draft/refine and correctly concluded the draft can never be injected. What
Wispr actually ships as its moat is simpler: a single formatting pass between
ASR and paste. That is buildable now, with a hard latency budget instead of an
overlay.

**Placement in the text pipeline.** Deterministic rules run *first* and stay
authoritative for what they cover: ITN (roadmap P5.7 — numbers, dates, spoken
punctuation commands), word replacements, the phonetic pass (P5.4–P5.6). The
LLM handles only what rules cannot: punctuation restoration, self-correction
resolution, hesitation cleanup, sentence casing. Rules beat the LLM on
reproducibility wherever both apply.

### Tasks

- **F.1 — llama.cpp sidecar runtime.** Same pattern as whisper-server: pinned
  release in the runtime manifest (P0.2 format), sha256-verified download,
  `llama-server` spawned on an ephemeral port, model resident, killed with the
  app. Candidate models (3–4B instruct, quantized: Qwen3-4B, Gemma 3 4B,
  Llama 3.2 3B) are catalog entries next to the whisper models — chosen on the
  F.5 numbers, not on vibes. VRAM note: the formatting model shares the GPU
  with whisper; measure both resident together, and define the OOM fallback
  (CPU inference or feature off) explicitly.
- **F.2 — The formatting contract.** One prompt, versioned in the repo, with a
  strict contract: *reformat, never rewrite*. Input is the post-rules
  transcript; output must preserve every content word (fillers and repaired
  self-corrections excepted), preserve the language of the input (critical for
  FR/EN code-switching), and add nothing. Structured task, temperature 0.
- **F.3 — Hard latency budget.** `format.budgetMs` (default ~500). The paste
  path races the LLM against the budget: on timeout, error, or sidecar not
  warm, **paste the rules-only output**. Formatting is an enhancement layer,
  never a gate on delivery. Log budget hits — a model that misses the budget
  regularly is the wrong model (F.1).
- **F.4 — Per-app tone profiles.** The session already captures the target app
  ([recording-context.ts](../src/main/context/recording-context.ts)); map app
  → profile (e.g. `code`: no auto-punctuation of identifiers; `chat`: casual,
  no trailing period; `email`/default: full sentences). Small enum of
  profiles, not free-form instructions.
- **F.5 — Extend the harness.** New corpus bucket: 6–8 clips containing
  dictated self-corrections and hesitations, with `ref` being the *intended*
  clean text. Score `--stage full` including the LLM pass on `wer_strict`
  (this is the metric formatting moves) plus a **semantic-drift trap set**:
  clips whose content must survive verbatim (numbers, names, negations —
  "n'envoie pas le mail" must never lose its *pas*). Gate: zero drift.
- **F.6 — Guard rails.** `rawText` is already persisted per record; keep the
  LLM output in `text` and surface "revert to raw" (roadmap P3.11) as the
  user-facing escape hatch. The formatting model sees the transcript and the
  profile — never clipboard contents, window titles, or history.

### Settings

| Field | Default | Note |
|---|---|---|
| `format.enabled` | `false` until F.5 gates pass | opt-in first release |
| `format.modelId` | catalog entry | separate from ASR model |
| `format.budgetMs` | ~500 | hard race against paste |
| `format.perAppProfile` | table, default `general` | F.4 |

**Exit gate.** On the self-correction bucket: `wer_strict` improved by a
stated margin over rules-only. On the trap set: **0** semantic drifts. Format
p95 latency ≤ budget on the dev machine, and pulling the sidecar mid-run
(kill the process) still pastes rules-only output within the normal path.

---

## Phase L — Learning from corrections

**Goal.** The local counterpart of Wispr's auto-learned dictionary: every time
the user fixes a transcript, the fix becomes a candidate improvement. A
single-user local tool can *overfit to one voice and one vocabulary* — the one
personalization axis where local beats cloud structurally.

### Tasks

- **L.1 — Editable history.** Allow editing a transcription record in the
  history UI; store the edited text alongside `text` and `rawText`.
- **L.2 — Diff → candidates.** Word-level diff between delivered and edited
  text. Recurring substitutions (same wrong→right pair ≥ N times) become
  *suggested* `wordReplacements`; novel capitalized/OOV tokens on the right
  side become *suggested* dictionary entries. Suggestions only — nothing
  auto-applies (a silent false replacement is the P5.6 trap-list failure mode
  all over again).
- **L.3 — Acceptance UI.** A review list ("WinkInk noticed you correct
  'Kietus' — add to dictionary?"). Accepted entries flow into the existing
  dictionary/replacement settings and therefore into the per-request prompt
  (P5.2) and phonetic pass (P5.4).
- **L.4 — Corpus feedback loop.** With `privacy.storeAudio` opt-in, an
  accepted correction plus its stored audio is a ready-made corpus clip
  (the roadmap's "self-feeding" note, now concrete): one click to export into
  `eval/corpus/` with the edited text as `ref`.

**Exit gate.** `entity_recall` on the jargon bucket improves across two
consecutive real-usage weeks (measured via L.4 clips), with **0** trap-list
violations from accepted suggestions.

---

## What we do not chase

- **Fine-tuned dictation ASR.** Wispr trains on dictation-specific data and
  telemetry from all users. Not reachable solo; partially compensated by
  Phase L's per-user overfitting and P5's dictionary machinery.
- **100+ language auto-detection.** Contradicts P2.3 (pinned language) and the
  actual usage profile (FR + FR/EN code-switching). Per-app language override
  is already free (language is per-request).
- **Streaming *display* of partials.** Cosmetic; the latency win is in Phase S
  regardless. Revisit only if the mini recorder grows a live view for free.
- **Editing text after it is pasted.** Roadmap Phase 6's conclusion stands:
  re-selection in third-party apps is not reliable on Windows. Everything in
  this plan happens *before* delivery.

## Consolidated latency picture (targets, to be measured)

| Path | Today (tiny/CPU, single-shot) | After roadmap P2 (turbo/GPU) | After Phase S | After S + F |
|---|---|---|---|---|
| 5 s utterance | ~1–3 s | ~0.5–1 s | ~0.5–1 s | + ≤0.5 s budget |
| 60 s dictation | ~10–30 s | ~3–6 s | **~0.5–1.5 s** | + ≤0.5 s budget |

Numbers are order-of-magnitude expectations to anchor the gates, not claims —
S.1 and the Phase 1 harness produce the real table, on the real GPU (note the
Blackwell/CUDA 12.4 PTX-JIT caveat, roadmap open question 2, which gates every
GPU row above).

**Measured 2026-08-21 (harness, TTS corpus, q8_0 on the Blackwell GPU via PTX
JIT):** 5 s utterance ≈ 0.3 s; 27 s ≈ 0.6 s; 50 s ≈ 1.5 s; 68 s ≈ 1.6 s
single-shot. The "After roadmap P2" column landed better than expected and
already meets the Phase S target — **Phase S is deprioritized** (see
stories.md Épic 6): it only pays on CPU-only machines or much larger models.
The CPU row confirms the gap (tiny/CPU RTF p95 ≈ 1.1, i.e. slower than
real-time on long clips).
