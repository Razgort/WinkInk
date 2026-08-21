# Parity with VoiceInk

VoiceInk is roughly 400 Swift files. This tracks honestly what WinkInk covers
so far and what it does not, feature by feature, against VoiceInk's own
subsystem layout.

Legend: **done** · **partial** · **todo**

## Core dictation loop

| VoiceInk                                               | WinkInk                                                   | Status                                                                        |
| ------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `RecordingShortcutManager`, `ShortcutMonitor`          | `shortcuts/shortcut-manager.ts`                           | **done** — push-to-talk, toggle, cancel                                       |
| `ShortcutRecorder`, `ShortcutValidator`                | `shortcuts/keycodes.ts`, `HotkeyField`                    | **done** — rebinding via the real hook, exact modifier matching               |
| `CoreAudioRecorder`, `Recorder`                        | `renderer/audio/capture.ts` + `audio/recording-buffer.ts` | **done** — 16 kHz mono, AudioWorklet                                          |
| `VoiceInkEngine`, `TranscriptionPipeline`              | `engine/pipeline.ts`                                      | **done** — full state machine                                                 |
| `RecordingState`                                       | `RecordingState` in `shared/types.ts`                     | **done**                                                                      |
| `LibWhisper`, `WhisperTranscriptionService`            | `engine/engines/whisper-server-engine.ts`                 | **done** — resident model via sidecar                                         |
| `WhisperModelManager`, `TranscriptionModelRegistry`    | `engine/sidecar/model-manager.ts`, `catalog.ts`           | **done** — 9 models, size-verified                                            |
| `ModelPrewarmService`, `WhisperModelWarmupCoordinator` | `pipeline.prewarm()`                                      | **done**                                                                      |
| `VADModelManager` (`ggml-silero`)                      | downloaded with the runtime, `--vad` passed               | **done**                                                                      |
| `ClipboardManager`, `CursorPaster`, `PasteMethod`      | `delivery/cursor-paster.ts`                               | **done**                                                                      |
| `ActiveWindowService`                                  | `context/recording-context.ts`, `win32/api.ts`            | **done**                                                                      |
| `Transcription` (SwiftData model)                      | `db/history-repo.ts`                                      | **done**                                                                      |
| `WhisperPrompt`                                        | `postprocess/text-pipeline.ts` → `buildInitialPrompt`     | **done**                                                                      |
| `FillerWordManager`                                    | `removeFillerWords`                                       | **done**                                                                      |
| `WordReplacementService`, `WordReplacement`            | `applyReplacements`                                       | **done**                                                                      |
| `ParagraphFormatter`, `TranscriptionOutputFilter`      | `normaliseWhitespace`                                     | **partial** — whitespace and punctuation only, no paragraph segmentation      |
| `MenuBarManager`                                       | `tray/tray-manager.ts`                                    | **done**                                                                      |
| `MiniRecorder` / `RecorderUIManager`                   | `renderer/mini/`                                          | **done** — level meter, timer, cancel                                         |
| `LaunchAtLoginManager`                                 | `app.setLoginItemSettings`                                | **done**                                                                      |
| `UserDefaultsManager`, `AppDefaults`                   | `settings/store.ts`                                       | **done** — versioned, atomic, migration chain                                 |
| `TranscriptionAutoCleanupService`                      | `pruneOlderThan`                                          | **done**                                                                      |
| `AudioDeviceManager`                                   | device picker in Settings                                 | **partial** — selection works; no hot-swap or clamshell handling              |
| `SoundManager`, `CustomSoundManager`                   | —                                                         | **todo** — `playSounds` setting exists but plays nothing                      |
| `MediaController`, `PlaybackController`                | —                                                         | **todo** — no pausing of media while recording                                |
| `Dashboard*` views                                     | `views/DashboardView.tsx`                                 | **partial** — counters and a 7-day chart; no peak-hours or productivity cards |
| `HistoryWindowController`                              | `views/HistoryView.tsx`                                   | **done** — search, paging, copy, delete                                       |
| `LogExporter`, `SystemInfoService`                     | `doctor.ts`                                               | **partial** — self-check exists; no export bundle                             |

## Not started

### Modes (VoiceInk's biggest subsystem, ~40 files)

