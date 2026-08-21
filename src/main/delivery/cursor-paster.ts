import { clipboard } from 'electron'
import { scoped } from '../logger'
import { VK, focusWindow, sendChord } from '../win32/api'
import type { PasteMethod } from '@shared/types'

const log = scoped('paste')

export interface DeliveryTarget {
  /** HWND captured when recording started, so focus can be restored. */
  hwnd: unknown
  processName: string
}

export interface DeliveryOptions {
  text: string
  method: PasteMethod
  restoreClipboardMs: number
  target: DeliveryTarget | null
}

/**
 * Guard flag read by the global keyboard hook. Synthesised Ctrl+V events come
 * back through the same low-level hook we listen on, so the hook must ignore
 * everything while an injection is in flight.
 */
let injecting = false

export function isInjecting(): boolean {
  return injecting
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Delivers text to whatever had focus when recording started.
 *
 * Windows offers no supported way to insert text into an arbitrary foreign
 * control, so this takes the same route VoiceInk does on macOS: stash the
 * clipboard, put the transcript there, synthesise the paste chord, then put
 * the old clipboard back.
 */
export async function deliverText(options: DeliveryOptions): Promise<boolean> {
  const { text, method, restoreClipboardMs, target } = options
  if (!text) return false

  // Snapshot both flavours so copied rich text survives the round trip.
  const previousText = clipboard.readText()
  const previousHtml = clipboard.readHTML()

  clipboard.writeText(text)

  if (method === 'clipboard-only') {
    log.info('clipboard-only mode, skipping paste chord')
    return true
  }

  injecting = true
  try {
    if (target?.hwnd) {
      const focused = focusWindow(target.hwnd)
      if (!focused) {
        log.warn(`could not restore focus to ${target.processName}, pasting anyway`)
      }
      // Give the target a moment to actually take focus before the keystroke.
      await sleep(40)
    }

    const accepted = sendChord(VK.V, [VK.CONTROL])
    if (accepted === 0) {
      log.error('SendInput rejected the paste chord; text is still on the clipboard')
      return false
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

  return true
}
