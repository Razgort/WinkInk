import { EventEmitter } from 'node:events'
import { uIOhook, type UiohookKeyboardEvent } from 'uiohook-napi'
import { scoped } from '../logger'
import { settingsStore } from '../settings/store'
import { isInjecting } from '../delivery/cursor-paster'
import { bindingFromEvent, isModifier, matchesBinding } from './keycodes'
import type { HotkeyBinding, Settings } from '@shared/types'

const log = scoped('shortcuts')

export interface ShortcutEvents {
  /** Toggle press: start if idle, stop if recording. */
  toggle: []
  /** Push-to-talk key held past the threshold. */
  pushStart: []
  /** Push-to-talk key released. */
  pushStop: []
  cancel: []
  /** A key was captured while rebinding a shortcut. */
  captured: [HotkeyBinding]
}

/**
 * Owns the single system-wide keyboard hook.
 *
 * Electron's globalShortcut only reports key-down, so push-to-talk (record
 * while held) is impossible with it. libuiohook gives both edges, at the cost
 * of seeing every keystroke on the machine -- so this class does as little as
 * possible per event and never logs key identities at info level.
 */
class ShortcutManager extends EventEmitter {
  private started = false
  private capturing = false
  private pushHeld = false
  private pushArmed = false
  private pushTimer: NodeJS.Timeout | null = null
  private recordingActive = false

  start(): void {
    if (this.started) return
    try {
      uIOhook.on('keydown', (event) => this.onKeyDown(event))
      uIOhook.on('keyup', (event) => this.onKeyUp(event))
      uIOhook.start()
      this.started = true
      log.info('global keyboard hook started')
    } catch (err) {
      log.error('failed to start the keyboard hook:', err)
    }
  }

  stop(): void {
    if (!this.started) return
    try {
      uIOhook.stop()
    } catch (err) {
      log.warn('failed to stop the keyboard hook:', err)
    }
    this.clearPushTimer()
    this.started = false
  }

  /** Tells the manager whether a recording is in progress, to gate Escape. */
  setRecordingActive(active: boolean): void {
    this.recordingActive = active
  }

  /** Next key press is reported as `captured` instead of firing an action. */
  beginCapture(): void {
    this.capturing = true
  }

  cancelCapture(): void {
    this.capturing = false
  }

  private hotkeys(): Settings['hotkeys'] {
    return settingsStore.get().hotkeys
  }

  private clearPushTimer(): void {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer)
      this.pushTimer = null
    }
  }

  private onKeyDown(event: UiohookKeyboardEvent): void {
    // Our own synthesised Ctrl+V comes back through this hook.
    if (isInjecting()) return

    if (this.capturing) {
      // Ignore bare modifier taps unless the user really holds one alone;
      // treating them as the binding is what makes "Right Ctrl" possible.
      this.capturing = false
      const binding = bindingFromEvent(event)
      log.info(`captured binding: ${binding.label}`)
      this.emit('captured', binding)
      return
    }

    const { toggle, pushToTalk, cancel } = this.hotkeys()

    if (this.recordingActive && matchesBinding(cancel, event)) {
      this.emit('cancel')
      return
    }

    if (matchesBinding(pushToTalk, event)) {
      // Key repeat fires keydown continuously; only the first edge counts.
      if (this.pushHeld) return
      this.pushHeld = true
      this.clearPushTimer()
      const holdMs = settingsStore.get().pushToTalkHoldMs
      this.pushTimer = setTimeout(
        () => {
          this.pushTimer = null
          if (!this.pushHeld) return
          this.pushArmed = true
          this.emit('pushStart')
        },
        Math.max(0, holdMs)
      )
      return
    }

    if (matchesBinding(toggle, event)) {
      this.emit('toggle')
    }
  }

  private onKeyUp(event: UiohookKeyboardEvent): void {
    if (isInjecting()) return

    const { pushToTalk } = this.hotkeys()
    if (!matchesBinding(pushToTalk, event)) return

    this.pushHeld = false
    this.clearPushTimer()
    if (this.pushArmed) {
      this.pushArmed = false
      this.emit('pushStop')
    }
    // A press shorter than the hold threshold is deliberately ignored, so a
    // stray tap on Right Ctrl does not fire a one-frame recording.
  }
}

export const shortcutManager = new ShortcutManager()

/** Re-exported so the settings UI can validate a binding before saving. */
export { isModifier }
