# WinkInk — Story Backlog

The remaining work from [quality-roadmap.md](quality-roadmap.md) and
[wispr-parity.md](wispr-parity.md), cut into independently shippable stories.
Each story is self-contained: goal, scope, measurable acceptance criteria
(gated by the eval harness wherever possible), dependencies, and a rough
solo-dev effort.

**Already done (2026-08-21), not stories:** app vertical slice; whisper.cpp
v1.9.2 sidecar + VAD; CUDA runtime verified on the Blackwell GPU (PTX JIT);
sha256-verified downloads; `large-v3-turbo-q8_0` catalog entry, downloaded and
active; language pinned `fr` by default; decoder fallback ladder
(entropy/logprob/temperature_inc) + `--max-context 0`; prompt budget with
dictionary-last ordering + `carry_initial_prompt`; delivery hardening (focus
verification, UIPI detection, modifier-release gate, clipboard
sequence-number restore, Win+V exclusion formats); eval harness v0 + synthetic
corpus (29 clips incl. long-dictation bucket); baseline reports.

**Jumped ahead (2026-08-21 afternoon, uncommitted):** Phase S code is in the
working tree (in-memory WAV, RMS segmenter, FIFO, previous-segment tail, mini
live text, `doctor --stream-sim`). AC incomplete: no segmented-vs-single-shot
WER, abort drain not re-proven on the live pipeline. Keep the code. Do not
treat Épic 6 as closed.

**ST-101 done on disk (2026-08-21, uncommitted):** 32 real clips imported,
reports split tts/real.

**ST-601 done on disk (2026-08-21, uncommitted):** reports now carry per-clip
`latency_ms` and a `latency_by_duration` summary (buckets ~5/~30/~60 s, p50 +
max); wispr-parity latency table filled from the 09:41 (tiny/CPU) and 09:42
(turbo-q8_0/GPU) reports.

**ST-201 done on disk (2026-08-21, uncommitted):** one-axis sweep kept the
current decoder profile (beam 2, entropy 2.4, logprob -1.0, VAD on,
temperatureInc 0.2).

**ST-203 done on disk (2026-08-21, uncommitted):** Settings UI for entropy,
logprob, temperatureInc, noContext, clipboard-history exclusion.

**ST-301 in tree (2026-08-21, uncommitted):** per-app paste chords default
Ctrl+Shift+V for Windows Terminal / conhost. Live Terminal AC closed on
2026-08-21 via `--paste-probe` (see delivery-gate.md, row A2).

**ST-302 partially in tree (2026-08-21, uncommitted):** protocol + results
table in [delivery-gate.md](delivery-gate.md); dev-only `--paste-probe` flag
drives the production delivery path headless. Windows Terminal chord
live-verified (Ctrl+Shift+V via production path, capture-file proof). The 20
human PTT sessions, 3 focus-move sessions, and the elevated attempt are still
to run — the gate is not green yet.

## Épic 1 — Measurement (extends Phase 1)

### ST-101 · Real-voice corpus — DONE on disk
Replace the reliance on TTS clips with real recordings of the actual user.
- **Scope:** record ~30 clips (own mic, own voice) following the bucket table
  in the roadmap; run `scripts/corpus-prep` normalization (to write: ffmpeg
  16 kHz mono); mark TTS clips with a `tts` tag so reports can split them.
- **AC:** corpus has ≥ 30 `real` clips across all buckets; reports show
  real-vs-tts split; baseline re-run committed.
- **Deps:** none. **Effort:** 0.5 d (mostly recording).

### ST-102 · AudioContext resampling measurement (roadmap open question 4)
- **Scope:** capture the same source through the renderer graph at 16 kHz vs
  offline ffmpeg resample; compare WER on both via the harness.
- **AC:** documented verdict in quality-roadmap.md; decision renderer vs WASAPI.
- **Deps:** ST-101 preferable. **Effort:** 0.5 d.

### ST-103 · Engine boundary extraction (roadmap P0.1, deferred)
The harness currently re-implements request params; drift is a real risk.
- **Scope:** extract `src/engine/` (Electron-free: dirs+logger injected);
  `whisper-server-engine` and post-process move there; eval.mjs consumes the
  built engine instead of duplicating params; lint rule blocks `electron`
  imports.
- **AC:** `eval.mjs` has zero duplicated param/post-process code; typecheck +
  eval green.
- **Deps:** none. **Effort:** 1 d.

## Épic 2 — Decoder precision (Phase 2 completion)

### ST-201 · Parameter sweep and committed profile (P2.6) — DONE on disk
- **Scope:** sweep beam_size {1,2,5} × entropy {2.4,2.8} × logprob {−1.0,−0.5}
  × VAD on/off × temperature_inc {0,0.2} using `--param`; one axis at a time.
- **AC:** winning profile committed to settings-defaults with a one-line
  rationale per flag + the reports that justify it; `halluc_clips == 0`;
  `wer` and `rtf p95` not worse than baseline.
