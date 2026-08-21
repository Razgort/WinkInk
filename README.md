# WinkInk

Voice-to-text for Windows. Hold a key anywhere in Windows, speak, release — the
transcript appears at your cursor. Everything runs locally: no account, no API
key, no audio leaving the machine.

A TypeScript reimplementation of [VoiceInk](https://github.com/beingpax/VoiceInk)
(macOS, Swift) for Windows. Same idea, same local-first stance, same
whisper.cpp engine underneath — different platform plumbing, because almost
every mechanism VoiceInk relies on is macOS-specific.

## Status

The dictation loop works end to end: hotkey → capture → local whisper →
clean-up → paste at cursor → history. See [docs/PARITY.md](docs/PARITY.md) for
exactly which VoiceInk features are in and which are not yet.

## Requirements

- Windows 10 1803 or later, x64
- Node.js 22+ and npm (development only)
- No Visual Studio, no Python, no CMake — every native dependency ships an
  N-API prebuilt binary

## Getting started

```bash
npm install
```

```bash
npm run dev
```

On first launch, open **Models** and install the speech engine (an 8 MB
download), then pick a transcription model. **Large v3 Turbo (quantized)**,
574 MB, is the recommended default; **Base**, 148 MB, is the fast option.

Then hold **Right Ctrl** anywhere in Windows and start talking.

## Self-check

```bash
npm run doctor
```

Runs headless and exercises everything except the microphone: native bindings,
the database, engine install, model download, model load, and one real
inference pass. Point it at a WAV to check transcription quality:

```bash
npm run build && npx electron . --doctor --wav C:\path\to\sample.wav
```

## Build an installer

```bash
npm run package
```

Produces an NSIS installer under `release/`.

## How it works

```
Right Ctrl held            uiohook-napi (low-level keyboard hook)
      |
      v
capture graph              hidden renderer, AudioWorklet at 16 kHz mono
      |  Float32 batches over IPC
      v
WAV on disk                16-bit PCM, the only format whisper.cpp accepts
      |
      v
whisper-server.exe         local sidecar, model resident in RAM
      |  HTTP POST /inference on 127.0.0.1
      v
text clean-up              filler words, replacements, whitespace
      |
      v
clipboard + Ctrl+V         SendInput via koffi, clipboard restored after
      |
      v
SQLite history
```

The engine is the official `whisper-bin-x64` release from
[ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp), pinned to a
known version and downloaded on first run. It is kept alive as a child process
so the model stays loaded between phrases — the same property VoiceInk gets by
linking whisper.cpp into the app, without needing a C++ toolchain on the user's
machine.

Full design notes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Privacy

- Audio is captured to a temporary WAV, transcribed locally, and deleted —
  unless you turn on **Keep the audio files**.
- Transcripts are stored in a local SQLite database you can clear at any time.
- The only outbound network traffic is downloading the engine and the models,
  from GitHub Releases and Hugging Face.
- The keyboard hook sees every keystroke on the machine, because that is the
  only way to detect key release for push-to-talk. It matches against your
  bindings and discards everything else; nothing is logged or stored.

## Licence

GPL-3.0-or-later, matching VoiceInk.
