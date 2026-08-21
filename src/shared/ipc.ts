/** Single source of truth for every IPC channel name. */
export const IPC = {
  // renderer -> main (invoke)
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  settingsReset: 'settings:reset',

  pipelineToggle: 'pipeline:toggle',
  pipelineCancel: 'pipeline:cancel',
  pipelineStatus: 'pipeline:status',

  historyList: 'history:list',
  historyStats: 'history:stats',
  historyDelete: 'history:delete',
  historyClear: 'history:clear',

  modelsList: 'models:list',
  modelsDownload: 'models:download',
  modelsDelete: 'models:delete',
  modelsActivate: 'models:activate',

  runtimeStatus: 'runtime:status',
  runtimeInstall: 'runtime:install',

  systemActiveWindow: 'system:active-window',
  systemAppInfo: 'system:app-info',
  systemOpenPath: 'system:open-path',
  systemRevealPath: 'system:reveal-path',

  hotkeyCaptureStart: 'hotkey:capture-start',
  hotkeyCaptureCancel: 'hotkey:capture-cancel',

  windowMinimize: 'window:minimize',
  windowClose: 'window:close',
  miniSetHeight: 'mini:set-height',

  // renderer -> main (send, fire and forget)
  audioChunk: 'audio:chunk',
  audioLevel: 'audio:level',
  audioReady: 'audio:ready',
  audioEnded: 'audio:ended',
  audioError: 'audio:error',

  // main -> renderer (events)
  evtPipelineStatus: 'evt:pipeline-status',
  evtSettingsChanged: 'evt:settings-changed',
  evtHistoryChanged: 'evt:history-changed',
  evtDownloadProgress: 'evt:download-progress',
  evtAudioStart: 'evt:audio-start',
  evtAudioStop: 'evt:audio-stop',
  evtLevel: 'evt:level',
  evtHotkeyCaptured: 'evt:hotkey-captured',
  evtToast: 'evt:toast'
} as const

export interface AudioStartRequest {
  sessionId: string
  deviceId: string | null
  sampleRate: number
}

export interface AudioStopRequest {
  sessionId: string
}

export interface ToastMessage {
  kind: 'info' | 'success' | 'error'
  text: string
}

/** PCM contract between the renderer capture graph and the main process. */
export const AUDIO_SAMPLE_RATE = 16_000
export const AUDIO_CHANNELS = 1
