import { app } from 'electron'
import { scoped } from './logger'
import { settingsStore } from './settings/store'
import { captureContext } from './context/recording-context'
import { deliverText, pasteChordFor } from './delivery/cursor-paster'

const log = scoped('paste-probe')

/**
 * Headless delivery probe, run with `--paste-probe "<text>"`. A dev tool for
 * the delivery gate (docs/delivery-gate.md): it drives the REAL delivery path
 * in cursor-paster — per-app chord resolution, elevation and focus guards,
 * clipboard snapshot/restore — without needing a microphone or a dictation.
 *
 * It waits a few seconds so the operator can focus a target window, snapshots
 * the foreground window as the delivery target (the same snapshot the
 * pipeline takes when recording starts), delivers the text, prints one
 * machine-readable `PASTE_PROBE_RESULT {...}` line, and exits 0 when the
 * paste chord went out, 1 otherwise.
 */

const FOCUS_DELAY_MS = 5_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function runPasteProbe(): Promise<void> {
  const index = process.argv.indexOf('--paste-probe')
  const text = index === -1 ? undefined : process.argv[index + 1]
  if (!text) {
    process.stdout.write('PASTE_PROBE_RESULT {"ok":false,"error":"missing text argument"}\n')
    app.exit(1)
    return
  }

  const settings = settingsStore.load()
  process.stdout.write(`paste probe: focus the target window, delivering in ${FOCUS_DELAY_MS}ms\n`)
  await sleep(FOCUS_DELAY_MS)

  // Mirror the pipeline's recording context: the delivery target is a
  // foreground-window snapshot. The pipeline takes it when recording starts;
  // the probe has no recording, so it snapshots at paste time, after the
  // operator has had time to focus the target.
  const context = captureContext()
  const target = context.target
  const chord = pasteChordFor(target?.processName, settings.paste.overrides)
  log.info(
    `target=${target?.processName ?? 'none'} pid=${target?.processId ?? 0} ` +
      `chord=${chord} title=${JSON.stringify(context.windowTitle ?? '')}`
  )

  // The probe exists to verify injection, so the method is always
  // clipboard-paste; every other knob (chord overrides, restore delay,
  // clipboard-history exclusion) comes from the user's real settings.
  const result = await deliverText({
    text,
    method: 'clipboard-paste',
    restoreClipboardMs: settings.paste.restoreClipboardMs,
    excludeFromClipboardHistory: settings.paste.excludeFromClipboardHistory,
    overrides: settings.paste.overrides,
    target
  })
  if (result.detail) log.warn(`delivery guarded: ${result.detail}`)

  process.stdout.write(
    `PASTE_PROBE_RESULT ${JSON.stringify({
      ok: result.pasted,
      pasted: result.pasted,
      detail: result.detail,
      process: target?.processName ?? null,
      windowTitle: context.windowTitle,
      chord
    })}\n`
  )

  // deliverText restores the clipboard and drops the injecting flag on timers;
  // give both time to fire before tearing the process down.
  await sleep(Math.max(settings.paste.restoreClipboardMs, 0) + 400)
  app.exit(result.pasted ? 0 : 1)
}
