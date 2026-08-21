import log from 'electron-log/main'
import { paths } from './paths'

let configured = false

export function initLogger(): void {
  if (configured) return
  configured = true
  log.transports.file.resolvePathFn = () => `${paths.logs}/winkink.log`
  log.transports.file.level = 'info'
  log.transports.console.level = process.env.NODE_ENV === 'production' ? 'warn' : 'debug'
  log.errorHandler.startCatching({ showDialog: false })
}

/** Namespaced logger so every subsystem tags its own lines. */
export function scoped(scope: string) {
  const prefix = `[${scope}]`
  return {
    debug: (...a: unknown[]) => log.debug(prefix, ...a),
    info: (...a: unknown[]) => log.info(prefix, ...a),
    warn: (...a: unknown[]) => log.warn(prefix, ...a),
    error: (...a: unknown[]) => log.error(prefix, ...a)
  }
}

export type Logger = ReturnType<typeof scoped>
