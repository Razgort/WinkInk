import { UiohookKey } from 'uiohook-napi'
import type { HotkeyBinding } from '@shared/types'

/**
 * uiohook keycodes are libuiohook's own scancode-derived values, not Win32
 * virtual keys. Bindings are stored as these codes because push-to-talk needs
 * key-up events, which Electron's globalShortcut cannot report.
 */

/** Codes that are themselves modifiers and must never be a binding's main key. */
export const MODIFIER_CODES = new Set<number>([
  UiohookKey.Ctrl,
  UiohookKey.CtrlRight,
  UiohookKey.Alt,
  UiohookKey.AltRight,
  UiohookKey.Shift,
  UiohookKey.ShiftRight,
  UiohookKey.Meta,
  UiohookKey.MetaRight
])

const DISPLAY_OVERRIDES: Record<number, string> = {
  [UiohookKey.Ctrl]: 'Left Ctrl',
  [UiohookKey.CtrlRight]: 'Right Ctrl',
  [UiohookKey.Alt]: 'Left Alt',
  [UiohookKey.AltRight]: 'Right Alt',
  [UiohookKey.Shift]: 'Left Shift',
  [UiohookKey.ShiftRight]: 'Right Shift',
  [UiohookKey.Meta]: 'Left Win',
  [UiohookKey.MetaRight]: 'Right Win',
  [UiohookKey.Space]: 'Space',
  [UiohookKey.Escape]: 'Esc',
  [UiohookKey.CapsLock]: 'Caps Lock',
  [UiohookKey.Backquote]: '`',
  [UiohookKey.Quote]: "'",
  [UiohookKey.Semicolon]: ';',
  [UiohookKey.Comma]: ',',
  [UiohookKey.Period]: '.',
  [UiohookKey.Slash]: '/'
}

/** Built once from UiohookKey so every named key gets a readable label. */
const CODE_TO_NAME: Map<number, string> = (() => {
  const map = new Map<number, string>()
  for (const [name, code] of Object.entries(UiohookKey)) {
    if (typeof code !== 'number') continue
    // The first name wins; UiohookKey has a few aliases pointing at one code.
    if (!map.has(code)) map.set(code, name)
  }
  for (const [code, label] of Object.entries(DISPLAY_OVERRIDES)) {
    map.set(Number(code), label)
  }
  return map
})()

export function keyName(keycode: number): string {
  return CODE_TO_NAME.get(keycode) ?? `Key ${keycode}`
}

export function isModifier(keycode: number): boolean {
  return MODIFIER_CODES.has(keycode)
}

export interface HookEventLike {
  keycode: number
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

export function formatBinding(binding: Omit<HotkeyBinding, 'label'>): string {
  const parts: string[] = []
  if (binding.ctrl) parts.push('Ctrl')
  if (binding.alt) parts.push('Alt')
  if (binding.shift) parts.push('Shift')
  if (binding.meta) parts.push('Win')
  parts.push(keyName(binding.keycode))
  return parts.join(' + ')
}

/** Builds a storable binding from a raw hook event. */
export function bindingFromEvent(event: HookEventLike): HotkeyBinding {
  const base = {
    keycode: event.keycode,
    // A modifier used as the main key must not also count as a required
    // modifier, otherwise the binding can never match.
    ctrl: event.ctrlKey && !isModifier(event.keycode),
    alt: event.altKey && !isModifier(event.keycode),
    shift: event.shiftKey && !isModifier(event.keycode),
    meta: event.metaKey && !isModifier(event.keycode)
  }
  return { ...base, label: formatBinding(base) }
}

/**
 * Exact match on the main key and on every modifier. Requiring modifiers to
 * match exactly is what stops Ctrl+Shift+Space from also firing on
 * Ctrl+Alt+Shift+Space.
 */
export function matchesBinding(binding: HotkeyBinding | null, event: HookEventLike): boolean {
  if (!binding) return false
  if (binding.keycode !== event.keycode) return false
  // When the binding's main key *is* a modifier, ignore the modifier flags:
  // pressing Right Ctrl reports ctrlKey true for itself.
  if (isModifier(binding.keycode)) return true
  return (
    binding.ctrl === event.ctrlKey &&
    binding.alt === event.altKey &&
    binding.shift === event.shiftKey &&
    binding.meta === event.metaKey
  )
}
