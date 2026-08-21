import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { api } from '../lib/hooks'
import { formatDuration, formatRelative, realtimeFactor } from '../lib/format'
import { Badge, Button, Card, EmptyState, Section, TextField } from '../components/ui'
import type { HistoryPage, TranscriptionRecord } from '@shared/types'

const PAGE_SIZE = 25

function RecordCard({
  record,
  onDelete
}: {
  record: TranscriptionRecord
  onDelete: () => void
}): ReactElement {
  const [copied, setCopied] = useState(false)

  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(record.text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <Card className="px-4 py-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink-100">
            {record.text}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-300">
            <span>{formatRelative(record.createdAt)}</span>
            {record.appName && (
              <>
                <span className="text-ink-600">&middot;</span>
                <span className="font-mono">{record.appName}</span>
              </>
            )}
            <span className="text-ink-600">&middot;</span>
            <span>{record.wordCount} words</span>
            <span className="text-ink-600">&middot;</span>
            <span>{formatDuration(record.durationMs)} of audio</span>
            <span className="text-ink-600">&middot;</span>
            <Badge tone="accent">
              {realtimeFactor(record.durationMs, record.transcribeMs)} realtime
            </Badge>
            <span className="text-ink-600">&middot;</span>
            <span className="font-mono">{record.modelId}</span>
          </div>
        </div>

        <div className="flex shrink-0 flex-col gap-1.5">
          <Button size="sm" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
          {record.audioPath && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void api.system.revealPath(record.audioPath!)}
            >
              Audio
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onDelete}>
            Delete
          </Button>
        </div>
      </div>
    </Card>
  )
}

export function HistoryView(): ReactElement {
  const [page, setPage] = useState<HistoryPage>({ rows: [], total: 0 })
  const [offset, setOffset] = useState(0)
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    setPage(await api.history.list({ limit: PAGE_SIZE, offset, search: search || null }))
  }, [offset, search])

  useEffect(() => {
    void load()
    return api.history.onChanged(() => void load())
  }, [load])

  // A new search has to go back to the first page or the offset can exceed the
  // result count and show an empty list over a non-empty query.
  useEffect(() => {
    setOffset(0)
  }, [search])

  const remove = async (id: number): Promise<void> => {
    await api.history.remove(id)
    await load()
  }

  const clearAll = async (): Promise<void> => {
    await api.history.clear()
    setOffset(0)
    await load()
  }

  const hasPrevious = offset > 0
  const hasNext = offset + PAGE_SIZE < page.total

  return (
    <div className="space-y-5">
      <Section
        title="History"
        description={`${page.total} transcription${page.total === 1 ? '' : 's'} stored locally in SQLite.`}
        action={
          page.total > 0 ? (
            <Button variant="danger" size="sm" onClick={() => void clearAll()}>
              Clear all
            </Button>
          ) : undefined
        }
      >
        <div className="px-5 py-4">
          <TextField
            value={search}
            onChange={setSearch}
            placeholder="Search transcripts, app names, window titles..."
          />
        </div>
      </Section>

      {page.rows.length === 0 ? (
        <EmptyState
          title={search ? 'Nothing matches that search' : 'No transcriptions yet'}
          hint={
            search
              ? undefined
              : 'Hold your push-to-talk key anywhere in Windows and start speaking. The transcript is pasted where your cursor is and recorded here.'
          }
        />
      ) : (
        <div className="space-y-2.5">
          {page.rows.map((record) => (
            <RecordCard key={record.id} record={record} onDelete={() => void remove(record.id)} />
          ))}
        </div>
      )}

      {(hasPrevious || hasNext) && (
        <div className="flex items-center justify-between">
          <Button
            size="sm"
            disabled={!hasPrevious}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            Previous
          </Button>
          <span className="text-xs text-ink-300">
            {offset + 1}&ndash;{Math.min(offset + PAGE_SIZE, page.total)} of {page.total}
          </span>
          <Button size="sm" disabled={!hasNext} onClick={() => setOffset(offset + PAGE_SIZE)}>
            Next
          </Button>
        </div>
      )}
    </div>
  )
}