- **Deps:** ST-101 (sweeping on TTS-only corpus over-fits clean audio).
- **Effort:** 0.5 d compute + 0.5 d analysis.

### ST-202 · Model comparison (P2.7)
- **Scope:** q8_0 vs q5_0 vs full turbo vs Parakeet (parakeet.dll is already in
  the runtime; needs its own engine wrapper — if too big, split).
- **AC:** comparison table in a report; default model choice re-confirmed or
  changed with numbers.
- **Deps:** ST-101. **Effort:** 1 d (2 d if Parakeet engine included).

### ST-203 · Settings UI for the new knobs — DONE on disk
`entropyThold`, `logprobThold`, `temperatureInc`, `noContext`,
`excludeFromClipboardHistory` exist in settings but have no UI.
- **Scope:** extend SettingsView (advanced section); wire `invalidateEngine()`
  on launch-flag changes (noContext).
- **AC:** every new field editable, persisted, and applied (engine restarts
  when a launch flag changes); typecheck green.
- **Deps:** none. **Effort:** 0.5 d.

## Épic 3 — Delivery (Phase 3 completion)

### ST-301 · Per-app paste keystroke (P3.10)
- **Scope:** per-app override table (processName → chord), Ctrl+Shift+V
  default for Windows Terminal/conhost; settings UI table.
- **AC:** paste works in Windows Terminal without manual keystrokes; table
  editable in Settings.
- **Deps:** none. **Effort:** 0.5 d.

### ST-302 · Delivery gate checklist run (Phase 3 exit gate)
- **Scope:** the manual protocol: 20 consecutive PTT sessions across Notepad,
  VS Code, Windows Terminal, Chrome, Teams; 3 sessions with deliberate focus
  moves; 1 elevated-app attempt; results table in docs.
- **AC:** 0 mis-deliveries, 0 clipboard clobbers, elevated case toasts;
  failures become bug stories.
- **Deps:** ST-301. **Effort:** 0.5 d.

## Épic 4 — Capture (Phase 4)

### ST-401 · Capture latency instrumentation + stream-open fix (P4.1–P4.2)
- **Scope:** log keydown→first-audible-frame and keydown→stream-ready deltas;
  open the stream at `arming`; keep a warm AudioContext between sessions.
- **AC:** p50/p95 documented before/after; word-initial truncation rate on the
  dedicated corpus bucket documented.
- **Deps:** none. **Effort:** 1 d.

### ST-402 · Opt-in pre-roll ring buffer (P4.3–P4.4)
- **Scope:** 500 ms ring buffer behind `audio.keepStreamOpen` (default false);
  UI states the mic-indicator consequence plainly.
- **AC:** truncation rate improvement measured; OFF by default; mic indicator
  consequence visible in the UI.
- **Deps:** ST-401 proves it is still needed. **Effort:** 1 d.

## Épic 5 — Dictionary & text (Phase 5)

### ST-501 · Dictionary UX + prompt-format A/B (P5.1–P5.3)
- **Scope:** dictionary editor UI with token-budget warning; per-app entries;
  A/B natural-sentence vs comma-list prompt on the jargon bucket.
- **AC:** budget warning fires beyond ~224 tokens; `entity_recall` reported
  for both formats; winner becomes the default.
- **Deps:** ST-101 (jargon bucket with real voice). **Effort:** 1 d.

### ST-502 · FR phonetic post-pass + trap list (P5.4–P5.6)
- **Scope:** phonetic key index (benchmark Phonex/FONEM/phoneme-distance) over
  dictionary entries; 1–3-gram matching with bounded edit distance; mandatory
  trap list; lexicon guard (never rewrite a valid French word).
- **AC:** `entity_recall` up by a stated margin; **0** trap-list rewrites;
  `wer` on normal bucket not regressed.
- **Deps:** ST-501. **Effort:** 2 d.

### ST-503 · Deterministic ITN (P5.7)
- **Scope:** rules for numbers, dates, units, currency, spoken punctuation
  ("point", "à la ligne"); applied before any LLM pass.
- **AC:** `wer_strict` improvement on the numbers-tagged clips; rules
  unit-tested.
- **Deps:** none. **Effort:** 1–2 d.

### ST-504 · Narrow filler defaults (P5.8)
- **Scope:** default list reduced to unambiguous hesitations (`euh`, `hmm`,
  `um`, `uh`, `erm`); the rest opt-in per word in the UI.
- **AC:** defaults changed; `like`/`genre` no longer removable without
  explicit opt-in.
- **Deps:** none. **Effort:** 0.25 d.

## Épic 6 — Streaming latency (wispr-parity Phase S) — JUMPED, NOT CLOSED

