import koffi from 'koffi'
import { scoped } from '../logger'

const log = scoped('win32')

/**
 * Direct FFI bindings to the handful of Win32 calls WinkInk needs.
 * koffi ships a prebuilt binary, so this requires no C++ toolchain --
 * unlike a node-gyp addon, which would need Visual Studio Build Tools.
 */

const user32 = koffi.load('user32.dll')
const kernel32 = koffi.load('kernel32.dll')

// --- keyboard input structures -------------------------------------------
// On x64, INPUT is 40 bytes: a 4-byte type tag, 4 bytes of padding, then a
// union whose largest member (MOUSEINPUT) is 32 bytes. KEYBDINPUT only fills
// the first 24 of those, so the tail is declared as explicit padding.
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16_t',
  wScan: 'uint16_t',
  dwFlags: 'uint32_t',
  time: 'uint32_t',
  dwExtraInfo: 'uint64_t'
})

const INPUT = koffi.struct('INPUT', {
  type: 'uint32_t',
  _align: 'uint32_t',
  ki: KEYBDINPUT,
  _tail: koffi.array('uint8_t', 8)
})

const INPUT_SIZE = koffi.sizeof(INPUT)
if (INPUT_SIZE !== 40) {
  // A mismatch means the struct layout assumption above is wrong and
  // SendInput would silently reject every event (it returns 0).
  log.error(`unexpected sizeof(INPUT) = ${INPUT_SIZE}, expected 40`)
}

const INPUT_KEYBOARD = 1
const KEYEVENTF_KEYUP = 0x0002

// --- function bindings ----------------------------------------------------
const GetForegroundWindow = user32.func('void *__stdcall GetForegroundWindow()')
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(void *hWnd)')
const GetWindowTextW = user32.func(
  'int __stdcall GetWindowTextW(void *hWnd, _Out_ uint16_t *lpString, int nMaxCount)'
)
const GetWindowThreadProcessId = user32.func(
  'uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *lpdwProcessId)'
)
const SendInput = user32.func(
  'uint32_t __stdcall SendInput(uint32_t cInputs, INPUT *pInputs, int cbSize)'
)

const OpenProcess = kernel32.func(
  'void *__stdcall OpenProcess(uint32_t dwDesiredAccess, bool bInheritHandle, uint32_t dwProcessId)'
)
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *hObject)')
const QueryFullProcessImageNameW = kernel32.func(
  'bool __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, _Out_ uint16_t *lpExeName, _Inout_ uint32_t *lpdwSize)'
)

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

function decodeWide(buffer: Uint16Array, length?: number): string {
  const end = length ?? buffer.indexOf(0)
  const slice = buffer.subarray(0, end < 0 ? buffer.length : end)
  return String.fromCharCode(...slice)
}

export interface ForegroundWindow {
  hwnd: unknown
  hwndText: string
  title: string
  processId: number
  processPath: string
  processName: string
}

/**
 * Reads the window that currently has focus, plus the executable behind it.
 * This is the input to VoiceInk's "Modes" feature (per-app configuration)
 * and it is also captured at record start so the transcript can be
 * attributed to the right app in history.
 */
export function getForegroundWindow(): ForegroundWindow | null {
  try {
    const hwnd = GetForegroundWindow()
    if (!hwnd) return null

    const titleBuffer = new Uint16Array(512)
    const titleLength = GetWindowTextW(hwnd, titleBuffer, titleBuffer.length)
    const title = titleLength > 0 ? decodeWide(titleBuffer, titleLength) : ''

    const pidOut = [0]
    GetWindowThreadProcessId(hwnd, pidOut)
    const processId = pidOut[0] ?? 0

    let processPath = ''
    if (processId > 0) {
      const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId)
      if (handle) {
        try {
          const pathBuffer = new Uint16Array(1024)
          const sizeInOut = [pathBuffer.length]
          if (QueryFullProcessImageNameW(handle, 0, pathBuffer, sizeInOut)) {
            processPath = decodeWide(pathBuffer, sizeInOut[0] ?? 0)
          }
        } finally {
          CloseHandle(handle)
        }
      }
    }

    const processName = processPath.split('\\').pop() ?? ''
    return {
      hwnd,
      hwndText: String(hwnd),
      title,
      processId,
      processPath,
      processName
    }
  } catch (err) {
    log.error('getForegroundWindow failed:', err)
    return null
  }
}

/** Best effort. Windows blocks this from background processes in many cases. */
export function focusWindow(hwnd: unknown): boolean {
  if (!hwnd) return false
  try {
    return SetForegroundWindow(hwnd)
  } catch (err) {
    log.warn('SetForegroundWindow failed:', err)
    return false
  }
}

/** Virtual-key codes for the keys we synthesise. */
export const VK = {
  CONTROL: 0x11,
  SHIFT: 0x10,
  MENU: 0x12,
  V: 0x56
} as const

function keyEvent(vk: number, up: boolean): Record<string, unknown> {
  return {
    type: INPUT_KEYBOARD,
    _align: 0,
    ki: { wVk: vk, wScan: 0, dwFlags: up ? KEYEVENTF_KEYUP : 0, time: 0, dwExtraInfo: 0n },
    _tail: new Uint8Array(8)
  }
}

/**
 * Synthesises a chord such as Ctrl+V: modifiers down, key down, key up,
 * modifiers up -- in one SendInput batch so nothing can interleave.
 * Returns the number of events Windows accepted.
 */
export function sendChord(key: number, modifiers: number[] = []): number {
  const events = [
    ...modifiers.map((m) => keyEvent(m, false)),
    keyEvent(key, false),
    keyEvent(key, true),
    ...[...modifiers].reverse().map((m) => keyEvent(m, true))
  ]
  try {
    const accepted = SendInput(events.length, events, INPUT_SIZE)
    if (accepted !== events.length) {
      log.warn(`SendInput accepted ${accepted}/${events.length} events`)
    }
    return accepted
  } catch (err) {
    log.error('SendInput failed:', err)
    return 0
  }
}
