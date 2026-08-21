import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Every writable location the app uses, all under Electron's userData
 * (%APPDATA%/WinkInk on Windows). Created eagerly so no call site has to.
 */
class Paths {
  private cache = new Map<string, string>()

  private dir(...parts: string[]): string {
    const key = parts.join('/')
    let value = this.cache.get(key)
    if (!value) {
      value = join(app.getPath('userData'), ...parts)
      mkdirSync(value, { recursive: true })
      this.cache.set(key, value)
    }
    return value
  }

  get userData(): string {
    return app.getPath('userData')
  }

  /** Extracted whisper.cpp release (whisper-server.exe, whisper.dll, ggml-*.dll). */
  get runtime(): string {
    return this.dir('runtime')
  }

  /** Downloaded GGML / Parakeet model files. */
  get models(): string {
    return this.dir('models')
  }

  /** WAV files handed to the transcription engine. */
  get audio(): string {
    return this.dir('audio')
  }

  get logs(): string {
    return this.dir('logs')
  }

  get settingsFile(): string {
    return join(this.userData, 'settings.json')
  }

  get databaseFile(): string {
    return join(this.userData, 'history.db')
  }
}

export const paths = new Paths()
