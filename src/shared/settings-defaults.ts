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

export function defaultSettings(): Settings {
  return {
    version: SETTINGS_VERSION,
    activeModelId: null,
    language: 'auto',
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
      restoreClipboardMs: 400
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
