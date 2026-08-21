import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { scoped } from '../logger'
import { settingsStore } from '../settings/store'

const log = scoped('windows')

const PRELOAD = join(__dirname, '../preload/index.js')

type Page = 'index' | 'mini' | 'audio'

const PAGE_FILES: Record<Page, string> = {
  index: 'index.html',
  mini: 'mini/index.html',
  audio: 'audio/index.html'
}

/** electron-vite serves the renderer from a dev server, or from out/renderer. */
function rendererEntry(page: Page): { url?: string; file?: string } {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  const relative = PAGE_FILES[page]
  if (devServer) return { url: `${devServer}/${relative}` }
  return { file: join(__dirname, '../renderer', relative) }
}

async function load(window: BrowserWindow, page: Page): Promise<void> {
  const entry = rendererEntry(page)
  if (entry.url) await window.loadURL(entry.url)
  else if (entry.file) await window.loadFile(entry.file)
}

const MINI_WIDTH = 340
const MINI_HEIGHT = 92
const MINI_MARGIN = 48

class WindowManager {
  private main: BrowserWindow | null = null
  private mini: BrowserWindow | null = null
  private audio: BrowserWindow | null = null
  private quitting = false

  setQuitting(value: boolean): void {
    this.quitting = value
  }

  mainWindow(): BrowserWindow | null {
    return this.main && !this.main.isDestroyed() ? this.main : null
  }

  miniWindow(): BrowserWindow | null {
    return this.mini && !this.mini.isDestroyed() ? this.mini : null
  }

  audioWindow(): BrowserWindow | null {
    return this.audio && !this.audio.isDestroyed() ? this.audio : null
  }

  /** Every renderer that should receive broadcast events. */
  private targets(): BrowserWindow[] {
    return [this.mainWindow(), this.miniWindow(), this.audioWindow()].filter(
      (w): w is BrowserWindow => w !== null
    )
  }

  broadcast(channel: string, payload?: unknown): void {
    for (const window of this.targets()) {
      window.webContents.send(channel, payload)
    }
  }

  async createMain(show: boolean): Promise<BrowserWindow> {
    const existing = this.mainWindow()
    if (existing) {
      if (show) this.showMain()
      return existing
    }

    const window = new BrowserWindow({
      width: 1080,
      height: 720,
      minWidth: 860,
      minHeight: 560,
      show: false,
      backgroundColor: '#0b0b0f',
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#0b0b0f', symbolColor: '#e5e5ea', height: 40 },
      webPreferences: {
        preload: PRELOAD,
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    this.main = window

    window.on('ready-to-show', () => {
      if (show) window.show()
    })

    // Closing the main window leaves the app running in the tray, which is the
    // whole point of a dictation tool -- it has to stay armed.
    window.on('close', (event) => {
      if (this.quitting) return
      event.preventDefault()
      window.hide()
    })

    window.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })

    await load(window, 'index')
    log.info('main window created')
    return window
  }

  showMain(): void {
    const window = this.mainWindow()
    if (!window) {
      void this.createMain(true)
      return
    }
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  /**
   * The floating recorder. It must never take focus: the transcript is pasted
   * into whatever the user was typing in, and a focus steal would send Ctrl+V
   * here instead.
   */
  async createMini(): Promise<BrowserWindow> {
    const existing = this.miniWindow()
    if (existing) return existing

    const window = new BrowserWindow({
      width: MINI_WIDTH,
      height: MINI_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      webPreferences: {
        preload: PRELOAD,
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        // The capture graph lives in this window, so it must keep running at
        // full rate even while hidden behind other windows.
        backgroundThrottling: false
      }
    })

    this.mini = window
    window.setAlwaysOnTop(true, 'screen-saver')
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

    await load(window, 'mini')
    this.positionMini()
    log.info('mini recorder created')
    return window
  }

  /** Bottom-centre of the display holding the cursor. */
  positionMini(): void {
    const window = this.miniWindow()
    if (!window) return
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    const { x, y, width, height } = display.workArea
    const [w, h] = window.getSize()
    window.setPosition(
      Math.round(x + (width - (w ?? MINI_WIDTH)) / 2),
      Math.round(y + height - (h ?? MINI_HEIGHT) - MINI_MARGIN)
    )
  }

  showMini(): void {
    if (!settingsStore.get().ui.showMiniRecorder) return
    const window = this.miniWindow()
    if (!window) return
    this.positionMini()
    // showInactive keeps focus where it is; show() would steal it.
    window.showInactive()
  }

  hideMini(): void {
    this.miniWindow()?.hide()
  }

  setMiniHeight(height: number): void {
    const window = this.miniWindow()
    if (!window) return
    const clamped = Math.max(60, Math.min(220, Math.round(height)))
    window.setSize(MINI_WIDTH, clamped)
    this.positionMini()
  }

  /**
   * Headless host for the microphone capture graph.
   *
   * Kept separate from the visible windows on purpose: capture must not stop
   * because the user closed the main window or turned the mini recorder off,
   * and it must not be affected by background throttling.
   */
  async createAudioHost(): Promise<BrowserWindow> {
    const existing = this.audioWindow()
    if (existing) return existing

    const window = new BrowserWindow({
      width: 320,
      height: 200,
      show: false,
      frame: false,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        preload: PRELOAD,
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })

    this.audio = window
    await load(window, 'audio')
    log.info('audio host created')
    return window
  }

  destroyAll(): void {
    this.quitting = true
    for (const window of this.targets()) window.destroy()
    this.main = null
    this.mini = null
    this.audio = null
  }
}

export const windows = new WindowManager()
