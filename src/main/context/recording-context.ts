import { getForegroundWindow } from '../win32/api'
import type { DeliveryTarget } from '../delivery/cursor-paster'
import type { ActiveWindowInfo } from '@shared/types'

/**
 * Snapshot of what the user was looking at when recording started.
 *
 * Two jobs: remember where the text has to go (our own windows will not steal
 * focus, but the user can still click elsewhere mid-dictation), and record
 * which app the transcript belongs to. This is also the input VoiceInk's
 * "Modes" feature keys off to pick per-app settings.
 */
export interface RecordingContext {
  target: DeliveryTarget | null
  appName: string | null
  appPath: string | null
  windowTitle: string | null
}

const EMPTY: RecordingContext = {
  target: null,
  appName: null,
  appPath: null,
  windowTitle: null
}

export function captureContext(): RecordingContext {
  const window = getForegroundWindow()
  if (!window) return EMPTY
  return {
    target: { hwnd: window.hwnd, processId: window.processId, processName: window.processName },
    appName: window.processName || null,
    appPath: window.processPath || null,
    windowTitle: window.title || null
  }
}

export function activeWindowInfo(): ActiveWindowInfo | null {
  const window = getForegroundWindow()
  if (!window) return null
  return {
    hwnd: window.hwndText,
    title: window.title,
    processName: window.processName,
    processPath: window.processPath
  }
}
