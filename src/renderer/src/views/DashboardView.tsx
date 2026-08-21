import { useEffect, useState, type ReactElement } from 'react'
import { api, usePipelineStatus, useRuntime, useSettings } from '../lib/hooks'
import { formatDuration } from '../lib/format'
import { Badge, Button, Card, Section } from '../components/ui'
import type { AppInfo, HistoryStats, RecordingState } from '@shared/types'

const STATE_TONE: Record<RecordingState, 'neutral' | 'good' | 'warn' | 'bad' | 'accent'> = {
  idle: 'good',
  arming: 'warn',
  recording: 'bad',
  transcribing: 'accent',
  delivering: 'accent',
  error: 'bad'
}

const STATE_LABEL: Record<RecordingState, string> = {
  idle: 'Ready',
  arming: 'Starting',
  recording: 'Recording',
  transcribing: 'Transcribing',
  delivering: 'Pasting',
  error: 'Error'
}

function Stat({
  label,
  value,
  hint
}: {
  label: string
  value: string
  hint?: string
}): ReactElement {
  return (
    <Card className="px-4 py-3.5">
      <div className="text-[11px] uppercase tracking-wider text-ink-300">{label}</div>
      <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-100">{value}</div>
      {hint && <div className="mt-1 text-[11px] text-ink-300">{hint}</div>}
    </Card>
  )
}

function ActivityChart({ stats }: { stats: HistoryStats }): ReactElement {
  const days: { day: string; words: number }[] = []
  for (let i = 6; i >= 0; i -= 1) {
    const date = new Date(Date.now() - i * 86_400_000)
    // Match the SQL side, which groups by localtime date.
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate()
    ).padStart(2, '0')}`
    const found = stats.last7Days.find((d) => d.day === key)
    days.push({ day: key, words: found?.words ?? 0 })
  }
  const peak = Math.max(1, ...days.map((d) => d.words))

  return (
    <div className="flex h-28 items-end gap-2 px-5 py-4">
      {days.map((entry) => (
        <div key={entry.day} className="flex flex-1 flex-col items-center gap-1.5">
          <div className="flex w-full flex-1 items-end">
            <div
              className="w-full rounded-t bg-accent-500/70"
              style={{ height: `${Math.max(2, (entry.words / peak) * 100)}%` }}
              title={`${entry.words} words`}
            />
          </div>
          <span className="text-[10px] text-ink-300">
            {new Date(`${entry.day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}
          </span>
        </div>
      ))}
    </div>
  )
}

export function DashboardView({
  onNavigate
}: {
  onNavigate: (view: string) => void
}): ReactElement {
  const status = usePipelineStatus()
  const { runtime } = useRuntime()
  const { settings } = useSettings()
  const [stats, setStats] = useState<HistoryStats | null>(null)
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    const load = (): void => {
      void api.history.stats().then(setStats)
    }
    load()
    void api.system.appInfo().then(setInfo)
    return api.history.onChanged(load)
  }, [])

  const notReady = !runtime?.installed || !settings?.activeModelId

  return (
    <div className="space-y-5">
      {notReady && (
        <Card className="flex items-center justify-between gap-4 border-warn-500/40 bg-warn-500/10 px-5 py-4">
          <div>
            <p className="text-[13px] font-medium text-warn-500">Setup is not finished</p>
            <p className="mt-1 text-xs text-ink-200">
              {!runtime?.installed
                ? 'The speech engine has not been installed yet.'
                : 'No transcription model is selected.'}
            </p>
          </div>
          <Button variant="primary" onClick={() => onNavigate('models')}>
            Open Models
          </Button>
        </Card>
      )}

      <Section
        title="Status"
        action={<Badge tone={STATE_TONE[status.state]}>{STATE_LABEL[status.state]}</Badge>}
      >
        <div className="grid gap-3 px-5 py-4 sm:grid-cols-2">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-ink-300">Push to talk</div>
            <code className="mt-1 block text-[13px] text-ink-100">
              {settings?.hotkeys.pushToTalk?.label ?? 'Not set'}
            </code>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-ink-300">Toggle</div>
            <code className="mt-1 block text-[13px] text-ink-100">
              {settings?.hotkeys.toggle?.label ?? 'Not set'}
            </code>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-ink-300">Model</div>
            <code className="mt-1 block text-[13px] text-ink-100">
              {settings?.activeModelId ?? 'none'}
              {runtime?.loadedModelId === settings?.activeModelId && runtime?.serverRunning && (
                <span className="ml-2 text-good-500">loaded</span>
              )}
            </code>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-ink-300">Language</div>
            <code className="mt-1 block text-[13px] text-ink-100">
              {settings?.language === 'auto' ? 'auto-detect' : settings?.language}
            </code>
          </div>
        </div>

        {status.message && <p className="px-5 py-3 text-xs text-live-500">{status.message}</p>}
      </Section>

      {stats && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Sessions" value={String(stats.totalSessions)} />
            <Stat label="Words dictated" value={stats.totalWords.toLocaleString()} />
            <Stat
              label="Speaking time"
              value={formatDuration(stats.totalAudioMs)}
              hint="Total audio captured"
            />
            <Stat
              label="Speaking rate"
              value={`${stats.averageWpm} wpm`}
              hint="Words per minute of speech"
            />
          </div>

          <Section title="Last 7 days" description="Words dictated per day.">
            <ActivityChart stats={stats} />
          </Section>
        </>
      )}

      {status.lastText && (
        <Section title="Last transcript">
          <p className="whitespace-pre-wrap px-5 py-4 text-[13px] leading-relaxed text-ink-100">
            {status.lastText}
          </p>
        </Section>
      )}

      {info && (
        <Card className="px-5 py-3">
          <p className="font-mono text-[11px] text-ink-500">
            {info.name} {info.version} &middot; Electron {info.electron} &middot; Chromium{' '}
            {info.chrome} &middot; Node {info.node} &middot; {info.platform}
          </p>
        </Card>
      )}
    </div>
  )
}
