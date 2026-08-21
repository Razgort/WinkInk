# Architecture

WinkInk ports VoiceInk to Windows. The product idea transfers directly; almost
none of the implementation does, because VoiceInk leans on macOS APIs
throughout. This document records the substitutions and why each was chosen.

## Platform substitutions

| Concern          | VoiceInk (macOS)                         | WinkInk (Windows)                                                 | Why                                                                                                                                       |
| ---------------- | ---------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Shell            | Swift + SwiftUI, native app              | Electron 43 + React + TypeScript                                  | TypeScript was the requirement; Electron is the only shell that gives global hooks, a tray, and native module access in one process model |
| Speech engine    | `whisper.xcframework`, linked in-process | `whisper-server.exe` from `whisper-bin-x64`, spawned as a sidecar | See [Engine](#engine)                                                                                                                     |
| Parakeet models  | FluidAudio (Swift package)               | `parakeet.dll` in the same whisper.cpp release                    | Upstream absorbed Parakeet, so one download covers both                                                                                   |
| Global shortcuts | `KeyboardShortcuts` package              | `uiohook-napi`                                                    | Electron's `globalShortcut` reports key-down only; push-to-talk needs key-up                                                              |
| Text insertion   | `CursorPaster` + Accessibility API       | clipboard + synthesised `Ctrl+V` via `SendInput`                  | Windows has no supported way to write into a foreign control                                                                              |
| Active window    | `ActiveWindowService` (NSWorkspace)      | `GetForegroundWindow` + `QueryFullProcessImageNameW` via koffi    | Direct Win32, no dependency                                                                                                               |
| Menu bar         | `MenuBarManager` (NSStatusItem)          | Electron `Tray`                                                   | Direct equivalent                                                                                                                         |
| Settings         | `UserDefaults`                           | hand-rolled atomic JSON store                                     | `electron-store` v10 is ESM-only and fights the CJS main bundle for no gain                                                               |
| History          | SwiftData                                | SQLite via `better-sqlite3`                                       | Ships N-API prebuilds, needs no rebuild                                                                                                   |
| Secrets          | Keychain                                 | not yet needed                                                    | No cloud providers wired up yet                                                                                                           |
| Updates          | Sparkle                                  | `electron-updater` (wired, unconfigured)                          | Needs a publish target to be useful                                                                                                       |
| Launch at login  | `LaunchAtLogin` package                  | `app.setLoginItemSettings`                                        | Direct equivalent                                                                                                                         |
| VAD              | bundled `ggml-silero-v5.1.2.bin`         | same file, downloaded with the runtime                            | Same model, same upstream                                                                                                                 |

## Engine

VoiceInk links whisper.cpp as a framework and keeps the model resident,
pre-warming it so the first dictation is not the slow one. Reproducing _that
property_ matters more than reproducing the linking strategy.

Three options were considered:

1. **`smart-whisper`** — an N-API binding to whisper.cpp. Rejected: its
   `install` script is `node-gyp rebuild`, so every user needs Visual Studio
   Build Tools, and Windows gets CPU-only support unless you compile
   `libwhisper` yourself.
2. **`whisper-cli.exe` per utterance** — trivially robust, but reloads the
   model on every phrase. That is precisely the latency VoiceInk avoids.
3. **`whisper-server.exe` as a persistent sidecar** — chosen. The official
   Windows release ships it alongside `whisper.dll`, `parakeet.dll`, and
   per-microarchitecture `ggml-cpu-*.dll` that are selected at load time. The
   process is spawned once, holds the model in RAM, and answers HTTP on
   `127.0.0.1` on an ephemeral port. Zero compilation; GPU support by swapping
   in the CUDA pack.

Measured on an Alder Lake laptop, CPU only, `ggml-tiny`: model load 432 ms,
then 11 seconds of speech transcribed in 690 ms.

A future in-process engine (koffi FFI straight into `whisper.dll`) would shave
the HTTP hop. `TranscriptionEngine` exists so that can be added without
touching the pipeline.

### Command-line vs request-level parameters

Whisper settings split in two, and the split drives when the sidecar restarts:

- **Command line** (`--model`, `--threads`, `--no-gpu`, `--vad`): changing any
  of these restarts the process and reloads the model. `WhisperServerEngine`
  hashes them into a signature and compares before reusing a running server.
- **Per request** (`language`, `translate`, `prompt`, `beam_size`,
  `no_speech_thold`, `suppress_nst`): sent with each inference call, so
  changing them costs nothing.

## Process and window layout

| Window | Visible         | Role                                                             |
| ------ | --------------- | ---------------------------------------------------------------- |
| main   | optional        | Configuration UI. Closing it hides it; the app lives in the tray |
| mini   | while recording | Floating status and level meter. `focusable: false`              |
| audio  | never           | Owns the microphone capture graph                                |

The capture graph deliberately lives in its own hidden window rather than in
the main window or the mini recorder. It must keep running when the main window
is closed and when the mini recorder is switched off, and it must not be
subject to background throttling. `backgroundThrottling: false` plus
`--autoplay-policy=no-user-gesture-required` is what lets a hidden,
never-focused page hold a live `AudioContext`.

The mini recorder is `focusable: false` and shown with `showInactive()` for a
specific reason: the transcript is pasted with a synthesised `Ctrl+V`, which
goes to whatever has focus. A recorder window that could take focus would paste
into itself.

## Audio contract

One format throughout: **16 kHz, mono, Float32 in `[-1, 1]`**, batched at 1024
samples (~64 ms). The `AudioContext` is constructed at 16 kHz so Chromium's
resampler handles rate conversion. Batches cross IPC as `ArrayBuffer`,
accumulate in `RecordingBuffer`, and are written as 16-bit PCM WAV — the only
format whisper.cpp accepts.

An `AudioWorklet` (loaded from a blob URL, so no bundler path juggling) does
the batching off the main thread, with a `ScriptProcessorNode` fallback.

## Keyboard hook

One `uIOhook` instance handles every binding. It sees all keystrokes on the
machine, which imposes two rules:

- **Do as little as possible per event.** Match keycode and modifiers, then
  return.
- **Never log key identities.** Only resolved bindings are logged, at capture
  time.

Two subtleties:

- When the bound key _is_ a modifier (Right Ctrl for push-to-talk), the
  modifier flags are ignored during matching — pressing Right Ctrl reports
  `ctrlKey: true` for itself, so requiring exact flags would never match.
- Our own synthesised `Ctrl+V` comes back through the hook. `cursor-paster`
  raises an `injecting` flag that the hook checks first, for the duration of
  the injection plus 120 ms to swallow trailing key-up events.

## Paste path

1. Snapshot the clipboard (text and HTML).
2. Write the transcript.
3. Restore focus to the HWND captured at record start (best effort — Windows
   blocks `SetForegroundWindow` from background processes in many cases).
4. `SendInput` a Ctrl-down / V-down / V-up / Ctrl-up batch in one call, so
   nothing can interleave.
5. Restore the clipboard after a configurable delay, because the target app
   reads the clipboard asynchronously.

The `INPUT` struct layout is asserted at load (`sizeof == 40` on x64); a wrong
layout makes `SendInput` return 0 with no other symptom.

## Data locations

Everything under `%APPDATA%\WinkInk`:

```
settings.json     atomic JSON, versioned, with a migration chain
history.db        SQLite, WAL, migrated via user_version
runtime/          extracted whisper.cpp release + runtime.json manifest
models/           GGML model files
audio/            WAVs, deleted after transcription unless retention is on
logs/             electron-log output
```

`app.setName('WinkInk')` runs before anything reads `userData`, so unpackaged
development runs use the same folder as the packaged app instead of
`Roaming\Electron`.

## Robustness notes

- **Model integrity.** A model counts as installed only if its size matches the
  catalog, so a truncated download surfaces as missing rather than as a decode
  error deep in whisper.
- **Partial downloads.** Everything streams to `.part` and is renamed on
  success only.
- **Orphaned sidecars.** Windows does not kill child processes with the parent,
  so a hard crash can leave a server holding a model in RAM. Startup kills
  stale `whisper-server.exe` processes whose executable path matches our own
  runtime directory — never one the user started themselves.
- **Zip extraction.** Uses the absolute path to `System32\tar.exe` (bsdtar),
  not `tar` by name: Git for Windows puts GNU tar earlier on PATH, and GNU tar
  cannot read a zip at all. PowerShell's `Expand-Archive` is the fallback.
- **Native modules in asar.** `better-sqlite3`, `uiohook-napi` and `koffi` are
  unpacked by `electron-builder`; native binaries cannot be loaded from inside
  an archive.

## Dependency stance

Five runtime dependencies, chosen so no user needs a build toolchain:

| Package            | Role                 | Prebuilt?                                            |
| ------------------ | -------------------- | ---------------------------------------------------- |
| `better-sqlite3`   | history              | N-API prebuilds, ABI-stable across Node and Electron |
| `uiohook-napi`     | global keyboard hook | N-API prebuilds                                      |
| `koffi`            | Win32 FFI            | ships its own binary                                 |
| `electron-updater` | updates              | pure JS                                              |
| `electron-log`     | logging              | pure JS                                              |

`electron-builder install-app-deps` was deliberately removed from
`postinstall`: it invokes `node-gyp` unconditionally and fails with "Could not
find any Visual Studio installation" even though every dependency here already
ships an ABI-stable prebuilt binary.

Win32 access goes through koffi rather than a compiled addon for the same
reason — no toolchain, and the seven calls needed are a few lines each.
