# WinkInk — working notes for AI agents

Local voice-to-text for Windows: hold a key anywhere, speak, release, transcript
pastes at the cursor. Electron 43 + React 19 + TypeScript, whisper.cpp as a
sidecar process. Nothing leaves the machine.

**Windows-only by construction.** The keyboard hook, the paste path, and the
sidecar binaries are all Win32. Do not add a macOS/Linux branch unless asked,
and do not "fix" a Windows-specific API into a cross-platform one.

## Commands

```bash
npm run dev          # electron-vite dev, hot reload on all three renderers
npm run typecheck    # node + web projects; the gate that must pass
npm run build        # typecheck, then bundle to out/
npm run format       # prettier, run before committing
npm run doctor       # headless self-check, needs no microphone
npm run package      # NSIS installer in release/
```

`doctor` is the real verification tool: it exercises native bindings, the
database, runtime install, model download, model load, and one inference pass,
and exits non-zero on failure. With a WAV it also checks transcription quality:

```bash
npm run build && npx electron . --doctor --wav C:\path\to\sample.wav
```

There is **no test framework** in this repo yet. Do not claim a change is
verified because it typechecks — say what you actually ran.

## Codemap

| Area              | Entry point                                                                                          | Notes                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Main process boot | [src/main/index.ts](src/main/index.ts)                                                               | wiring order, single-instance lock, `--doctor` |
| Dictation flow    | [src/main/engine/pipeline.ts](src/main/engine/pipeline.ts)                                           | the state machine every feature touches        |
| Engine interface  | [src/main/engine/transcription-engine.ts](src/main/engine/transcription-engine.ts)                   | implement this to add an engine                |
| whisper sidecar   | [src/main/engine/engines/whisper-server-engine.ts](src/main/engine/engines/whisper-server-engine.ts) | spawn, signature, HTTP `/inference`            |
| Runtime install   | [src/main/engine/sidecar/whisper-runtime.ts](src/main/engine/sidecar/whisper-runtime.ts)             | download + extract, manifest versioned         |
| Pinned versions   | [src/main/engine/sidecar/catalog.ts](src/main/engine/sidecar/catalog.ts)                             | `RUNTIME_VERSION`, assets, model catalog       |
| Keyboard hook     | [src/main/shortcuts/shortcut-manager.ts](src/main/shortcuts/shortcut-manager.ts)                     | one `uIOhook` for all bindings                 |
| Paste path        | [src/main/delivery/cursor-paster.ts](src/main/delivery/cursor-paster.ts)                             | clipboard snapshot + `SendInput`               |
| Win32 FFI         | [src/main/win32/api.ts](src/main/win32/api.ts)                                                       | koffi, no native build step                    |
| Settings          | [src/main/settings/store.ts](src/main/settings/store.ts)                                             | atomic JSON, versioned migrations              |
| Writable paths    | [src/main/paths.ts](src/main/paths.ts)                                                               | every path lives here, none elsewhere          |
| IPC handlers      | [src/main/ipc/register.ts](src/main/ipc/register.ts)                                                 | one place, one channel per name                |
| IPC contract      | [src/shared/ipc.ts](src/shared/ipc.ts)                                                               | channel names + audio constants                |
| Shared types      | [src/shared/types.ts](src/shared/types.ts)                                                           | `Settings`, `PipelineStatus`, history          |
| Renderer API      | [src/preload/index.ts](src/preload/index.ts)                                                         | the only bridge; `contextIsolation: true`      |
| UI                | [src/renderer/src/App.tsx](src/renderer/src/App.tsx)                                                 | four views, Tailwind 4, no component lib       |
| Capture graph     | [src/renderer/audio/capture.ts](src/renderer/audio/capture.ts)                                       | hidden window, AudioWorklet                    |

Design rationale, including every macOS→Windows substitution and why it was
chosen: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Feature parity against
VoiceInk: [docs/PARITY.md](docs/PARITY.md). Planned work and open questions:
[docs/quality-roadmap.md](docs/quality-roadmap.md). Read ARCHITECTURE.md before
changing the engine, the hook, or the paste path — each carries a reason that is
not visible from the code.

## Invariants

Breaking any of these fails silently or at runtime, never at compile time.

- **One audio format everywhere**: 16 kHz, mono, Float32 in `[-1, 1]`,
  1024-sample batches, written as 16-bit PCM WAV. `AUDIO_SAMPLE_RATE` and
  `AUDIO_CHANNELS` in [src/shared/ipc.ts](src/shared/ipc.ts) are the contract;
  whisper.cpp accepts nothing else.
- **Never log key identities.** The hook sees every keystroke on the machine.
  Match keycode and modifiers, then return. Only resolved bindings are logged,
  at capture time.
- **Do as little as possible per hook event.** No I/O and no heavy allocation in
  the keyboard callback.
