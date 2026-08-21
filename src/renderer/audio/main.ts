import { MicrophoneCapture } from './capture'

/**
 * Audio host entry point. Owns one capture graph for the whole app and mirrors
 * the main process's session lifecycle: start on request, stream Float32
 * batches back, and confirm when the tail has been flushed.
 */

const api = window.winkink
let sessionId: string | null = null

const capture = new MicrophoneCapture({
  onBatch: (samples) => {
    if (!sessionId) return
    // Hand over a copy of the buffer; the worklet already transferred its own.
    api.audio.sendChunk(sessionId, samples.buffer as ArrayBuffer)
  },
  onLevel: (rms) => {
    if (!sessionId) return
    api.audio.sendLevel(sessionId, rms)
  },
  onError: (message) => {
    if (!sessionId) return
    api.audio.reportError(sessionId, message)
  }
})

api.audio.onStart(async ({ sessionId: id, deviceId }) => {
  sessionId = id
  try {
    await capture.start(deviceId)
    // Stream-ready probe: the graph is wired and about to produce batches.
    api.audio.reportReady(id)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('failed to start capture', err)
    api.audio.reportError(id, message)
    sessionId = null
  }
})

api.audio.onStop(async ({ sessionId: id }) => {
  // Stopping tears down the graph; any samples already sent are safe in the
  // main process, so reporting `ended` afterwards is the honest signal.
  await capture.stop()
  api.audio.reportEnded(id)
  if (sessionId === id) sessionId = null
})

// A device list refresh invalidates cached deviceIds; the main process asks for
// the device on every session start, so nothing to do beyond logging.
navigator.mediaDevices?.addEventListener('devicechange', () => {
  console.info('audio devices changed')
})
