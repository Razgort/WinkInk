import { Menu, Tray, app, nativeImage } from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { scoped } from '../logger'
import { windows } from '../windows/window-manager'
import { pipeline } from '../engine/pipeline'
import { settingsStore } from '../settings/store'
import type { RecordingState } from '@shared/types'

const log = scoped('tray')

const STATE_LABEL: Record<RecordingState, string> = {
  idle: 'Ready',
  arming: 'Starting...',
  recording: 'Recording',
  transcribing: 'Transcribing...',
  delivering: 'Pasting...',
  error: 'Error'
}

/**
 * Windows counterpart to VoiceInk's MenuBarManager. The tray is the app's real
 * home: the main window is optional, the tray is always there.
 */
class TrayManager {
  private tray: Tray | null = null
  private state: RecordingState = 'idle'
  private detail: string | null = null

  init(): void {
    if (this.tray) return
    this.tray = new Tray(this.icon())
    this.tray.setToolTip('WinkInk')
    this.tray.on('click', () => windows.showMain())
    this.tray.on('double-click', () => windows.showMain())
    this.render()
    log.info('tray created')
  }

  private icon(): Electron.NativeImage {
    // resources/ is copied next to the bundle by electron-builder; in dev it
    // sits at the project root.
    const candidates = [
      join(process.resourcesPath ?? '', 'icon.png'),
      join(app.getAppPath(), 'resources', 'icon.png'),
      join(__dirname, '../../resources/icon.png')
    ]
    for (const candidate of candidates) {
      if (candidate && existsSync(candidate)) {
        const image = nativeImage.createFromPath(candidate)
        if (!image.isEmpty()) return image.resize({ width: 16, height: 16 })
      }
    }
    log.warn('tray icon not found, falling back to an empty image')
    return nativeImage.createEmpty()
  }

  setState(state: RecordingState, detail: string | null): void {
    this.state = state
    this.detail = detail
    this.render()
  }

  private render(): void {
    if (!this.tray) return
    const settings = settingsStore.get()
    const recording = this.state === 'recording'
    const busy = this.state === 'transcribing' || this.state === 'delivering'
    const toggleLabel = recording ? 'Stop recording' : 'Start recording'
    const hotkey = settings.hotkeys.toggle?.label ?? 'not set'

    const menu = Menu.buildFromTemplate([
      { label: `WinkInk - ${STATE_LABEL[this.state]}`, enabled: false },
      ...(this.detail ? [{ label: this.detail.slice(0, 60), enabled: false }] : []),
      { type: 'separator' },
      {
        label: toggleLabel,
        accelerator: undefined,
        enabled: !busy,
        click: () => void pipeline.toggle()
      },
      { label: `Toggle shortcut: ${hotkey}`, enabled: false },
      { type: 'separator' },
      { label: 'Open WinkInk', click: () => windows.showMain() },
      {
        label: 'Show mini recorder',
        type: 'checkbox',
        checked: settings.ui.showMiniRecorder,
        click: (item) => {
          settingsStore.patch({ ui: { showMiniRecorder: item.checked } })
          if (!item.checked) windows.hideMini()
        }
      },
      { type: 'separator' },
      {
        label: 'Quit WinkInk',
        click: () => {
          windows.setQuitting(true)
          app.quit()
        }
      }
    ])

    this.tray.setContextMenu(menu)
    this.tray.setToolTip(
      this.detail
        ? `WinkInk - ${STATE_LABEL[this.state]}: ${this.detail}`
        : `WinkInk - ${STATE_LABEL[this.state]}`
    )
  }

  destroy(): void {
    this.tray?.destroy()
    this.tray = null
  }
}

export const trayManager = new TrayManager()