- **The mini recorder stays `focusable: false`** and is shown with
  `showInactive()`. The paste is a synthesised `Ctrl+V` that goes to whatever has
  focus — a focusable recorder pastes into itself.
- **The `injecting` flag must wrap every synthesised keystroke.** Our own
  `Ctrl+V` comes back through the hook; the flag is what stops the feedback loop
  (held for the injection plus 120 ms of trailing key-up events).
- **Bindings whose main key is a modifier ignore modifier flags** when matching.
  Right Ctrl reports `ctrlKey: true` for itself, so exact-flag matching would
  never fire. See `MODIFIER_CODES` in
  [src/main/shortcuts/keycodes.ts](src/main/shortcuts/keycodes.ts).
- **Keycodes are libuiohook scancodes, not Win32 virtual keys.** Do not convert
  between the two by hand.
- **All writable paths go through `paths`.** No `app.getPath` call sites and no
  `join(userData, ...)` anywhere else.
- **Whisper params split command-line vs per-request.** Command-line params
  (`--model`, `--threads`, `--no-gpu`, `--vad`) restart the sidecar and reload
  the model; per-request params (`language`, `translate`, `prompt`, `beam_size`,
  `no_speech_thold`, `suppress_nst`) cost nothing. A param wired on the wrong
  side either has no effect or reloads the model on every phrase. The signature
  hash in `WhisperServerEngine` decides when a restart is needed — extend it
  whenever you add a command-line param.
- **`contextIsolation: true`, `nodeIntegration: false`** in every window. The
  renderer reaches the main process only through the preload API.

## Recipes

**Add a setting** — 1) extend `Settings` in
[src/shared/types.ts](src/shared/types.ts); 2) add the default in
[src/shared/settings-defaults.ts](src/shared/settings-defaults.ts); 3) if the
shape changed incompatibly, bump `SETTINGS_VERSION` and add a migration in
[src/main/settings/store.ts](src/main/settings/store.ts); 4) surface it in
[SettingsView.tsx](src/renderer/src/views/SettingsView.tsx). The store
deep-merges, so purely additive fields need no migration.

**Add an IPC channel** — name it in [src/shared/ipc.ts](src/shared/ipc.ts)
(`domain:verb`, events prefixed `evt:`), handle it in
[src/main/ipc/register.ts](src/main/ipc/register.ts), expose it in
[src/preload/index.ts](src/preload/index.ts) under its domain namespace, and
declare it in [src/preload/index.d.ts](src/preload/index.d.ts). Subscriptions
return an unsubscribe disposer — no bare `ipcRenderer.on`.

**Add a transcription engine** — implement `TranscriptionEngine` and select it in
the pipeline. Never call whisper directly from the pipeline; that interface
exists so an in-process koffi engine can land without touching the flow.

**Bump the whisper.cpp runtime** — change `RUNTIME_VERSION` and the asset
checksums in [catalog.ts](src/main/engine/sidecar/catalog.ts). The install
manifest compares versions, so existing installs re-download. Verify with
`npm run doctor`.

## Conventions

- Prettier owns formatting: no semicolons, single quotes, width 100, no trailing
  commas. Run `npm run format`; never hand-format.
- TypeScript is strict with `noUncheckedIndexedAccess`. Prefer narrowing over
  non-null assertions; `any` appears nowhere in `src/` — keep it that way.
- Import aliases: `@shared/*` everywhere, `@main/*` in main, `@renderer/*` in the
  UI. Relative imports only inside the same folder.
- Comments explain **why**, not what, and read as prose. Match the density of the
  file you are editing — most modules carry one doc comment stating the
  constraint that shaped them, and nothing else.
- Logging goes through `scoped('area')` from
  [src/main/logger.ts](src/main/logger.ts), never bare `console`.
- Commit messages: `type: imperative summary` (`feat`, `fix`, `docs`,
  `refactor`, `chore`), body explains the reason. No assistant attribution and
  no co-author trailers.
- Code, comments, and docs are English. Chat can be French.

## Traps

- Native deps (`better-sqlite3`, `uiohook-napi`, `koffi`) are N-API prebuilds
  bound to the Electron ABI. After changing the Electron version, run
  `npm run doctor` — an ABI mismatch only surfaces at load time.
- The three renderers (`index.html`, `mini/`, `audio/`) are separate Rollup
  inputs in [electron.vite.config.ts](electron.vite.config.ts). A new window
  needs an entry there or it silently 404s in the packaged build.
- `SetForegroundWindow` fails from a background process in many cases; focus
  restoration is best-effort by design, not a bug to fix.
- The hidden audio window needs `backgroundThrottling: false` and
  `--autoplay-policy=no-user-gesture-required` to hold a live `AudioContext`.
  Removing either kills capture once the main window is closed.
- `out/`, `release/`, and the runtime under `%APPDATA%/WinkInk` are build and
  user artefacts — never commit them, never treat them as source of truth.
