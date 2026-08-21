import { useEffect, useState, type ReactElement } from 'react'
import { api } from '../lib/hooks'
import { Button } from './ui'
import type { HotkeyBinding } from '@shared/types'

/**
 * Rebinds a global shortcut. Capture happens in the main process via the
 * low-level keyboard hook -- reading it from a DOM keydown here would miss
 * keys Windows swallows and could not distinguish left from right modifiers.
 */
export function HotkeyField({
  binding,
  onChange,
  allowClear = true
}: {
  binding: HotkeyBinding | null
  onChange: (binding: HotkeyBinding | null) => void
  allowClear?: boolean
}): ReactElement {
  const [capturing, setCapturing] = useState(false)

  useEffect(() => {
    if (!capturing) return
    const off = api.hotkeys.onCaptured((captured) => {
      setCapturing(false)
      onChange(captured)
    })
    return off
  }, [capturing, onChange])

  // Leaving the view mid-capture must not leave the hook in capture mode.
  useEffect(() => {
    return () => {
      void api.hotkeys.cancelCapture()
    }
  }, [])

  const start = async (): Promise<void> => {
    setCapturing(true)
    await api.hotkeys.beginCapture()
  }

  const cancel = async (): Promise<void> => {
    setCapturing(false)
    await api.hotkeys.cancelCapture()
  }

  return (
    <div className="flex items-center gap-2">
      <code
        className={`min-w-[190px] rounded-lg border px-3 py-1.5 text-center text-[13px] ${
          capturing
            ? 'animate-pulse border-accent-400 bg-accent-500/10 text-accent-300'
            : 'border-ink-600 bg-ink-800 text-ink-100'
        }`}
      >
        {capturing ? 'Press any key...' : (binding?.label ?? 'Not set')}
      </code>
      {capturing ? (
        <Button size="sm" variant="ghost" onClick={() => void cancel()}>
          Cancel
        </Button>
      ) : (
        <Button size="sm" onClick={() => void start()}>
          Change
        </Button>
      )}
      {allowClear && binding && !capturing && (
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
          Clear
        </Button>
      )}
    </div>
  )
}
