import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { scoped } from '../../logger'

const run = promisify(execFile)
const log = scoped('archive')

/**
 * Absolute path to Windows' own bsdtar. Resolving it by name would be
 * ambiguous: several toolchains (Git for Windows in particular) put a GNU tar
 * earlier on PATH, and GNU tar cannot read a zip at all -- it fails with
 * "this does not look like a tar archive".
 */
function bsdtarPath(): string {
  const root = process.env['SystemRoot'] ?? 'C:\\Windows'
  return join(root, 'System32', 'tar.exe')
}

/**
 * Extracts a zip using tools already present on Windows 10/11: bsdtar
 * (System32\tar.exe, shipped since 1803) with PowerShell's Expand-Archive as
 * a fallback. Avoids pulling a zip library into the dependency tree.
 */
export async function extractZip(zipPath: string, destinationDir: string): Promise<void> {
  const tar = bsdtarPath()
  if (existsSync(tar)) {
    try {
      await run(tar, ['-xf', zipPath, '-C', destinationDir], { windowsHide: true })
      log.info(`extracted ${zipPath} with bsdtar`)
      return
    } catch (err) {
      log.warn('bsdtar extraction failed, falling back to Expand-Archive:', err)
    }
  } else {
    log.warn(`${tar} not found, using Expand-Archive`)
  }

  await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destinationDir}' -Force`
    ],
    { windowsHide: true, maxBuffer: 1024 * 1024 * 16 }
  )
  log.info(`extracted ${zipPath} with Expand-Archive`)
}