Per-app configuration: detect the foreground app and swap model, language,
prompt and AI behaviour accordingly. The foundation is in place —
`captureContext()` already returns process name, full path and window title on
every session — but nothing consumes it beyond history attribution yet.

Missing: `ModeConfig` storage, the trigger matching engine
(`ModeTriggerModels`, `ModeTriggerWordDetectionService`), the editor UI, and
`StarterModeFactory` templates.

`BrowserURLService` is the awkward part: VoiceInk reads the active tab URL via
ten AppleScript files. Windows has no equivalent; it would need UI Automation
per browser, which is brittle. Window-title heuristics are the realistic
fallback.

### AI enhancement (~11 files)

`AIEnhancementService`, `AIChatCompletionService`, `CustomPrompt`,
`PromptTemplates`, `ReasoningConfig`, `OllamaService`. Post-processing the
transcript through an LLM to reformat, summarise or rewrite it.

Nothing here is Windows-specific — it is HTTP against OpenAI-compatible
endpoints plus Ollama. It is a substantial feature, not a hard one.

### Cloud transcription providers (~15 files)

AssemblyAI, Cartesia, Deepgram, ElevenLabs, Gemini, Groq, Mistral, OpenAI,
Soniox, Speechmatics, xAI, plus a custom OpenAI-compatible endpoint.
`TranscriptionEngine` is the seam these plug into; each is an HTTP client and a
credential entry.

Needs a secret store first — DPAPI via koffi, or `safeStorage`.

### Streaming transcription (~15 files)

Real-time partial results over WebSocket, with `WordAgreementEngine` reconciling
revisions. Upstream ships `whisper-stream.exe` in the same release, so a local
streaming path is available too.

### Other

| VoiceInk                                               | Note                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `AssistantSession`, `AssistantChatService`             | Conversational voice assistant mode                                |
| `ScreenCaptureService`, `SelectedTextService`          | Screen and selection context feeding the prompt                    |
| `AudioFileTranscriptionService`, `AudioTranscribeView` | Batch transcription of existing files                              |
| `ImportExportService`, `BackupImporter`, CSV export    | Backup and portability                                             |
| `LicenseManager`, `PolarService`, `LicenseViewModel`   | Commercial licensing — not applicable                              |
| `AnnouncementsService`                                 | Server-driven in-app announcements                                 |
| `UpdaterViewModel` (Sparkle)                           | `electron-updater` is wired but has no publish target              |
| `AppShortcuts` (App Intents)                           | No Windows equivalent worth building                               |
| `NativeAppleTranscriptionService`                      | Windows has an on-device speech API, but it is well behind whisper |
| Localisation (`Localizable.xcstrings`)                 | UI is English-only; no i18n layer                                  |
| Onboarding flow                                        | Replaced by the setup banner on the dashboard                      |

## Deliberate divergences

- **English-only UI.** Adding an i18n layer before the feature set settles would
  mean re-translating repeatedly.
- **No cloud providers by default.** VoiceInk ships them; starting local-only
  keeps the privacy claim unqualified until a secret store exists.
- **`--doctor` instead of a settings diagnostics panel.** A headless check that
  exits non-zero also works as a CI gate and a post-install verification.
- **Parakeet deferred.** `parakeet.dll` and `parakeet-cli.exe` are already in
  the runtime download, but the model catalog and CLI arguments differ enough
  from whisper's to need their own engine implementation.

## Verified

Run `npm run doctor` to reproduce:

```
PASS  win32 bindings             foreground: claude.exe
PASS  sqlite database            0 transcriptions stored
PASS  keyboard hook              uiohook-napi loaded
PASS  runtime install            v1.9.2 (cpu), vad=true
PASS  model available            ggml-tiny
PASS  engine warm                loaded in 432 ms on 127.0.0.1:54626
PASS  inference                  690 ms for 352078 bytes -> "And so my fellow
                                 Americans ask not what your country can do
                                 for you, ask what you can do f"
7/7 checks passed
```

Verified separately: `sizeof(INPUT) == 40` and `SendInput` accepting a
synthesised chord; app startup creating tray, all three windows, the keyboard
hook, and a warm engine in 415 ms; clean shutdown leaving no orphaned sidecar.

**Not yet verified:** live microphone capture. It needs someone to speak into a
microphone, so the capture graph is the one leg of the loop that has not been
exercised end to end.
