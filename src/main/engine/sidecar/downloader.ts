import { createWriteStream } from 'node:fs'
import { rename, unlink } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { scoped } from '../../logger'

const log = scoped('download')

export interface DownloadOptions {
  url: string
  destination: string
  /** Used for the progress bar when the server sends no Content-Length. */
  expectedBytes?: number
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
}

/** Pass-through stream that reports byte counts, throttled for IPC. */
function progressCounter(
  onProgress: ((received: number, total: number) => void) | undefined,
  total: number
) {
  let received = 0
  let lastReport = 0
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      const now = Date.now()
      if (onProgress && (now - lastReport >= 50 || received === total)) {
        lastReport = now
        onProgress(received, total)
      }
      callback(null, chunk)
    }
  })
  return {
    stream,
    get received() {
      return received
    }
  }
}

/**
 * Streams a URL to disk through a `.part` file, renaming only on success, so
 * an interrupted download can never be mistaken for a complete model.
 */
export async function downloadFile(options: DownloadOptions): Promise<void> {
  const { url, destination, expectedBytes, onProgress, signal } = options
  const partial = `${destination}.part`

  const response = await fetch(url, { redirect: 'follow', signal })
  if (!response.ok || !response.body) {
    throw new Error(`download failed: ${response.status} ${response.statusText} for ${url}`)
  }

  const headerLength = Number(response.headers.get('content-length') ?? 0)
  const total = headerLength > 0 ? headerLength : (expectedBytes ?? 0)
  const counter = progressCounter(onProgress, total)

  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      counter.stream,
      createWriteStream(partial),
      { signal }
    )
    onProgress?.(counter.received, total || counter.received)
    await rename(partial, destination)
    log.info(`downloaded ${url} -> ${destination} (${counter.received} bytes)`)
  } catch (err) {
    await unlink(partial).catch(() => undefined)
    throw err
  }
}
