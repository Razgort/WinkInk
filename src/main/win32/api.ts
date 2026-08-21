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
const advapi32 = koffi.load('advapi32.dll')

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

// --- physical modifier state ----------------------------------------------

const GetAsyncKeyState = user32.func('int16_t __stdcall GetAsyncKeyState(int vKey)')

/** Every modifier that could combine with a synthesised paste chord. */
const CHORD_MODIFIERS = [0x10 /* SHIFT */, 0x11 /* CTRL */, 0x12 /* ALT */, 0x5b, 0x5c /* WIN */]

export function modifiersPhysicallyDown(): boolean {
  try {
    return CHORD_MODIFIERS.some((vk) => (GetAsyncKeyState(vk) & 0x8000) !== 0)
  } catch {
    return false
  }
}

/**
 * Waits until the user has physically released every modifier key.
 *
 * A toggle-stop arrives on the Ctrl+Shift+Space key-DOWN, so with a fast
 * model the transcript can be ready while Ctrl+Shift are still held -- and a
 * synthesised Ctrl+V would combine into Ctrl+Shift+V in the target app.
 * Returns false on timeout (a stuck or remapped key).
 */
export async function waitForModifiersRelease(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (modifiersPhysicallyDown()) {
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  return true
}

// --- integrity level (UIPI) -------------------------------------------------

const OpenProcessToken = advapi32.func(
  'bool __stdcall OpenProcessToken(void *hProcess, uint32_t desiredAccess, _Out_ void **tokenHandle)'
)
const GetTokenInformation = advapi32.func(
  'bool __stdcall GetTokenInformation(void *token, int infoClass, void *info, uint32_t infoLength, _Out_ uint32_t *returnLength)'
)
const GetSidSubAuthorityCount = advapi32.func(
  'uint8_t *__stdcall GetSidSubAuthorityCount(void *sid)'
)
const GetSidSubAuthority = advapi32.func(
  'uint32_t *__stdcall GetSidSubAuthority(void *sid, uint32_t index)'
)
const GetCurrentProcess = kernel32.func('void *__stdcall GetCurrentProcess()')

const TOKEN_QUERY = 0x0008
const TOKEN_INTEGRITY_LEVEL = 25

/** Reads the last sub-authority (the RID) of the process token's IL SID. */
function processIntegrityLevel(processHandle: unknown): number | null {
  const tokenOut = [null] as unknown[]
  if (!OpenProcessToken(processHandle, TOKEN_QUERY, tokenOut) || !tokenOut[0]) return null
  const token = tokenOut[0]
  try {
    // TOKEN_MANDATORY_LABEL: { void* Sid; uint32 Attributes } + inline SID.
    // The Sid pointer targets our own buffer, which koffi passes by reference.
    const info = Buffer.alloc(256)
    const returnLength = [0]
    if (!GetTokenInformation(token, TOKEN_INTEGRITY_LEVEL, info, info.length, returnLength)) {
      return null
    }
    const sid = koffi.decode(info, 'void *') as unknown
    if (!sid) return null
    const count = koffi.decode(GetSidSubAuthorityCount(sid), 'uint8_t') as number
    if (!count) return null
    return koffi.decode(GetSidSubAuthority(sid, count - 1), 'uint32_t') as number
  } finally {
    CloseHandle(token)
  }
}

let ownIntegrityCache: number | null | undefined

/**
 * True when the window's process runs at a higher integrity level than ours.
 * UIPI makes SendInput to such a window report success while delivering
 * nothing, so the caller must fall back to the clipboard instead of pasting
 * into the void. Returns null when the level could not be determined.
 */
export function isWindowElevated(hwnd: unknown): boolean | null {
  try {
    const pidOut = [0]
    GetWindowThreadProcessId(hwnd, pidOut)
    const pid = pidOut[0] ?? 0
    if (!pid) return null
    const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
    // Not even queryable: another user's process or a protected one. Injection
    // would fail anyway, so report it as elevated.
    if (!handle) return true
    try {
      if (ownIntegrityCache === undefined) {
        ownIntegrityCache = processIntegrityLevel(GetCurrentProcess())
      }
      const target = processIntegrityLevel(handle)
      if (target === null || ownIntegrityCache === null) return null
      return target > ownIntegrityCache
    } finally {
      CloseHandle(handle)
    }
  } catch (err) {
    log.warn('isWindowElevated failed:', err)
    return null
  }
}

// --- clipboard --------------------------------------------------------------

const OpenClipboard = user32.func('bool __stdcall OpenClipboard(void *hWndNewOwner)')
const CloseClipboard = user32.func('bool __stdcall CloseClipboard()')
const EmptyClipboard = user32.func('bool __stdcall EmptyClipboard()')
const SetClipboardData = user32.func(
  'void *__stdcall SetClipboardData(uint32_t uFormat, void *hMem)'
)
const RegisterClipboardFormatW = user32.func(
  'uint32_t __stdcall RegisterClipboardFormatW(str16 lpszFormat)'
)
const GetClipboardSequenceNumberFn = user32.func(
  'uint32_t __stdcall GetClipboardSequenceNumber()'
)

const GlobalAlloc = kernel32.func('void *__stdcall GlobalAlloc(uint32_t uFlags, size_t dwBytes)')
const GlobalLock = kernel32.func('void *__stdcall GlobalLock(void *hMem)')
const GlobalUnlock = kernel32.func('bool __stdcall GlobalUnlock(void *hMem)')
const GlobalFree = kernel32.func('void *__stdcall GlobalFree(void *hMem)')
const RtlMoveMemory = kernel32.func('void __stdcall RtlMoveMemory(void *dst, void *src, size_t n)')

const CF_UNICODETEXT = 13
const GMEM_MOVEABLE = 0x0002

/**
 * Formats that tell Win+V history, the cloud clipboard and well-behaved
 * clipboard managers to skip this clipboard entry (payload DWORD 0 = "no").
 */
const EXCLUSION_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard'
]

