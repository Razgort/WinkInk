import { unlink } from 'node:fs/promises'
import { db } from './index'
import { scoped } from '../logger'
import type { HistoryPage, HistoryQuery, HistoryStats, TranscriptionRecord } from '@shared/types'

const log = scoped('history')

interface Row {
  id: number
  created_at: number
  duration_ms: number
  transcribe_ms: number
  text: string
  raw_text: string
  model_id: string
  language: string
  word_count: number
  app_name: string | null
  app_path: string | null
  window_title: string | null
  audio_path: string | null
}

function toRecord(row: Row): TranscriptionRecord {
  return {
    id: row.id,
    createdAt: row.created_at,
    durationMs: row.duration_ms,
    transcribeMs: row.transcribe_ms,
    text: row.text,
    rawText: row.raw_text,
    modelId: row.model_id,
    language: row.language,
    wordCount: row.word_count,
    appName: row.app_name,
    appPath: row.app_path,
    windowTitle: row.window_title,
    audioPath: row.audio_path
  }
}

export type NewTranscription = Omit<TranscriptionRecord, 'id'>

export function insertTranscription(record: NewTranscription): number {
  const info = db()
    .prepare(
      `INSERT INTO transcriptions
         (created_at, duration_ms, transcribe_ms, text, raw_text, model_id, language,
          word_count, app_name, app_path, window_title, audio_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      record.createdAt,
      record.durationMs,
      record.transcribeMs,
      record.text,
      record.rawText,
      record.modelId,
      record.language,
      record.wordCount,
      record.appName,
      record.appPath,
      record.windowTitle,
      record.audioPath
    )
  return Number(info.lastInsertRowid)
}

export function listTranscriptions(query: HistoryQuery): HistoryPage {
  const limit = Math.min(Math.max(query.limit, 1), 200)
  const offset = Math.max(query.offset, 0)
  const search = query.search?.trim()

  if (search) {
    const like = `%${search}%`
    const rows = db()
      .prepare(
        `SELECT * FROM transcriptions
         WHERE text LIKE ? OR app_name LIKE ? OR window_title LIKE ?
         ORDER BY created_at DESC LIMIT ? OFFSET ?`
      )
      .all(like, like, like, limit, offset) as Row[]
    const total = db()
      .prepare(
        `SELECT COUNT(*) AS n FROM transcriptions
         WHERE text LIKE ? OR app_name LIKE ? OR window_title LIKE ?`
      )
      .get(like, like, like) as { n: number }
    return { rows: rows.map(toRecord), total: total.n }
  }

  const rows = db()
    .prepare(`SELECT * FROM transcriptions ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(limit, offset) as Row[]
  const total = db().prepare(`SELECT COUNT(*) AS n FROM transcriptions`).get() as { n: number }
  return { rows: rows.map(toRecord), total: total.n }
}

export function stats(): HistoryStats {
  const totals = db()
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(word_count), 0) AS words,
              COALESCE(SUM(duration_ms), 0) AS audio_ms
       FROM transcriptions`
    )
    .get() as { sessions: number; words: number; audio_ms: number }

  const daily = db()
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS day,
              COUNT(*) AS sessions,
              COALESCE(SUM(word_count), 0) AS words
       FROM transcriptions
       WHERE created_at >= ?
       GROUP BY day
       ORDER BY day ASC`
    )
    .all(Date.now() - 7 * 86_400_000) as { day: string; sessions: number; words: number }[]

  const minutes = totals.audio_ms / 60_000
  return {
    totalSessions: totals.sessions,
    totalWords: totals.words,
    totalAudioMs: totals.audio_ms,
    averageWpm: minutes > 0 ? Math.round(totals.words / minutes) : 0,
    last7Days: daily
  }
}

export async function deleteTranscription(id: number): Promise<void> {
  const row = db().prepare(`SELECT audio_path FROM transcriptions WHERE id = ?`).get(id) as
    { audio_path: string | null } | undefined
  db().prepare(`DELETE FROM transcriptions WHERE id = ?`).run(id)
  if (row?.audio_path) await unlink(row.audio_path).catch(() => undefined)
}

export async function clearTranscriptions(): Promise<void> {
  const rows = db()
    .prepare(`SELECT audio_path FROM transcriptions WHERE audio_path IS NOT NULL`)
    .all() as { audio_path: string }[]
  db().prepare(`DELETE FROM transcriptions`).run()
  await Promise.all(rows.map((r) => unlink(r.audio_path).catch(() => undefined)))
}

/** Applies the retention window from settings. 0 means keep everything. */
export async function pruneOlderThan(days: number): Promise<number> {
  if (days <= 0) return 0
  const cutoff = Date.now() - days * 86_400_000
  const rows = db()
    .prepare(`SELECT id, audio_path FROM transcriptions WHERE created_at < ?`)
    .all(cutoff) as { id: number; audio_path: string | null }[]
  if (rows.length === 0) return 0
  db().prepare(`DELETE FROM transcriptions WHERE created_at < ?`).run(cutoff)
  await Promise.all(
    rows.filter((r) => r.audio_path).map((r) => unlink(r.audio_path!).catch(() => undefined))
  )
  log.info(`pruned ${rows.length} records older than ${days} days`)
  return rows.length
}
