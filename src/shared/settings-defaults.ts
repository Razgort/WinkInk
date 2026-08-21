import type { Settings } from './types'

export const SETTINGS_VERSION = 1

/**
 * Filler words are matched case-insensitively on word boundaries.
 * Mirrors VoiceInk's FillerWordManager defaults, plus a French set.
 */
const DEFAULT_FILLER_WORDS = [
  'um',
  'uh',
  'erm',
  'hmm',
  'you know',
  'i mean',
  'like',
  'euh',
  'ben',
  'bah',
  'genre',
  'du coup'
]

/**
 * Seeds the default language from the OS locale instead of 'auto'.
 *
 * Whisper's language detection runs on the first 30 s window and is unreliable
 * on 1-3 s utterances -- a large share of real dictation -- so an explicit
 * code is the better default. 'auto' stays selectable in Settings.
 */
function systemLanguage(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale
    const code = locale.split('-')[0]?.toLowerCase()
    return code && /^[a-z]{2,3}$/.test(code) ? code : 'auto'
  } catch {
    return 'auto'
  }
}

export function defaultSettings(): Settings {
  return {
    version: SETTINGS_VERSION,
    activeModelId: null,
    language: systemLanguage(),
    translateToEnglish: false,
    inputDeviceId: null,
    hotkeys: {
      // Right Ctrl held down = push-to-talk. Ctrl+Shift+Space = toggle.
      pushToTalk: {
        keycode: 3613,
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        label: 'Right Ctrl (hold)'
      },
      toggle: {
        keycode: 57,
        ctrl: true,
        alt: false,
        shift: true,
        meta: false,
        label: 'Ctrl + Shift + Space'
      },
      cancel: {
        keycode: 1,
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        label: 'Escape'
      }
    },
    pushToTalkHoldMs: 250,
    paste: {
      method: 'clipboard-paste',
      autoPaste: true,
      restoreClipboardMs: 400,
      excludeFromClipboardHistory: true
    },
    audio: {
      playSounds: true,
      minDurationMs: 350,
      maxDurationMs: 300_000
    },
    postProcess: {
      trimWhitespace: true,
      removeFillerWords: false,
      fillerWords: DEFAULT_FILLER_WORDS,
      wordReplacements: [],
      dictionary: []
    },
    whisper: {
      threads: 0,
      useGpu: true,
      beamSize: 2,
      suppressNonSpeech: true,
      noSpeechThreshold: 0.6,
      // whisper.cpp's own defaults; the fallback ladder retries at higher
      // temperature when a window decodes badly instead of emitting garbage.
      entropyThold: 2.4,
      logprobThold: -1.0,
      temperatureInc: 0.2,
      // Only affects sessions longer than one 30 s window: without it a bad
      // early window contaminates every later one.
      noContext: true,
      initialPrompt: ''
    },
    ui: {
      showMiniRecorder: true,
      launchAtLogin: false,
      startMinimized: false,
      theme: 'system'
    },
    privacy: {
      storeAudio: false,
      historyRetentionDays: 0
    }
  }
}