> **Measured 2026-08-21 morning:** with CUDA + `large-v3-turbo-q8_0`, a ~58 s
> clip transcribes in ~1.5 s single-shot. That is why this épic was
> deprioritized: the latency *target* was already met without streaming.
> Afternoon work still implemented S.2–S.5 in code because live partials were
> requested. The decoder profile (ST-201) is not frozen. Re-measure if the
> profile changes.

### ST-601 · Latency baseline on the long bucket (S.1)
- **Scope:** stop→text wall clock as f(duration) from existing reports
  (0027/0028/0029); add to the report output.
- **AC:** the latency table in wispr-parity.md filled with measured numbers.
- **Deps:** none (bucket exists). **Effort:** 0.25 d.

### ST-602 · In-memory WAV (S.2)
- **Scope:** `flushToWav()` → in-memory encode; POST the buffer; disk write
  only when `privacy.storeAudio`.
- **AC:** no temp WAV on disk in the default path; latency delta measured.
- **Deps:** none. **Effort:** 0.5 d.

### ST-603 · Segmenter + FIFO queue (S.3–S.4, S.7)
- **Scope:** RMS-based pause segmenter on RecordingBuffer (minSilence /
  min/maxSegment / pad, swept); serialized segment submission during
  recording; tail on stop; abort path; lossless single-shot fallback.
- **AC:** wispr-parity Phase S exit gate: 60 s clip stop→text p95 ≤ 1.5× the
  5 s clip; corpus `wer` regression ≤ 1 pt absolute; `insertion_burst` not
  worse; Escape leaves no in-flight requests.
- **Deps:** ST-601, ST-602; ST-201 profile frozen first. **Effort:** 3 d.

### ST-604 · Cross-segment context (S.5)
- **Scope:** previous-segment tail appended to the per-request prompt within
  the 224-token budget (dictionary still last).
- **AC:** long-bucket WER with context ≥ without; no budget overflow warnings.
- **Deps:** ST-603. **Effort:** 0.5 d.

## Épic 7 — Local formatting pass (wispr-parity Phase F)

### ST-701 · llama.cpp sidecar runtime (F.1)
- **Scope:** pinned llama.cpp release in the manifest (sha256), llama-server
  spawned/killed like whisper-server; 3–4B instruct candidates as catalog
  entries; VRAM co-residency measured with whisper; OOM fallback defined.
- **AC:** doctor check passes with both sidecars warm; VRAM figures documented.
- **Deps:** none technically; sequence after Épic 6. **Effort:** 1.5 d.

### ST-702 · Formatting contract + latency race (F.2–F.3)
- **Scope:** versioned prompt (reformat-never-rewrite, language-preserving);
  `format.budgetMs` (~500) race — timeout/error/cold ⇒ rules-only paste.
- **AC:** kill the sidecar mid-run ⇒ normal paste within normal latency;
  budget hits logged.
- **Deps:** ST-701. **Effort:** 1 d.

### ST-703 · Self-correction bucket + drift traps (F.5)
- **Scope:** 6–8 corpus clips with dictated self-corrections (ref = intended
  text); trap set (numbers, names, negations) that must survive verbatim.
- **AC:** `wer_strict` improved vs rules-only by a stated margin; **0** drifts.
- **Deps:** ST-701, ST-702. **Effort:** 1 d.

### ST-704 · Per-app tone profiles (F.4)
- **Scope:** enum profiles (code/chat/email/general) keyed on processName; fed
  to the formatting prompt.
- **AC:** profile switches verified on 3 apps; no drift regressions.
- **Deps:** ST-702. **Effort:** 0.5 d.

## Épic 8 — Learning loop (wispr-parity Phase L)

### ST-801 · Editable history + suggestion mining (L.1–L.2)
- **Scope:** edit-in-place in HistoryView (edited text stored alongside
  text/rawText); word-level diff; recurring fixes ⇒ suggested replacements;
  OOV tokens ⇒ suggested dictionary entries. Suggestions only.
- **AC:** editing persists; suggestions appear after N≥2 recurrences; nothing
  auto-applies.
- **Deps:** none. **Effort:** 1.5 d.

### ST-802 · Acceptance UI + corpus export (L.3–L.4)
- **Scope:** review list for suggestions; accepted ⇒ dictionary/replacements;
  with `storeAudio` opt-in, one-click export (audio + edited ref) into
  `eval/corpus/`.
- **AC:** accepted suggestion visible in settings and in the next session's
  prompt; exported clip runs in the harness.
- **Deps:** ST-801. **Effort:** 1 d.

## Suggested order

ST-101 → ST-201 → ST-203 → ST-301/302 → ST-401 → ST-601/602 → ST-603/604 →
ST-501 → ST-502 → ST-503 → ST-701..704 → ST-801/802, with ST-102/103/202/402/504
slotting in as fillers. Épics 2–3 give the biggest quality-per-day early;
Épic 6 is the biggest *perceived* win and should not start before the decoder
profile (ST-201) is frozen, or every latency number gets re-measured.
