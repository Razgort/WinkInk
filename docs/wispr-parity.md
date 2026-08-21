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

## Phase S — Live transcription over a sliding window

**Goal.** Two properties at once: live text in the mini recorder while the
user speaks, and a stop→paste latency that stays ~constant with dictation
length — without the final transcript paying a quality tax for either.

**Approach** (implemented in
[live-transcriber.ts](../src/main/engine/live-transcriber.ts)): the open
window `[windowStart → now]` is re-decoded in full as speech arrives
(*preview* decodes — displayed, revisable, never pasted). When the window
outgrows `streaming.maxWindowMs`, the latest pause of `streaming.minSilenceMs`
becomes a boundary: the audio before it is decoded once, permanently (*span*
decode), and the window advances. Cuts land mid-silence so no word is ever
split, and each request carries the previous span's tail as prompt
(`carry_initial_prompt`). On release only the open window remains; if the
freshest preview already covers every audible sample — the common case, since
people pause before releasing — it *is* the tail and the paste is immediate.

Two consequences worth stating plainly:

- A dictation shorter than `maxWindowMs` is pasted from a genuine single-shot
  of the whole buffer — zero quality delta versus streaming disabled.
- The pasted text is never a concatenation of eagerly fired 3 s utterances
  (the v1 design): every final decode saw a full window of context, so
  boundary butchery and per-segment capitalization artifacts are gone by
  construction.

This *is* light LocalAgreement territory now — the preview revises itself —
but no agreement policy gates the final text: only silence-bounded span
decodes and the tail are pasted, so the failure modes stay visible.

Error paths: any non-abort decode failure flips the session to the lossless
fallback (single-shot over `RecordingBuffer`, which always holds everything).
Escape aborts the session signal, which every in-flight request shares.

### Settings

| Field | Default | Note |
|---|---|---|
| `streaming.enabled` | `true` | falls back to single-shot when off or on error |
| `streaming.minSilenceMs` | 600 | a pause must last this long to become a boundary |
| `streaming.minSpanMs` | 4 000 | never finalize a span shorter than this |
| `streaming.maxWindowMs` | 18 000 | bounds release tail (~window × RTF) and preview cadence |
| `streaming.previewMinNewMs` | 350 | new audio required before the preview re-decodes |

Silence detection ([silence-tracker.ts](../src/main/audio/silence-tracker.ts))
floats on a slow-rising noise-floor estimate, clamped so a quiet close-mic
setup behaves exactly like the fixed thresholds it replaced.

**Exit gate.** On the long-dictation bucket: stop→text p95 for a 60 s clip
within **1.5×** that of a 5 s clip (versus ~linear today), and corpus `wer`
regression versus single-shot **≤ 1 point absolute** with
`insertion_burst` not worse. Escape mid-recording leaves no in-flight
requests and no partial paste. Measured with
`node scripts/eval.mjs run --sim stream` against a single-shot run of the same
model, and exercised end to end by the doctor's `--stream-sim` check.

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

## Consolidated latency picture (measured 2026-08-21, ST-601)

Stop→text wall clock per clip on the single-shot path, from the eval harness
(`latency_ms` in every report = the `/inference` round-trip on the finished
WAV; the app adds post-process + paste on top, ~tens of ms). Measured columns:
`eval/reports/2026-08-21-09-41-44-old-defaults.json` (tiny/CPU) and
`eval/reports/2026-08-21-09-42-02-new-defaults.json` (turbo/GPU) — same
corpus revision and decoder profile in both.

| Path | tiny/CPU (measured) | turbo-q8_0/GPU (measured) | After Phase S (target) | After S + F (target) |
|---|---|---|---|---|
| 5 s utterance (p50 of 22 clips ≤ 10 s) | 0.46 s | **0.29 s** | ~unchanged | + ≤0.5 s budget |
| 23 s dictation (clip 0027) | 0.82 s | 0.64 s | — | — |
| 41 s dictation (clip 0028) | 0.90 s | 1.51 s | — | — |
| 58 s dictation (clip 0029) | 1.43 s | **1.55 s** | ≤ 1.5× the 5 s p50 | + ≤0.5 s budget |

Conditions, GPU column: model `ggml-large-v3-turbo-q8_0`, whisper.cpp v1.9.2
cublas (CUDA via PTX JIT on the RTX PRO 500 Blackwell laptop GPU), Silero VAD
on, ST-201 decoder profile (`beam_size 2`, `entropy_thold 2.4`,
`logprob_thold -1.0`, `temperature_inc 0.2`), 8 threads, `halluc_clips` 0 on
that run. CPU column: `ggml-tiny` with `--no-gpu`, same VAD and profile.

Reading: at 58 s the absolute stop→text already sits at the top of the Phase S
target band (~0.5–1.5 s) without streaming — which is why **Phase S is
deprioritized** (stories.md Épic 6). The 1.5× ratio gate itself is *not* met
by single-shot (1.55 s ≈ 5× the 5 s p50, latency still grows with duration);
Phase S pays only on CPU-only machines or much larger models. The CPU column
confirms that gap in relative terms (tiny/CPU RTF p95 ≈ 1.1, slower than
real-time), even though tiny's absolute latencies stay low. Note the caveat
for the profile freeze: these numbers predate ST-201 only in timestamp, not in
parameters — both runs already used the profile ST-201 later froze.
