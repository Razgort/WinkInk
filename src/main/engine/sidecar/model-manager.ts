import { existsSync } from 'node:fs'
import { statSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { paths } from '../../paths'
import { scoped } from '../../logger'
import { downloadFile } from './downloader'
import { MODEL_CATALOG, findModel } from './catalog'
import { settingsStore } from '../../settings/store'
import type { ModelState } from '@shared/types'

const log = scoped('models')

class ModelManager {
  pathFor(id: string): string {
    return join(paths.models, `${id}.bin`)
  }

  /**
   * A model counts as installed only when its size matches the catalog, so a
   * truncated file surfaces as missing rather than as a cryptic decode error.
   */
  isInstalled(id: string): boolean {
    const descriptor = findModel(id)
    const file = this.pathFor(id)
    if (!descriptor || !existsSync(file)) return false
    try {
      return statSync(file).size === descriptor.sizeBytes
    } catch {
      return false
    }
  }

  list(): ModelState[] {
    const activeId = settingsStore.get().activeModelId
    return MODEL_CATALOG.map((descriptor) => {
      const installed = this.isInstalled(descriptor.id)
      return {
        ...descriptor,
        installed,
        path: installed ? this.pathFor(descriptor.id) : null,
        active: descriptor.id === activeId
      }
    })
  }

  async download(
    id: string,
    onProgress?: (received: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<string> {
    const descriptor = findModel(id)
    if (!descriptor) throw new Error(`unknown model: ${id}`)
    const destination = this.pathFor(id)
    if (this.isInstalled(id)) return destination

    log.info(`downloading model ${id} (${descriptor.sizeBytes} bytes)`)
    await downloadFile({
      url: descriptor.url,
      destination,
      expectedBytes: descriptor.sizeBytes,
      sha256: descriptor.sha256,
      onProgress,
      signal
    })
    return destination
  }

  async remove(id: string): Promise<void> {
    await unlink(this.pathFor(id)).catch(() => undefined)
    if (settingsStore.get().activeModelId === id) {
      settingsStore.patch({ activeModelId: null })
    }
    log.info(`removed model ${id}`)
  }
}

export const modelManager = new ModelManager()
