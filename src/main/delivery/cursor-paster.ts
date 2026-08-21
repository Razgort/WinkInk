import { clipboard } from 'electron'
import { scoped } from '../logger'
import {
  VK,
  focusWindow,
  getClipboardSequenceNumber,
  getForegroundWindow,
  isWindowElevated,
  sendChord,
  waitForModifiersRelease,
  writeClipboardTextExcluded
} from '../win32/api'
import type { PasteChord, PasteMethod, PasteOverride } from '@shared/types'

const log = scoped('paste')

export interface DeliveryTarget {
  /** HWND captured when recording started, so focus can be restored. */
  hwnd: unknown
  /** PID captured alongside, to verify the focus actually landed. */
  processId: number
  processName: string
}

export interface DeliveryOptions {
  text: string
  method: PasteMethod
  restoreClipboardMs: number
  /** Hide the transcript from Win+V history and the cloud clipboard. */
  excludeFromClipboardHistory: boolean
  overrides: PasteOverride[]
  target: DeliveryTarget | null
}

export interface DeliveryResult {
  /** True when the paste chord went out; false = text left on the clipboard. */
  pasted: boolean
  /** User-facing explanation when a paste was intended but not performed. */
  detail: string | null
}

/**
 * Guard flag read by the global keyboard hook. Synthesised Ctrl+V events come
 * back through the same low-level hook we listen on, so the hook must ignore
 * everything while an injection is in flight. Kept narrow: it is only raised
 * around SendInput itself, never while waiting on the user's real keys.
 */
let injecting = false

export function isInjecting(): boolean {
  return injecting
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizeProcess(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, '')
}

/** Pick the paste chord for a captured process name. Unlisted apps get Ctrl+V. */
export function pasteChordFor(
  processName: string | undefined,
  overrides: PasteOverride[]
): PasteChord {
  if (!processName) return 'ctrl-v'
  const needle = normalizeProcess(processName)
  const hit = overrides.find((entry) => normalizeProcess(entry.processName) === needle)
  return hit?.chord ?? 'ctrl-v'
}

function modifiersFor(chord: PasteChord): number[] {
  return chord === 'ctrl-shift-v' ? [VK.CONTROL, VK.SHIFT] : [VK.CONTROL]
}

/**
 * Delivers text to whatever had focus when recording started.
 *
 * Windows offers no supported way to insert text into an arbitrary foreign
 * control, so this takes the same route VoiceInk does on macOS: put the
 * transcript on the clipboard, synthesise the paste chord, then put the old
 * clipboard back. Every guard below covers a way that route silently
 * misfires; when one trips, the transcript deliberately STAYS on the
 * clipboard and the caller gets a `detail` to show, so the user is always one
 * Ctrl+V away from their text.
 */
export async function deliverText(options: DeliveryOptions): Promise<DeliveryResult> {
  const { text, method, restoreClipboardMs, excludeFromClipboardHistory, overrides, target } =
    options
  if (!text) return { pasted: false, detail: null }

  // Snapshot both flavours so copied rich text survives the round trip.
  const previousText = clipboard.readText()
  const previousHtml = clipboard.readHTML()

  let wrote = false
  if (excludeFromClipboardHistory) {
    wrote = await writeClipboardTextExcluded(text)
    if (!wrote) log.warn('raw clipboard write failed, falling back without exclusion formats')
  }
  if (!wrote) clipboard.writeText(text)
  const sequenceAfterWrite = getClipboardSequenceNumber()

  if (method === 'clipboard-only') {
    log.info('clipboard-only mode, skipping paste chord')
    return { pasted: false, detail: null }
  }

  // UIPI: SendInput to a higher-integrity window reports success and delivers
  // nothing. Detect it up front instead of pasting into the void.
  if (target && isWindowElevated(target.hwnd) === true) {
    log.warn(`${target.processName} is elevated, skipping injection`)
    return {
      pasted: false,
      detail: `${target.processName} is elevated — press Ctrl+V to paste.`
    }
  }

  if (target?.hwnd) {
    focusWindow(target.hwnd)
    // Give the target a moment to actually take focus before checking.
    await sleep(40)
    const current = getForegroundWindow()
    if (!current || (target.processId > 0 && current.processId !== target.processId)) {
      log.warn(`focus is on ${current?.processName ?? 'unknown'}, not ${target.processName}`)
      return {
        pasted: false,
        detail: `${target.processName} lost focus — the text is on the clipboard.`
      }
    }
  }

  // A toggle-stop fires on key-DOWN, so Ctrl+Shift can still be physically
  // held when a fast model finishes; the chord would become Ctrl+Shift+V.
  const released = await waitForModifiersRelease(1_500)
  if (!released) {
    log.warn('modifier keys still held after 1.5s, skipping injection')
    return {
      pasted: false,
      detail: 'A modifier key is still held — the text is on the clipboard.'
    }
  }

  injecting = true
  try {
    const chord = pasteChordFor(target?.processName, overrides)
    const accepted = sendChord(VK.V, modifiersFor(chord))
    if (accepted === 0) {
      log.error('SendInput rejected the paste chord; text is still on the clipboard')
      return { pasted: false, detail: 'Paste was blocked — the text is on the clipboard.' }
    }
  } finally {
    // Keep the guard up briefly so the trailing key-up events are swallowed.
    setTimeout(() => {
      injecting = false
    }, 120)
  }

  if (restoreClipboardMs > 0) {
    // Restore asynchronously: the target app has to read the clipboard first.
    setTimeout(() => {
      try {
        // If the sequence number moved, someone else wrote to the clipboard
        // in the meantime -- restoring now would clobber their copy.
        if (getClipboardSequenceNumber() !== sequenceAfterWrite) {
          log.info('clipboard changed since paste, skipping restore')
          return
        }
        if (previousHtml && previousHtml !== text) {
          clipboard.write({ text: previousText, html: previousHtml })
        } else {
          clipboard.writeText(previousText)
        }
      } catch (err) {
        log.warn('failed to restore the previous clipboard:', err)
      }
    }, restoreClipboardMs)
  }

  return { pasted: true, detail: null }
}
