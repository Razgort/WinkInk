import Database from 'better-sqlite3'
import type { Database as Db } from 'better-sqlite3'
import { paths } from '../paths'
import { scoped } from '../logger'

const log = scoped('db')

/** Ordered, append-only. Each entry runs once and bumps user_version. */
const MIGRATIONS: string[] = [
  `CREATE TABLE transcriptions (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     created_at    INTEGER NOT NULL,
     duration_ms   INTEGER NOT NULL,
     transcribe_ms INTEGER NOT NULL,
     text          TEXT    NOT NULL,
     raw_text      TEXT    NOT NULL,
     model_id      TEXT    NOT NULL,
     language      TEXT    NOT NULL,
     word_count    INTEGER NOT NULL,
     app_name      TEXT,
     app_path      TEXT,
     window_title  TEXT,
     audio_path    TEXT
   );
   CREATE INDEX idx_transcriptions_created_at ON transcriptions (created_at DESC);`
]

let handle: Db | null = null

export function db(): Db {
  if (handle) return handle
  const instance = new Database(paths.databaseFile)
  instance.pragma('journal_mode = WAL')
  instance.pragma('foreign_keys = ON')
  migrate(instance)
  handle = instance
  return instance
}

function migrate(instance: Db): void {
  const row = instance.pragma('user_version', { simple: true }) as number
  let version = typeof row === 'number' ? row : 0
  if (version >= MIGRATIONS.length) return
  log.info(`migrating schema ${version} -> ${MIGRATIONS.length}`)
  const run = instance.transaction(() => {
    while (version < MIGRATIONS.length) {
      const sql = MIGRATIONS[version]
      if (sql) instance.exec(sql)
      version += 1
    }
    instance.pragma(`user_version = ${version}`)
  })
  run()
}

export function closeDb(): void {
  handle?.close()
  handle = null
}
