import { EventEmitter } from 'node:events'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { paths } from '../paths'
import { scoped } from '../logger'
import { defaultSettings, SETTINGS_VERSION } from '@shared/settings-defaults'
import type { DeepPartial, Settings } from '@shared/types'

const log = scoped('settings')

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Merges a patch into a base object. Arrays are replaced wholesale rather
 * than merged element-wise, which is what settings like `fillerWords` and
 * `wordReplacements` need.
 */
function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(patch)) return base
  if (!isPlainObject(base)) return patch as T
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const current = out[key]
    out[key] = isPlainObject(value) && isPlainObject(current) ? deepMerge(current, value) : value
  }
  return out as T
}

type Migration = (raw: Record<string, unknown>) => Record<string, unknown>

/** Indexed by the version being migrated *from*. */
const migrations: Record<number, Migration> = {
  // v1 -> v2: streaming moved from pause-cut segments (minSegmentMs,
  // maxSegmentMs, segmentPadMs) to a sliding window. Keep the user's on/off
  // choice, drop the old tuning so the new defaults apply.
  1: (raw) => {
    const { streaming, ...rest } = raw
    const enabled = isPlainObject(streaming) ? streaming.enabled : undefined
    return typeof enabled === 'boolean' ? { ...rest, streaming: { enabled } } : rest
  }
}

class SettingsStore extends EventEmitter {
  private current: Settings = defaultSettings()
  private loaded = false

  load(): Settings {
    if (this.loaded) return this.current
    this.loaded = true
    try {
      const raw = JSON.parse(readFileSync(paths.settingsFile, 'utf8')) as Record<string, unknown>
      this.current = deepMerge(defaultSettings(), this.migrate(raw))
      log.info('loaded from disk, version', this.current.version)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') log.warn('unreadable settings, falling back to defaults:', err)
      this.current = defaultSettings()
      this.persist()
    }
    return this.current
  }

  private migrate(raw: Record<string, unknown>): Record<string, unknown> {
    let version = typeof raw.version === 'number' ? raw.version : 0
    let value = raw
    while (version < SETTINGS_VERSION) {
      const step = migrations[version]
      if (!step) break
      value = step(value)
      version += 1
    }
    value.version = SETTINGS_VERSION
    return value
  }

  get(): Settings {
    return this.load()
  }

  patch(patch: DeepPartial<Settings>): Settings {
    const next = deepMerge(this.get(), patch)
    this.current = next
    this.persist()
    this.emit('changed', next)
    return next
  }

  reset(): Settings {
    this.current = defaultSettings()
    this.persist()
    this.emit('changed', this.current)
    return this.current
  }

  /** Write to a temp file then rename, so a crash mid-write cannot truncate. */
  private persist(): void {
    const target = paths.settingsFile
    const tmp = `${target}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify(this.current, null, 2), 'utf8')
      renameSync(tmp, target)
    } catch (err) {
      log.error('failed to persist settings:', err)
    }
  }
}

export const settingsStore = new SettingsStore()
