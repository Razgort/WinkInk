import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  DeepPartial,
  DownloadProgress,
  ModelState,
  PipelineStatus,
  RuntimeStatus,
  Settings
} from '@shared/types'
import type { ToastMessage } from '@shared/ipc'

export const api = window.winkink

/** Settings, kept in sync with the main process in both directions. */
export function useSettings(): {
  settings: Settings | null
  patch: (patch: DeepPartial<Settings>) => Promise<void>
  reset: () => Promise<void>
} {
  const [settings, setSettings] = useState<Settings | null>(null)

  useEffect(() => {
    void api.settings.get().then(setSettings)
    return api.settings.onChanged(setSettings)
  }, [])

  const patch = useCallback(async (value: DeepPartial<Settings>) => {
    setSettings(await api.settings.patch(value))
  }, [])

  const reset = useCallback(async () => {
    setSettings(await api.settings.reset())
  }, [])

  return { settings, patch, reset }
}

export function usePipelineStatus(): PipelineStatus {
  const [status, setStatus] = useState<PipelineStatus>({
    state: 'idle',
    sessionId: null,
    startedAt: null,
    message: null,
    lastText: null,
    liveText: null
  })

  useEffect(() => {
    void api.pipeline.status().then(setStatus)
    return api.pipeline.onStatus(setStatus)
  }, [])

  return status
}

export function useRuntime(): { runtime: RuntimeStatus | null; refresh: () => Promise<void> } {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null)

  const refresh = useCallback(async () => {
    setRuntime(await api.runtime.status())
  }, [])

  useEffect(() => {
    void refresh()
    // The engine warms up asynchronously after startup, so poll gently while
    // this view is mounted rather than inventing another event channel.
    const timer = setInterval(() => void refresh(), 2_000)
    return () => clearInterval(timer)
  }, [refresh])

  return { runtime, refresh }
}

export function useModels(): { models: ModelState[]; refresh: () => Promise<void> } {
  const [models, setModels] = useState<ModelState[]>([])

  const refresh = useCallback(async () => {
    setModels(await api.models.list())
  }, [])

  useEffect(() => {
    void refresh()
    return api.settings.onChanged(() => void refresh())
  }, [refresh])

  return { models, refresh }
}

/** Live download progress, keyed by model id or runtime phase. */
export function useDownloadProgress(): {
  progress: Record<string, DownloadProgress>
  clear: (id: string) => void
} {
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({})

  useEffect(() => {
    return api.runtime.onProgress((event) => {
      setProgress((previous) => {
        // Runtime phases share one slot so "download" does not stay visible
        // after extract/done. Model downloads stay keyed by catalog id.
        if (event.kind === 'runtime') {
          const next: Record<string, DownloadProgress> = {}
          for (const [key, value] of Object.entries(previous)) {
            if (value.kind !== 'runtime') next[key] = value
          }
          next['runtime'] = event
          return next
        }
        return { ...previous, [event.id]: event }
      })
    })
  }, [])

  const clear = useCallback((id: string) => {
    setProgress((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
  }, [])

  return { progress, clear }
}

export interface Toast extends ToastMessage {
  id: number
}

export function useToasts(): { toasts: Toast[]; dismiss: (id: number) => void } {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)

  useEffect(() => {
    return api.pipeline.onToast((message) => {
      const id = nextId.current
      nextId.current += 1
      setToasts((previous) => [...previous, { ...message, id }])
      setTimeout(() => {
        setToasts((previous) => previous.filter((t) => t.id !== id))
      }, 6_000)
    })
  }, [])

  const dismiss = useCallback((id: number) => {
    setToasts((previous) => previous.filter((t) => t.id !== id))
  }, [])

  return { toasts, dismiss }
}

/** Enumerates input devices, asking for permission once if needed. */
export function useAudioDevices(): MediaDeviceInfo[] {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])

  useEffect(() => {
    let cancelled = false

    const load = async (): Promise<void> => {
      try {
        // Labels stay empty until the page has been granted microphone access.
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        for (const track of stream.getTracks()) track.stop()
      } catch {
        // Fall through: we can still list devices, just without labels.
      }
      const all = await navigator.mediaDevices.enumerateDevices()
      if (!cancelled) setDevices(all.filter((d) => d.kind === 'audioinput'))
    }

    void load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => {
      cancelled = true
      navigator.mediaDevices.removeEventListener('devicechange', load)
    }
  }, [])

  return devices
}
