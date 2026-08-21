import { createRoot } from 'react-dom/client'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import '../src/index.css'
import type { PipelineStatus, RecordingState } from '@shared/types'

const BAR_COUNT = 28
const LEVEL_HISTORY = BAR_COUNT

const STATE_TEXT: Record<RecordingState, string> = {
  idle: 'Ready',
  arming: 'Starting',
  recording: 'Listening',
  transcribing: 'Transcribing',
  delivering: 'Pasting',
  error: 'Error'
}

const STATE_COLOR: Record<RecordingState, string> = {
  idle: 'bg-ink-500',
  arming: 'bg-warn-500',
  recording: 'bg-live-500',
  transcribing: 'bg-accent-400',
  delivering: 'bg-good-500',
  error: 'bg-live-500'
}

function formatElapsed(startedAt: number | null): string {
  if (!startedAt) return '0:00'
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

/**
 * The floating recorder. Deliberately dumb: it renders whatever the main
 * process says and cannot take focus, because stealing focus would send the
 * paste keystroke here instead of into the user's document.
 */
function MiniRecorder(): ReactElement {
  const api = window.winkink
  const [status, setStatus] = useState<PipelineStatus>({
    state: 'idle',
    sessionId: null,
    startedAt: null,
    message: null,
    lastText: null,
    liveText: null
  })
  const [levels, setLevels] = useState<number[]>(() => new Array(LEVEL_HISTORY).fill(0))
  const [elapsed, setElapsed] = useState('0:00')
  const startedAtRef = useRef<number | null>(null)

  useEffect(() => {
    void api.pipeline.status().then(setStatus)
    const offStatus = api.pipeline.onStatus((next) => {
      setStatus(next)
      startedAtRef.current = next.startedAt
      if (next.state !== 'recording') {
        setLevels(new Array(LEVEL_HISTORY).fill(0))
      }
    })
    const offLevel = api.audio.onLevel((rms) => {
      // RMS for speech sits well below 1; scale so normal talking fills the bar.
      const scaled = Math.min(1, rms * 6)
      setLevels((previous) => [...previous.slice(1), scaled])
    })
    return () => {
      offStatus()
      offLevel()
    }
  }, [api])

  useEffect(() => {
    if (status.state !== 'recording') {
      setElapsed('0:00')
      return
    }
    const timer = setInterval(() => setElapsed(formatElapsed(startedAtRef.current)), 200)
    return () => clearInterval(timer)
  }, [status.state])

  const bars = useMemo(
    () =>
      levels.map((level, index) => {
        const height = Math.max(3, Math.round(level * 34))
        return (
          <span
            key={index}
            className="w-[3px] rounded-full bg-live-500/80 transition-[height] duration-75"
            style={{ height: `${height}px` }}
          />
        )
      }),
    [levels]
  )

  const recording = status.state === 'recording'
  const busy = status.state === 'transcribing' || status.state === 'delivering'

  return (
    <div className="drag-region flex h-full items-center gap-3 rounded-2xl border border-ink-700/80 bg-ink-850/95 px-4 py-3 shadow-2xl backdrop-blur">
      <span
        className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATE_COLOR[status.state]} ${
          recording ? 'animate-pulse' : ''
        }`}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-medium tracking-wide text-ink-200">
            {STATE_TEXT[status.state]}
          </span>
          {recording && <span className="font-mono text-xs text-ink-300">{elapsed}</span>}
        </div>

        <div className="mt-2 flex h-[34px] items-center gap-[2px]">
          {recording ? (
            status.liveText ? (
              <span className="truncate text-xs text-ink-100">
                {status.liveText.length > 90 ? `…${status.liveText.slice(-89)}` : status.liveText}
              </span>
            ) : (
              bars
            )
          ) : busy ? (
            <div className="h-[3px] w-full overflow-hidden rounded-full bg-ink-700">
              <div className="h-full w-1/3 animate-[slide_1.1s_ease-in-out_infinite] rounded-full bg-accent-400" />
            </div>
          ) : (
            <span className="truncate text-xs text-ink-300">
              {status.message ?? 'Hold your shortcut to dictate'}
            </span>
          )}
        </div>
      </div>

      {recording && (
        <button
          type="button"
          className="no-drag shrink-0 rounded-lg border border-ink-600 px-2 py-1 text-[11px] text-ink-200 hover:border-live-500 hover:text-live-500"
          onClick={() => void api.pipeline.cancel()}
        >
          Esc
        </button>
      )}

      <style>{`@keyframes slide { 0% { transform: translateX(-100%) } 100% { transform: translateX(300%) } }`}</style>
    </div>
  )
}

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(<MiniRecorder />)
}
