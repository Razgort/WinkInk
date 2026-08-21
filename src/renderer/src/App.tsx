import { useState, type ReactElement } from 'react'
import { api, usePipelineStatus, useToasts } from './lib/hooks'
import { DashboardView } from './views/DashboardView'
import { HistoryView } from './views/HistoryView'
import { ModelsView } from './views/ModelsView'
import { SettingsView } from './views/SettingsView'

type ViewId = 'dashboard' | 'history' | 'models' | 'settings'

const NAV: { id: ViewId; label: string; hint: string }[] = [
  { id: 'dashboard', label: 'Dashboard', hint: 'Status and usage' },
  { id: 'history', label: 'History', hint: 'Past transcriptions' },
  { id: 'models', label: 'Models', hint: 'Engine and models' },
  { id: 'settings', label: 'Settings', hint: 'Shortcuts, audio, output' }
]

function Toasts(): ReactElement {
  const { toasts, dismiss } = useToasts()
  const tones: Record<string, string> = {
    info: 'border-ink-600 bg-ink-800',
    success: 'border-good-500/40 bg-good-500/10 text-good-500',
    error: 'border-live-500/40 bg-live-500/10 text-live-500'
  }
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2">
      {toasts.map((toast) => (
        <button
          key={toast.id}
          type="button"
          onClick={() => dismiss(toast.id)}
          className={`pointer-events-auto rounded-lg border px-3.5 py-2.5 text-left text-xs shadow-xl ${tones[toast.kind]}`}
        >
          {toast.text}
        </button>
      ))}
    </div>
  )
}

export function App(): ReactElement {
  const [view, setView] = useState<ViewId>('dashboard')
  const status = usePipelineStatus()
  const recording = status.state === 'recording'
  const busy = status.state === 'transcribing' || status.state === 'delivering'

  return (
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col border-r border-ink-700 bg-ink-950">
        {/* The title bar is hidden, so this strip has to be draggable. */}
        <div className="drag-region flex h-10 items-center px-4">
          <span className="text-[13px] font-semibold tracking-tight">WinkInk</span>
        </div>

        <nav className="flex-1 space-y-0.5 px-2 py-2">
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                view === item.id
                  ? 'bg-ink-800 text-ink-100'
                  : 'text-ink-300 hover:bg-ink-850 hover:text-ink-200'
              }`}
            >
              <span className="block text-[13px]">{item.label}</span>
              <span className="block text-[11px] text-ink-500">{item.hint}</span>
            </button>
          ))}
        </nav>

        <div className="border-t border-ink-700 p-3">
          <button
            type="button"
            onClick={() => void api.pipeline.toggle()}
            disabled={busy}
            className={`w-full rounded-lg px-3 py-2 text-[13px] font-medium transition-colors disabled:opacity-40 ${
              recording
                ? 'bg-live-500 text-white hover:bg-live-500/90'
                : 'bg-accent-500 text-white hover:bg-accent-400'
            }`}
          >
            {recording ? 'Stop recording' : busy ? 'Working...' : 'Start recording'}
          </button>
          <p className="mt-2 text-center text-[11px] text-ink-500">
            Closing this window keeps WinkInk in the tray.
          </p>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="drag-region h-10 shrink-0 border-b border-ink-700" />
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-3xl">
            {view === 'dashboard' && (
              <DashboardView onNavigate={(next) => setView(next as ViewId)} />
            )}
            {view === 'history' && <HistoryView />}
            {view === 'models' && <ModelsView />}
            {view === 'settings' && <SettingsView />}
          </div>
        </div>
      </main>

      <Toasts />
    </div>
  )
}
