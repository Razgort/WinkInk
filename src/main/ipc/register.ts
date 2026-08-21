import { app, ipcMain, shell } from 'electron'
import { scoped } from '../logger'
import { IPC } from '@shared/ipc'
import { settingsStore } from '../settings/store'
import { pipeline } from '../engine/pipeline'
import { modelManager } from '../engine/sidecar/model-manager'
import { whisperRuntime } from '../engine/sidecar/whisper-runtime'
import { RUNTIME_VERSION } from '../engine/sidecar/catalog'
import { windows } from '../windows/window-manager'
import { shortcutManager } from '../shortcuts/shortcut-manager'
import { activeWindowInfo } from '../context/recording-context'
import {
  clearTranscriptions,
  deleteTranscription,
  listTranscriptions,
  stats
} from '../db/history-repo'
import { paths } from '../paths'
import type {
  AppInfo,
  DeepPartial,
  DownloadProgress,
  HistoryQuery,
  RuntimeStatus,
  RuntimeVariant,
  Settings
} from '@shared/types'

const log = scoped('ipc')

/** One in-flight download per id, so a double click cannot start two. */
const activeDownloads = new Map<string, AbortController>()

function emitProgress(progress: DownloadProgress): void {
  windows.broadcast(IPC.evtDownloadProgress, progress)
}

async function runtimeStatus(): Promise<RuntimeStatus> {
  const manifest = await whisperRuntime.manifest()
  const engine = pipeline.engineStatus()
  return {
    installed: whisperRuntime.isInstalled(),
    version: manifest?.version ?? (whisperRuntime.isInstalled() ? 'unknown' : null),
    variant: manifest?.variant ?? null,
    dir: whisperRuntime.dir,
    serverRunning: engine.warm,
    serverPort: engine.port,
    loadedModelId: engine.modelId
  }
}