function globalHandleFrom(bytes: Buffer): unknown {
  const handle = GlobalAlloc(GMEM_MOVEABLE, bytes.length)
  if (!handle) return null
  const pointer = GlobalLock(handle)
  if (!pointer) {
    GlobalFree(handle)
    return null
  }
  RtlMoveMemory(pointer, bytes, bytes.length)
  GlobalUnlock(handle)
  return handle
}

/** Monotonic counter bumped by every clipboard write on the system. */
export function getClipboardSequenceNumber(): number {
  try {
    return GetClipboardSequenceNumberFn()
  } catch {
    return -1
  }
}

/**
 * Writes text to the clipboard through raw Win32 so the exclusion formats can
 * ride along in the same transaction -- Electron's clipboard API cannot set
 * custom formats. Returns false when the clipboard could not be taken (the
 * caller should fall back to Electron's writeText, without exclusion).
 */
export async function writeClipboardTextExcluded(text: string): Promise<boolean> {
  // Another app may hold the clipboard open; retry briefly instead of failing.
  let opened = false
  for (let attempt = 0; attempt < 10 && !opened; attempt++) {
    opened = OpenClipboard(null)
    if (!opened) await new Promise((resolve) => setTimeout(resolve, 15))
  }
  if (!opened) return false

  try {
    if (!EmptyClipboard()) return false
    const textHandle = globalHandleFrom(Buffer.from(`${text}\0`, 'utf16le'))
    if (!textHandle) return false
    if (!SetClipboardData(CF_UNICODETEXT, textHandle)) {
      GlobalFree(textHandle)
      return false
    }
    // From here the system owns textHandle. The exclusion formats are best
    // effort: a failure leaves the text usable, just visible to Win+V.
    for (const name of EXCLUSION_FORMATS) {
      const format = RegisterClipboardFormatW(name)
      if (!format) continue
      const flagHandle = globalHandleFrom(Buffer.alloc(4))
      if (!flagHandle) continue
      if (!SetClipboardData(format, flagHandle)) GlobalFree(flagHandle)
    }
    return true
  } catch (err) {
    log.error('raw clipboard write failed:', err)
    return false
  } finally {
    CloseClipboard()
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
