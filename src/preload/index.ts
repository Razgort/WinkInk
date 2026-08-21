import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AudioStartRequest, type AudioStopRequest, type ToastMessage } from '@shared/ipc'
import type {
  ActiveWindowInfo,
  AppInfo,
  DeepPartial,
  DownloadProgress,
  HistoryPage,
  HistoryQuery,
  HistoryStats,
  HotkeyBinding,
  ModelState,
  PipelineStatus,
  RuntimeStatus,
  RuntimeVariant,
  Settings
} from '@shared/types'

type Unsubscribe = () => void

/** Wraps ipcRenderer.on so callers get a disposer instead of leaking listeners. */
function subscribe<T>(channel: string, handler: (payload: T) => void): Unsubscribe {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => handler(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke(IPC.settingsGet),
    patch: (patch: DeepPartial<Settings>): Promise<Settings> =>
      ipcRenderer.invoke(IPC.settingsPatch, patch),
    reset: (): Promise<Settings> => ipcRenderer.invoke(IPC.settingsReset),
    onChanged: (handler: (settings: Settings) => void): Unsubscribe =>
      subscribe(IPC.evtSettingsChanged, handler)
  },

  pipeline: {
    toggle: (): Promise<void> => ipcRenderer.invoke(IPC.pipelineToggle),
    cancel: (): Promise<void> => ipcRenderer.invoke(IPC.pipelineCancel),
    status: (): Promise<PipelineStatus> => ipcRenderer.invoke(IPC.pipelineStatus),
    onStatus: (handler: (status: PipelineStatus) => void): Unsubscribe =>
      subscribe(IPC.evtPipelineStatus, handler),
    onToast: (handler: (toast: ToastMessage) => void): Unsubscribe =>
      subscribe(IPC.evtToast, handler)
  },

  /** Used only by the hidden audio host window. */
  audio: {
    onStart: (handler: (request: AudioStartRequest) => void): Unsubscribe =>
      subscribe(IPC.evtAudioStart, handler),
    onStop: (handler: (request: AudioStopRequest) => void): Unsubscribe =>
      subscribe(IPC.evtAudioStop, handler),
    sendChunk: (sessionId: string, chunk: ArrayBuffer): void => {
      ipcRenderer.send(IPC.audioChunk, sessionId, chunk)
    },
    sendLevel: (sessionId: string, level: number): void => {
      ipcRenderer.send(IPC.audioLevel, sessionId, level)
    },
    /** The capture graph is wired and producing; feeds the latency probes. */
    reportReady: (sessionId: string): void => {
      ipcRenderer.send(IPC.audioReady, sessionId)
    },
    reportEnded: (sessionId: string): void => {
      ipcRenderer.send(IPC.audioEnded, sessionId)
    },
    reportError: (sessionId: string, message: string): void => {
      ipcRenderer.send(IPC.audioError, sessionId, message)
    },
    /** Level updates, forwarded to the mini recorder. */
    onLevel: (handler: (level: number) => void): Unsubscribe => subscribe(IPC.evtLevel, handler)
  },

  history: {
    list: (query: HistoryQuery): Promise<HistoryPage> => ipcRenderer.invoke(IPC.historyList, query),
    stats: (): Promise<HistoryStats> => ipcRenderer.invoke(IPC.historyStats),
    remove: (id: number): Promise<void> => ipcRenderer.invoke(IPC.historyDelete, id),
    clear: (): Promise<void> => ipcRenderer.invoke(IPC.historyClear),
    onChanged: (handler: () => void): Unsubscribe => subscribe(IPC.evtHistoryChanged, handler)
  },

  models: {
    list: (): Promise<ModelState[]> => ipcRenderer.invoke(IPC.modelsList),
    download: (id: string): Promise<void> => ipcRenderer.invoke(IPC.modelsDownload, id),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(IPC.modelsDelete, id),
    activate: (id: string): Promise<void> => ipcRenderer.invoke(IPC.modelsActivate, id)
  },

  runtime: {
    status: (): Promise<RuntimeStatus> => ipcRenderer.invoke(IPC.runtimeStatus),
    install: (variant: RuntimeVariant): Promise<void> =>
      ipcRenderer.invoke(IPC.runtimeInstall, variant),
    onProgress: (handler: (progress: DownloadProgress) => void): Unsubscribe =>
      subscribe(IPC.evtDownloadProgress, handler)
  },

  hotkeys: {
    beginCapture: (): Promise<void> => ipcRenderer.invoke(IPC.hotkeyCaptureStart),
    cancelCapture: (): Promise<void> => ipcRenderer.invoke(IPC.hotkeyCaptureCancel),
    onCaptured: (handler: (binding: HotkeyBinding) => void): Unsubscribe =>
      subscribe(IPC.evtHotkeyCaptured, handler)
  },

  system: {
    activeWindow: (): Promise<ActiveWindowInfo | null> =>
      ipcRenderer.invoke(IPC.systemActiveWindow),
    appInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.systemAppInfo),
    openPath: (target: string): Promise<string> => ipcRenderer.invoke(IPC.systemOpenPath, target),
    revealPath: (target: string): Promise<void> => ipcRenderer.invoke(IPC.systemRevealPath, target)
  },

  window: {
    minimize: (): Promise<void> => ipcRenderer.invoke(IPC.windowMinimize),
    close: (): Promise<void> => ipcRenderer.invoke(IPC.windowClose),
    setMiniHeight: (height: number): Promise<void> => ipcRenderer.invoke(IPC.miniSetHeight, height)
  }
}

export type WinkInkApi = typeof api

contextBridge.exposeInMainWorld('winkink', api)
