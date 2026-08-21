/**
 * Types shared by the main process, the preload bridge and the renderer.
 * Nothing here may import Electron or Node built-ins.
 */

/** Mirrors VoiceInk's RecordingState. The pipeline is a strict state machine. */
export type RecordingState =
  'idle' | 'arming' | 'recording' | 'transcribing' | 'delivering' | 'error'

export interface PipelineStatus {
  state: RecordingState
  sessionId: string | null
  startedAt: number | null
  /** Human readable detail for the current state (error text, model name...). */
  message: string | null
  /** Text produced by the last completed session. */
  lastText: string | null
  /** Partial transcript accumulated while recording. Null when idle. */
  liveText: string | null
}

/** How the transcript reaches the user's cursor. */
export type PasteMethod = 'clipboard-paste' | 'clipboard-only'

/** Synthesised paste chord. Windows Terminal swallows plain Ctrl+V. */
export type PasteChord = 'ctrl-v' | 'ctrl-shift-v'

export interface PasteOverride {
  processName: string
  chord: PasteChord
}

/**
 * A global hotkey expressed in uiohook keycodes so it can be matched on
 * both key-down and key-up (Electron's globalShortcut cannot see key-up,
 * which push-to-talk requires).
 */
export interface HotkeyBinding {
  keycode: number
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  /** Rendered label, e.g. "Ctrl + Shift + Space". Cached for the UI. */
  label: string
}

export interface WordReplacement {
  id: string
  from: string
  to: string
  wholeWord: boolean
  enabled: boolean
}

export interface Settings {
  version: number
  activeModelId: string | null
  /** ISO 639-1 code, or 'auto' for whisper's language detection. */
  language: string
  translateToEnglish: boolean
  inputDeviceId: string | null
  hotkeys: {
    toggle: HotkeyBinding | null
    pushToTalk: HotkeyBinding | null
    cancel: HotkeyBinding | null
  }
  /** A push-to-talk press shorter than this is treated as a toggle instead. */
  pushToTalkHoldMs: number
  paste: {
    method: PasteMethod
    autoPaste: boolean
    /** Delay before the previous clipboard content is put back. */
    restoreClipboardMs: number
    /**
     * Mark the transcript so Win+V history, the cloud clipboard and clipboard
     * managers skip it. Without this every dictation is persisted by the OS.
     */
    excludeFromClipboardHistory: boolean
    /**
     * Per-process paste chord. Windows Terminal and conhost treat Ctrl+V as
     * literal input, so they default to Ctrl+Shift+V.
     */
    overrides: PasteOverride[]
  }
  audio: {
    playSounds: boolean
    /** Minimum recording length; shorter sessions are discarded. */
    minDurationMs: number
    maxDurationMs: number
  }
  /**
   * Live transcription while recording (wispr-parity Phase S). The preview
   * re-decodes the open window as speech arrives; once the window outgrows
   * maxWindowMs the latest pause finalizes a span permanently, so the tail
   * decode at release stays short. Disabled or failed streaming falls back to
   * a single-shot of the whole buffer.
   */
  streaming: {
    enabled: boolean
    /** A pause must last at least this long to become a window boundary. */
    minSilenceMs: number
    /** Never finalize a span shorter than this. */
    minSpanMs: number
    /** Open-window ceiling; beyond it the latest pause closes a span. */
    maxWindowMs: number
    /** New audio required before the preview decodes the window again. */
    previewMinNewMs: number
  }
  postProcess: {
    trimWhitespace: boolean
    removeFillerWords: boolean
    fillerWords: string[]
    wordReplacements: WordReplacement[]
    /** Personal dictionary, fed to whisper as an initial prompt. */
    dictionary: string[]
  }
  whisper: {
    threads: number
    useGpu: boolean
    beamSize: number
    suppressNonSpeech: boolean
    noSpeechThreshold: number
    /** Decoder falls back to a higher temperature above this entropy. */
    entropyThold: number
    /** Decoder falls back when mean token log-probability drops below this. */
    logprobThold: number
    /** Temperature step of the fallback ladder; 0 disables fallback retries. */
    temperatureInc: number
    /** Do not condition on prior text across 30 s windows (launch flag). */
    noContext: boolean
    initialPrompt: string
  }
  ui: {
    showMiniRecorder: boolean
    launchAtLogin: boolean
    startMinimized: boolean
    theme: 'system' | 'dark' | 'light'
  }
  privacy: {
    storeAudio: boolean
    /** 0 keeps history forever. */
    historyRetentionDays: number
  }
}

export interface TranscriptionRecord {
  id: number
  createdAt: number
  durationMs: number
  transcribeMs: number
  text: string
  rawText: string
  modelId: string
  language: string
  wordCount: number
  appName: string | null
  appPath: string | null
  windowTitle: string | null
  audioPath: string | null
}

export interface HistoryQuery {
  limit: number
  offset: number
  search: string | null
}

export interface HistoryPage {
  rows: TranscriptionRecord[]
  total: number
}

export interface HistoryStats {
  totalSessions: number
  totalWords: number
  totalAudioMs: number
  /** Words per minute of speech, across all sessions. */
  averageWpm: number
  last7Days: { day: string; sessions: number; words: number }[]
}

export type ModelFamily = 'whisper' | 'parakeet'

export interface ModelDescriptor {
  id: string
  label: string
  family: ModelFamily
  sizeBytes: number
  /** Expected sha256 of the file, from the Hugging Face LFS metadata. */
  sha256: string
  url: string
  multilingual: boolean
  recommended: boolean
  notes: string
}

export interface ModelState extends ModelDescriptor {
  installed: boolean
  path: string | null
  active: boolean
}

export type RuntimeVariant = 'cpu' | 'cublas'

export interface RuntimeStatus {
  installed: boolean
  version: string | null
  variant: RuntimeVariant | null
  dir: string
  serverRunning: boolean
  serverPort: number | null
  loadedModelId: string | null
}

export interface DownloadProgress {
  kind: 'runtime' | 'model'
  id: string
  received: number
  total: number
  done: boolean
  error: string | null
}

export interface ActiveWindowInfo {
  hwnd: string
  title: string
  processName: string
  processPath: string
}

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  userDataDir: string
}

/** Recursive partial, used for settings patches coming from the renderer. */
export type DeepPartial<T> = T extends (infer U)[]
  ? U[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T