export function registerIpc(): void {
  // --- settings -----------------------------------------------------------
  ipcMain.handle(IPC.settingsGet, () => settingsStore.get())

  ipcMain.handle(IPC.settingsPatch, async (_event, patch: DeepPartial<Settings>) => {
    const before = settingsStore.get()
    const after = settingsStore.patch(patch)

    if (before.ui.launchAtLogin !== after.ui.launchAtLogin) {
      app.setLoginItemSettings({
        openAtLogin: after.ui.launchAtLogin,
        args: ['--hidden']
      })
    }

    // Command-line level whisper settings need the sidecar restarted.
    const needsRestart =
      before.activeModelId !== after.activeModelId ||
      before.whisper.threads !== after.whisper.threads ||
      before.whisper.useGpu !== after.whisper.useGpu ||
      before.whisper.noContext !== after.whisper.noContext
    if (needsRestart) {
      log.info('engine-level settings changed, reloading the model')
      await pipeline.invalidateEngine()
      void pipeline.prewarm()
    }
    return after
  })

  ipcMain.handle(IPC.settingsReset, () => settingsStore.reset())

  // --- pipeline -----------------------------------------------------------
  ipcMain.handle(IPC.pipelineToggle, () => pipeline.toggle())
  ipcMain.handle(IPC.pipelineCancel, () => pipeline.cancel())
  ipcMain.handle(IPC.pipelineStatus, () => pipeline.status())

  // --- audio (renderer -> main, fire and forget) --------------------------
  ipcMain.on(IPC.audioChunk, (_event, sessionId: string, chunk: ArrayBuffer) => {
    pipeline.pushChunk(sessionId, new Float32Array(chunk))
  })

  ipcMain.on(IPC.audioLevel, (_event, sessionId: string, level: number) => {
    // The level doubles as the first-audible-frame probe before it feeds the
    // mini recorder's waveform.
    pipeline.noteLevel(sessionId, level)
    windows.miniWindow()?.webContents.send(IPC.evtLevel, level)
  })

  ipcMain.on(IPC.audioReady, (_event, sessionId: string) => {
    pipeline.markStreamReady(sessionId)
  })

  ipcMain.on(IPC.audioEnded, (_event, sessionId: string) => {
    pipeline.markAudioEnded(sessionId)
  })

  ipcMain.on(IPC.audioError, (_event, sessionId: string, message: string) => {
    pipeline.reportAudioError(sessionId, message)
  })

  // --- history ------------------------------------------------------------
  ipcMain.handle(IPC.historyList, (_event, query: HistoryQuery) => listTranscriptions(query))
  ipcMain.handle(IPC.historyStats, () => stats())
  ipcMain.handle(IPC.historyDelete, async (_event, id: number) => {
    await deleteTranscription(id)
    windows.broadcast(IPC.evtHistoryChanged)
  })
  ipcMain.handle(IPC.historyClear, async () => {
    await clearTranscriptions()
    windows.broadcast(IPC.evtHistoryChanged)
  })

  // --- models -------------------------------------------------------------
  ipcMain.handle(IPC.modelsList, () => modelManager.list())

  ipcMain.handle(IPC.modelsDownload, async (_event, id: string) => {
    if (activeDownloads.has(id)) return
    const controller = new AbortController()
    activeDownloads.set(id, controller)
    try {
      await modelManager.download(
        id,
        (received, total) =>
          emitProgress({ kind: 'model', id, received, total, done: false, error: null }),
        controller.signal
      )
      emitProgress({ kind: 'model', id, received: 1, total: 1, done: true, error: null })
      // First model downloaded becomes the active one.
      if (!settingsStore.get().activeModelId) {
        settingsStore.patch({ activeModelId: id })
        void pipeline.prewarm()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.error(`model download failed for ${id}:`, message)
      emitProgress({ kind: 'model', id, received: 0, total: 0, done: true, error: message })
    } finally {
      activeDownloads.delete(id)
    }
  })

  ipcMain.handle(IPC.modelsDelete, async (_event, id: string) => {
    activeDownloads.get(id)?.abort()
    if (pipeline.engineStatus().modelId === id) await pipeline.invalidateEngine()
    await modelManager.remove(id)
  })

  ipcMain.handle(IPC.modelsActivate, async (_event, id: string) => {
    settingsStore.patch({ activeModelId: id })
    await pipeline.invalidateEngine()
    void pipeline.prewarm()
  })

  // --- runtime ------------------------------------------------------------
  ipcMain.handle(IPC.runtimeStatus, () => runtimeStatus())

  ipcMain.handle(IPC.runtimeInstall, async (_event, variant: RuntimeVariant) => {
    const id = `runtime-${variant}`
    if (activeDownloads.has(id)) return
    const controller = new AbortController()
    activeDownloads.set(id, controller)
    try {
      await whisperRuntime.withInstallLock(async () => {
        await pipeline.invalidateEngine()
        await whisperRuntime.install(
          variant,
          (progress) =>
            emitProgress({
              kind: 'runtime',
              id: progress.phase,
              received: progress.received,
              total: progress.total,
              done: progress.phase === 'done',
              error: null
            }),
          controller.signal
        )
      })
      emitProgress({ kind: 'runtime', id: 'done', received: 1, total: 1, done: true, error: null })
      void pipeline.prewarm()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.error(`runtime install failed (${variant}):`, message)
      emitProgress({
        kind: 'runtime',
        id: 'error',
        received: 0,
        total: 0,
        done: true,
        error: message
      })
    } finally {
      activeDownloads.delete(id)
    }
  })

  // --- system -------------------------------------------------------------
  ipcMain.handle(IPC.systemActiveWindow, () => activeWindowInfo())

  ipcMain.handle(IPC.systemAppInfo, (): AppInfo => {
    return {
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? '',
      platform: `${process.platform} ${process.arch}`,
      userDataDir: paths.userData
    }
  })

  ipcMain.handle(IPC.systemOpenPath, (_event, target: string) => shell.openPath(target))
  ipcMain.handle(IPC.systemRevealPath, (_event, target: string) => {
    shell.showItemInFolder(target)
  })

  // --- hotkey capture -----------------------------------------------------
  ipcMain.handle(IPC.hotkeyCaptureStart, () => shortcutManager.beginCapture())
  ipcMain.handle(IPC.hotkeyCaptureCancel, () => shortcutManager.cancelCapture())

  // --- windows ------------------------------------------------------------
  ipcMain.handle(IPC.windowMinimize, () => windows.mainWindow()?.minimize())
  ipcMain.handle(IPC.windowClose, () => windows.mainWindow()?.hide())
  ipcMain.handle(IPC.miniSetHeight, (_event, height: number) => windows.setMiniHeight(height))

  log.info(`ipc handlers registered (whisper.cpp ${RUNTIME_VERSION})`)
}
