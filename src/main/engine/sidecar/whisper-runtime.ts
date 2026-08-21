import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { paths } from '../../paths'
import { scoped } from '../../logger'
import { downloadFile } from './downloader'
import { extractZip } from './archive'
import { RUNTIME_ASSETS, RUNTIME_VERSION, VAD_MODEL, runtimeAssetUrl } from './catalog'
import type { RuntimeVariant } from '@shared/types'

const log = scoped('runtime')
const execFileAsync = promisify(execFile)

interface Manifest {
  version: string
  variant: RuntimeVariant
  installedAt: number
}

const MANIFEST_FILE = 'runtime.json'
const SERVER_EXE = 'whisper-server.exe'

export interface RuntimeProgress {
  phase: 'download' | 'extract' | 'vad' | 'done'
  received: number
  total: number
}

class WhisperRuntime {
  get dir(): string {
    return paths.runtime
  }

  get serverExe(): string {
    return join(this.dir, SERVER_EXE)
  }

  get vadModelPath(): string {
    return join(this.dir, VAD_MODEL.fileName)
  }

  hasVadModel(): boolean {
    return existsSync(this.vadModelPath)
  }

  isInstalled(): boolean {
    return existsSync(this.serverExe)
  }

  async manifest(): Promise<Manifest | null> {
    try {
      return JSON.parse(await readFile(join(this.dir, MANIFEST_FILE), 'utf8')) as Manifest
    } catch {
      return null
    }
  }

  /** True when installed but from a different release than the pinned one. */
  async isOutdated(): Promise<boolean> {
    if (!this.isInstalled()) return false
    const manifest = await this.manifest()
    return manifest?.version !== RUNTIME_VERSION
  }

  async install(
    variant: RuntimeVariant,
    onProgress?: (progress: RuntimeProgress) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const asset = RUNTIME_ASSETS[variant]
    const staging = join(paths.userData, 'runtime-staging')
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })

    const zipPath = join(staging, asset.asset)
    log.info(`installing whisper.cpp ${RUNTIME_VERSION} (${variant})`)

    await downloadFile({
      url: runtimeAssetUrl(variant),
      destination: zipPath,
      expectedBytes: asset.sizeBytes,
      sha256: asset.sha256,
      signal,
      onProgress: (received, total) => onProgress?.({ phase: 'download', received, total })
    })

    onProgress?.({ phase: 'extract', received: 0, total: 1 })
    const extracted = join(staging, 'extracted')
    await mkdir(extracted, { recursive: true })
    await extractZip(zipPath, extracted)

    // The Windows packs wrap everything in a single `Release/` folder.
    const root = await this.resolveArchiveRoot(extracted)
    await rm(this.dir, { recursive: true, force: true })
    await mkdir(this.dir, { recursive: true })
    for (const entry of await readdir(root)) {
      await rename(join(root, entry), join(this.dir, entry))
    }

    if (!this.isInstalled()) {
      throw new Error(`${SERVER_EXE} missing after extracting ${asset.asset}`)
    }

    onProgress?.({ phase: 'vad', received: 0, total: VAD_MODEL.sizeBytes })
    await downloadFile({
      url: VAD_MODEL.url,
      destination: this.vadModelPath,
      expectedBytes: VAD_MODEL.sizeBytes,
      sha256: VAD_MODEL.sha256,
      signal,
      onProgress: (received, total) => onProgress?.({ phase: 'vad', received, total })
    })

    const manifest: Manifest = { version: RUNTIME_VERSION, variant, installedAt: Date.now() }
    await writeFile(join(this.dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2), 'utf8')
    await rm(staging, { recursive: true, force: true })

    onProgress?.({ phase: 'done', received: 1, total: 1 })
    log.info(`runtime installed at ${this.dir}`)
  }

  /**
   * Kills whisper-server processes left behind by a hard crash.
   *
   * Windows does not terminate child processes when the parent dies, so an
   * Electron crash can leave a server holding a model in RAM. The query is
   * scoped to our own runtime directory so a whisper-server the user started
   * themselves is never touched.
   */
  async killStaleServers(): Promise<number> {
    const exe = this.serverExe.replace(/'/g, "''")
    const script = [
      `$stale = Get-CimInstance Win32_Process -Filter "Name='${SERVER_EXE}'"`,
      `  | Where-Object { $_.ExecutablePath -eq '${exe}' }`,
      `$stale | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      `Write-Output $stale.Count`
    ].join('\n')

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true }
      )
      const count = Number(stdout.trim()) || 0
      if (count > 0) log.warn(`killed ${count} stale whisper-server process(es)`)
      return count
    } catch (err) {
      log.warn('could not check for stale whisper-server processes:', err)
      return 0
    }
  }

  /**
   * Finds the directory that actually holds whisper-server.exe, whether the
   * archive nests it under `Release/` or lays it out flat.
   */
  private async resolveArchiveRoot(extractedDir: string): Promise<string> {
    if (existsSync(join(extractedDir, SERVER_EXE))) return extractedDir
    for (const entry of await readdir(extractedDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(extractedDir, entry.name)
      if (existsSync(join(candidate, SERVER_EXE))) return candidate
    }
    throw new Error(`could not find ${SERVER_EXE} inside the archive`)
  }
}

export const whisperRuntime = new WhisperRuntime()
