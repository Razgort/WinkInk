import { app, BrowserWindow, session } from 'electron'
import { initLogger, scoped } from './logger'
import { paths } from './paths'
import { settingsStore } from './settings/store'
import { db } from './db/index'
import { pruneOlderThan } from './db/history-repo'
import { registerIpc } from './ipc/register'
import { windows } from './windows/window-manager'
import { trayManager } from './tray/tray-manager'
import { shortcutManager } from './shortcuts/shortcut-manager'
import { pipeline } from './engine/pipeline'
import { whisperRuntime } from './engine/sidecar/whisper-runtime'
import { IPC } from '@shared/ipc'
import type { PipelineStatus } from '@shared/types'

// Set before anything reads app.getPath('userData'): unpackaged runs would
// otherwise store settings, models and the engine under Roaming\Electron and
// lose them the moment the app is packaged.
app.setName('WinkInk')

// The capture graph lives in a hidden window with no user gesture, so
// Chromium's autoplay policy would otherwise refuse to resume its AudioContext.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

initLogger()
const log = scoped('app')

// A second instance would fight over the keyboard hook and the tray icon.
// `--doctor` and `--paste-probe` are one-shot checks and must be able to run
// next to a live app.
if (!process.argv.includes('--doctor') && !process.argv.includes('--paste-probe')) {
  const gotTheLock = app.requestSingleInstanceLock()
  if (!gotTheLock) {
    log.warn('another instance is already running, exiting')
    app.quit()
  }
}

app.setAppUserModelId('tech.kietus.winkink')

let quitting = false

function wirePipelineEvents(): void {
  pipeline.on('status', (status: PipelineStatus) => {
    windows.broadcast(IPC.evtPipelineStatus, status)
    trayManager.setState(status.state, status.message)
    shortcutManager.setRecordingActive(status.state === 'recording')

    if (status.state === 'recording') windows.showMini()
    else if (status.state === 'idle' || status.state === 'error') windows.hideMini()
  })

  pipeline.on('audioStart', (payload) => {
    windows.audioWindow()?.webContents.send(IPC.evtAudioStart, payload)
  })

  pipeline.on('audioStop', (payload) => {
    windows.audioWindow()?.webContents.send(IPC.evtAudioStop, payload)
  })

  pipeline.on('toast', (payload) => {
    windows.broadcast(IPC.evtToast, payload)
  })

  pipeline.on('transcribed', () => {
    windows.broadcast(IPC.evtHistoryChanged)
  })

  settingsStore.on('changed', (settings) => {
    windows.broadcast(IPC.evtSettingsChanged, settings)
  })
}

function wireShortcuts(): void {
  shortcutManager.on('toggle', () => void pipeline.toggle())
  shortcutManager.on('pushStart', () => void pipeline.start('push-to-talk'))
  shortcutManager.on('pushStop', () => void pipeline.stop())
  shortcutManager.on('cancel', () => void pipeline.cancel())
  shortcutManager.on('captured', (binding) => {
    windows.broadcast(IPC.evtHotkeyCaptured, binding)
  })
}

/**
 * Grant the microphone to our own renderers only. Electron denies media
 * requests by default, and a hidden window cannot show a prompt.
 */
function configurePermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'media')
  })
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => {
    return permission === 'media'
  })
}

async function bootstrap(): Promise<void> {
  // `--doctor` is a headless self-check: no windows, no tray, no keyboard hook.
  if (process.argv.includes('--doctor')) {
    const { runDoctor } = await import('./doctor')
    await runDoctor()
    return
  }

  // `--paste-probe "<text>"` is a headless delivery check, same boot shape.
  if (process.argv.includes('--paste-probe')) {
    const { runPasteProbe } = await import('./paste-probe')
    await runPasteProbe()
    return
  }

  const settings = settingsStore.load()
  log.info(`WinkInk ${app.getVersion()} starting, userData=${paths.userData}`)

  // Opening the database also runs migrations.
  db()
  void pruneOlderThan(settings.privacy.historyRetentionDays)

  configurePermissions()
  registerIpc()
  wirePipelineEvents()
  wireShortcuts()

  trayManager.init()
  await windows.createAudioHost()
  await windows.createMini()

  const startHidden = settings.ui.startMinimized || process.argv.includes('--hidden')
  await windows.createMain(!startHidden)

  shortcutManager.start()

  // A previous hard crash can leave a server holding a model in RAM.
  if (whisperRuntime.isInstalled()) await whisperRuntime.killStaleServers()

  // Load the model in the background so the first dictation is not the slow one.
  void pipeline.prewarm()

  log.info('startup complete')
}

app
  .whenReady()
  .then(bootstrap)
  .catch((err) => {
    log.error('bootstrap failed:', err)
  })

app.on('second-instance', () => {
  windows.showMain()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void windows.createMain(true)
})

// The whole point is to stay armed in the tray, so closing windows must not quit.
app.on('window-all-closed', () => {
  if (quitting) app.quit()
})

app.on('before-quit', async (event) => {
  if (quitting) return
  quitting = true
  windows.setQuitting(true)
  event.preventDefault()
  log.info('shutting down')
  shortcutManager.stop()
  try {
    await pipeline.dispose()
  } catch (err) {
    log.warn('pipeline shutdown error:', err)
  }
  trayManager.destroy()
  app.quit()
})

process.on('uncaughtException', (err) => {
  log.error('uncaught exception:', err)
})

process.on('unhandledRejection', (reason) => {
  log.error('unhandled rejection:', reason)
})
