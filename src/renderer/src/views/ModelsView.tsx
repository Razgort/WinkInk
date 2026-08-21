import { type ReactElement } from 'react'
import { api, useDownloadProgress, useModels, useRuntime } from '../lib/hooks'
import { formatBytes } from '../lib/format'
import { Badge, Button, Card, EmptyState, ProgressBar, Section } from '../components/ui'
import type { DownloadProgress, ModelState, RuntimeVariant } from '@shared/types'

const RUNTIME_PHASE_LABEL: Record<string, string> = {
  download: 'Downloading the engine',
  extract: 'Extracting',
  vad: 'Downloading the voice-activity model',
  done: 'Installed',
  error: 'Failed'
}

function RuntimePanel({ progress }: { progress: Record<string, DownloadProgress> }): ReactElement {
  const { runtime, refresh } = useRuntime()

  const runtimeProgress = progress['runtime']
  const active = runtimeProgress && !runtimeProgress.done ? runtimeProgress : undefined
  const failure = runtimeProgress?.error ? runtimeProgress : undefined

  const install = async (variant: RuntimeVariant): Promise<void> => {
    await api.runtime.install(variant)
    await refresh()
  }

  return (
    <Section
      title="Speech engine"
      description="WinkInk runs the official whisper.cpp build for Windows as a local sidecar. The model is loaded once and stays in memory, so dictation does not pay a startup cost on every phrase."
      action={
        runtime?.installed ? (
          <Badge tone="good">Installed</Badge>
        ) : (
          <Badge tone="warn">Not installed</Badge>
        )
      }
    >
      <div className="space-y-4 px-5 py-4">
        {runtime?.installed && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-ink-300">Release</dt>
              <dd className="mt-0.5 font-mono text-ink-100">{runtime.version}</dd>
            </div>
            <div>
              <dt className="text-ink-300">Build</dt>
              <dd className="mt-0.5 font-mono text-ink-100">
                {runtime.variant === 'cublas'
                  ? 'NVIDIA CUDA'
                  : runtime.variant === 'cpu'
                    ? 'CPU'
                    : (runtime.variant ?? 'unknown')}
              </dd>
            </div>
            <div>
              <dt className="text-ink-300">Server</dt>
              <dd className="mt-0.5 font-mono text-ink-100">
                {runtime.serverRunning ? `127.0.0.1:${runtime.serverPort}` : 'stopped'}
              </dd>
            </div>
            <div>
              <dt className="text-ink-300">Model in memory</dt>
              <dd className="mt-0.5 font-mono text-ink-100">{runtime.loadedModelId ?? 'none'}</dd>
            </div>
          </dl>
        )}

        {active && (
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-ink-200">{RUNTIME_PHASE_LABEL[active.id] ?? active.id}</span>
              <span className="font-mono text-ink-300">
                {active.total > 0
                  ? `${formatBytes(active.received)} / ${formatBytes(active.total)}`
                  : formatBytes(active.received)}
              </span>
            </div>
            <ProgressBar value={active.total > 0 ? active.received / active.total : 0} />
          </div>
        )}

        {failure?.error && (
          <p className="rounded-lg border border-live-500/40 bg-live-500/10 px-3 py-2 text-xs text-live-500">
            {failure.error}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            variant={!runtime?.installed ? 'primary' : 'default'}
            disabled={Boolean(active)}
            onClick={() => void install('cpu')}
          >
            {runtime?.variant === 'cpu' ? 'Reinstall CPU build' : 'Install CPU build (8 MB)'}
          </Button>
          <Button
            variant={runtime?.installed && runtime.variant !== 'cublas' ? 'primary' : 'default'}
            disabled={Boolean(active)}
            onClick={() => void install('cublas')}
          >
            {runtime?.variant === 'cublas'
              ? 'Reinstall NVIDIA CUDA build'
              : 'Install NVIDIA CUDA build (640 MB)'}
          </Button>
        </div>
        <p className="text-xs text-ink-300">
          The CPU build works everywhere and picks the right AVX2 or AVX-512 kernel at load time.
          Choose the CUDA build only if you have an NVIDIA GPU; it is much faster on the larger
          models.
        </p>
      </div>
    </Section>
  )
}

function ModelRow({
  model,
  progress,
  clear
}: {
  model: ModelState
  progress: Record<string, DownloadProgress>
  clear: (id: string) => void
}): ReactElement {
  const download = progress[model.id]
  const downloading = download && !download.done

  return (
    <div className="px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-medium text-ink-100">{model.label}</span>
            {model.recommended && <Badge tone="accent">Recommended</Badge>}
            {model.active && <Badge tone="good">Active</Badge>}
            {!model.multilingual && <Badge>English only</Badge>}
          </div>
          <p className="mt-1 max-w-prose text-xs text-ink-300">{model.notes}</p>
          <p className="mt-1 font-mono text-[11px] text-ink-500">
            {model.id} &middot; {formatBytes(model.sizeBytes)}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {model.installed ? (
            <>
              {!model.active && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void api.models.activate(model.id)}
                >
                  Use
                </Button>
              )}
              <Button size="sm" variant="danger" onClick={() => void api.models.remove(model.id)}>
                Delete
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              disabled={Boolean(downloading)}
              onClick={() => void api.models.download(model.id)}
            >
              {downloading ? 'Downloading' : 'Download'}
            </Button>
          )}
        </div>
      </div>

      {downloading && (
        <div className="mt-3 space-y-1.5">
          <div className="flex justify-between text-[11px] font-mono text-ink-300">
            <span>{formatBytes(download.received)}</span>
            <span>{formatBytes(download.total || model.sizeBytes)}</span>
          </div>
          <ProgressBar value={download.received / (download.total || model.sizeBytes)} />
        </div>
      )}

      {download?.error && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-live-500/40 bg-live-500/10 px-3 py-2">
          <span className="text-xs text-live-500">{download.error}</span>
          <Button size="sm" variant="ghost" onClick={() => clear(model.id)}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  )
}

export function ModelsView(): ReactElement {
  const { models } = useModels()
  const { progress, clear } = useDownloadProgress()

  return (
    <div className="space-y-5">
      <RuntimePanel progress={progress} />

      <Section
        title="Transcription models"
        description="Models are downloaded from the official whisper.cpp repository on Hugging Face and stored locally. Nothing is uploaded anywhere."
      >
        {models.length === 0 ? (
          <EmptyState title="No models in the catalog" />
        ) : (
          models.map((model) => (
            <ModelRow key={model.id} model={model} progress={progress} clear={clear} />
          ))
        )}
      </Section>

      <Card className="px-5 py-4">
        <p className="text-xs text-ink-300">
          Larger models are slower but handle accents, proper nouns and punctuation far better.
          Large v3 Turbo (quantized) is the best balance for dictation on a modern CPU; drop to Base
          if you need every phrase back in under a second on older hardware.
        </p>
      </Card>
    </div>
  )
}
