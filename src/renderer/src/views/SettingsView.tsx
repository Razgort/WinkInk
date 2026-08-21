import { useState, type ReactElement } from 'react'
import { api, useAudioDevices, useSettings } from '../lib/hooks'
import { HotkeyField } from '../components/HotkeyField'
import {
  Badge,
  Button,
  NumberField,
  Row,
  Section,
  Select,
  TextField,
  Toggle
} from '../components/ui'
import type { PasteChord, PasteMethod, PasteOverride, WordReplacement } from '@shared/types'

const LANGUAGES: { value: string; label: string }[] = [
  { value: 'auto', label: 'Detect automatically' },
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'French' },
  { value: 'es', label: 'Spanish' },
  { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'nl', label: 'Dutch' },
  { value: 'pl', label: 'Polish' },
  { value: 'ru', label: 'Russian' },
  { value: 'ja', label: 'Japanese' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ko', label: 'Korean' },
  { value: 'ar', label: 'Arabic' },
  { value: 'hi', label: 'Hindi' }
]

const PASTE_METHODS: { value: PasteMethod; label: string }[] = [
  { value: 'clipboard-paste', label: 'Copy and press Ctrl+V' },
  { value: 'clipboard-only', label: 'Copy only, do not paste' }
]

const PASTE_CHORDS: { value: PasteChord; label: string }[] = [
  { value: 'ctrl-v', label: 'Ctrl+V' },
  { value: 'ctrl-shift-v', label: 'Ctrl+Shift+V' }
]

function randomId(): string {
  return Math.random().toString(36).slice(2, 10)
}

function PasteOverrideEditor({
  overrides,
  onChange
}: {
  overrides: PasteOverride[]
  onChange: (next: PasteOverride[]) => void
}): ReactElement {
  const [processName, setProcessName] = useState('')
  const [chord, setChord] = useState<PasteChord>('ctrl-shift-v')

  const add = (): void => {
    const trimmed = processName.trim()
    if (!trimmed) return
    const withoutDup = overrides.filter(
      (entry) => entry.processName.toLowerCase() !== trimmed.toLowerCase()
    )
    onChange([...withoutDup, { processName: trimmed, chord }])
    setProcessName('')
  }

  return (
    <div className="space-y-3 px-5 py-4">
      <div>
        <div className="text-[13px] text-ink-100">Per-app paste chord</div>
        <p className="mt-0.5 text-xs text-ink-300">
          Windows Terminal treats Ctrl+V as text. Map a process name to Ctrl+Shift+V.
        </p>
      </div>
      {overrides.length > 0 && (
        <ul className="space-y-2">
          {overrides.map((entry) => (
            <li
              key={entry.processName}
              className="flex items-center gap-3 rounded-lg border border-ink-700 bg-ink-800 px-3 py-2"
            >
              <code className="flex-1 truncate text-xs">{entry.processName}</code>
              <Select
                value={entry.chord}
                options={PASTE_CHORDS}
                onChange={(nextChord) =>
                  onChange(
                    overrides.map((row) =>
                      row.processName === entry.processName ? { ...row, chord: nextChord } : row
                    )
                  )
                }
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  onChange(overrides.filter((row) => row.processName !== entry.processName))
                }
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="mb-1 block text-[11px] text-ink-300">Process</label>
          <TextField
            value={processName}
            onChange={setProcessName}
            placeholder="WindowsTerminal.exe"
          />
        </div>
        <Select value={chord} options={PASTE_CHORDS} onChange={setChord} />
        <Button onClick={add} disabled={!processName.trim()}>
          Add
        </Button>
      </div>
    </div>
  )
}

function ReplacementEditor({
  replacements,
  onChange
}: {
  replacements: WordReplacement[]
  onChange: (next: WordReplacement[]) => void
}): ReactElement {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const add = (): void => {
    const trimmed = from.trim()
    if (!trimmed) return
    onChange([
      ...replacements,
      { id: randomId(), from: trimmed, to: to.trim(), wholeWord: true, enabled: true }
    ])
    setFrom('')
    setTo('')
  }

  return (
    <div className="space-y-3 px-5 py-4">
      {replacements.length > 0 && (
        <ul className="space-y-2">
          {replacements.map((replacement) => (
            <li
              key={replacement.id}
              className="flex items-center gap-3 rounded-lg border border-ink-700 bg-ink-800 px-3 py-2"
            >
              <Toggle
                checked={replacement.enabled}
                onChange={(enabled) =>
                  onChange(
                    replacements.map((r) => (r.id === replacement.id ? { ...r, enabled } : r))
                  )
                }
              />
              <code className="flex-1 truncate text-xs">
                {replacement.from} <span className="text-ink-500">&rarr;</span>{' '}
                {replacement.to || <span className="text-ink-500">(removed)</span>}
              </code>
              {replacement.wholeWord && <Badge>whole word</Badge>}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange(replacements.filter((r) => r.id !== replacement.id))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="mb-1 block text-[11px] text-ink-300">Replace</label>
          <TextField value={from} onChange={setFrom} placeholder="teh" />
        </div>
        <div className="flex-1">
          <label className="mb-1 block text-[11px] text-ink-300">With</label>
          <TextField value={to} onChange={setTo} placeholder="the" />
        </div>
        <Button onClick={add} disabled={!from.trim()}>
          Add
        </Button>
      </div>
    </div>
  )
}

export function SettingsView(): ReactElement {
  const { settings, patch, reset } = useSettings()
  const devices = useAudioDevices()

  if (!settings) return <p className="text-sm text-ink-300">Loading settings...</p>

  const deviceOptions = [
    { value: '', label: 'System default' },
    ...devices.map((device, index) => ({
      value: device.deviceId,
      label: device.label || `Microphone ${index + 1}`
    }))
  ]

  return (
    <div className="space-y-5">
      <Section
        title="Shortcuts"
        description="Bindings are handled by a low-level keyboard hook, which is what makes push-to-talk possible: it reports key release, unlike the standard global-shortcut API."
      >
        <Row
          label="Push to talk"
          hint="Hold to record, release to transcribe. A tap shorter than the hold delay is ignored."
        >
          <HotkeyField
            binding={settings.hotkeys.pushToTalk}
            onChange={(pushToTalk) => void patch({ hotkeys: { pushToTalk } })}
          />
        </Row>
        <Row label="Hold delay" hint="How long the key must be held before recording starts.">
          <NumberField
            value={settings.pushToTalkHoldMs}
            min={0}
            max={2000}
            step={50}
            suffix="ms"
            onChange={(pushToTalkHoldMs) => void patch({ pushToTalkHoldMs })}
          />
        </Row>
        <Row label="Toggle recording" hint="Press once to start, once more to stop.">
          <HotkeyField
            binding={settings.hotkeys.toggle}
            onChange={(toggle) => void patch({ hotkeys: { toggle } })}
          />
        </Row>
        <Row label="Cancel" hint="Only active while a recording is in progress.">
          <HotkeyField
            binding={settings.hotkeys.cancel}
            onChange={(cancel) => void patch({ hotkeys: { cancel } })}
          />
        </Row>
      </Section>

      <Section
        title="Audio"
        description="Capture runs at 16 kHz mono, the format whisper.cpp expects."
      >
        <Row label="Microphone">
          <Select
            value={settings.inputDeviceId ?? ''}
            options={deviceOptions}
            onChange={(value) => void patch({ inputDeviceId: value || null })}
          />
        </Row>
        <Row
          label="Minimum length"
          hint="Recordings shorter than this are discarded, which absorbs accidental key taps."
        >
          <NumberField
            value={settings.audio.minDurationMs}
            min={0}
            max={5000}
            step={50}
            suffix="ms"
            onChange={(minDurationMs) => void patch({ audio: { minDurationMs } })}
          />
        </Row>
        <Row label="Maximum length" hint="A safety net if the hotkey gets stuck down.">
          <NumberField
            value={Math.round(settings.audio.maxDurationMs / 1000)}
            min={10}
            max={3600}
            step={10}
            suffix="s"
            onChange={(seconds) => void patch({ audio: { maxDurationMs: seconds * 1000 } })}
          />
        </Row>
      </Section>

      <Section title="Transcription">
        <Row label="Language" hint="Pinning a language is faster and more accurate than detection.">
          <Select
            value={settings.language}
            options={LANGUAGES}
            onChange={(language) => void patch({ language })}
          />
        </Row>
        <Row label="Translate to English" hint="Transcribe speech in any language, output English.">
          <Toggle
            checked={settings.translateToEnglish}
            onChange={(translateToEnglish) => void patch({ translateToEnglish })}
          />
        </Row>
        <Row
          label="Use GPU"
          hint="Only has an effect with the CUDA engine build. Changing this reloads the model."
        >
          <Toggle
            checked={settings.whisper.useGpu}
            onChange={(useGpu) => void patch({ whisper: { useGpu } })}
          />
        </Row>
        <Row label="Threads" hint="0 lets whisper.cpp pick from your core count.">
          <NumberField
            value={settings.whisper.threads}
            min={0}
            max={64}
            onChange={(threads) => void patch({ whisper: { threads } })}
          />
        </Row>
        <Row
          label="Beam size"
          hint="Higher is slightly more accurate and slower. 2 is a good default."
        >
          <NumberField
            value={settings.whisper.beamSize}
            min={1}
            max={8}
            onChange={(beamSize) => void patch({ whisper: { beamSize } })}
          />
        </Row>
        <Row
          label="Suppress non-speech"
          hint="Drops bracketed sounds like [MUSIC] and (laughter) from the output."
        >
          <Toggle
            checked={settings.whisper.suppressNonSpeech}
            onChange={(suppressNonSpeech) => void patch({ whisper: { suppressNonSpeech } })}
          />
        </Row>
        <Row
          label="Entropy threshold"
          hint="Retry the window at a higher temperature above this entropy. ST-201 kept 2.4."
        >
          <NumberField
            value={settings.whisper.entropyThold}
            min={0}
            max={5}
            step={0.1}
            onChange={(entropyThold) => void patch({ whisper: { entropyThold } })}
          />
        </Row>
        <Row
          label="Log-probability threshold"
          hint="Retry when mean token log-probability drops below this. ST-201 kept -1.0."
        >
          <NumberField
            value={settings.whisper.logprobThold}
            min={-5}
            max={0}
            step={0.1}
            onChange={(logprobThold) => void patch({ whisper: { logprobThold } })}
          />
        </Row>
        <Row
          label="Temperature step"
          hint="Fallback ladder increment. 0 disables retries. ST-201 kept 0.2."
        >
          <NumberField
            value={settings.whisper.temperatureInc}
            min={0}
            max={1}
            step={0.1}
            onChange={(temperatureInc) => void patch({ whisper: { temperatureInc } })}
          />
        </Row>
        <Row
          label="No context across windows"
          hint="Only sessions longer than 30 s. Changing this reloads the model."
        >
          <Toggle
            checked={settings.whisper.noContext}
            onChange={(noContext) => void patch({ whisper: { noContext } })}
          />
        </Row>
      </Section>

      <Section
        title="Output"
        description="Windows has no supported way to type into another app's text field, so the transcript goes through the clipboard and a synthesised Ctrl+V. The previous clipboard content is put back afterwards."
      >
        <Row label="Paste automatically">
          <Toggle
            checked={settings.paste.autoPaste}
            onChange={(autoPaste) => void patch({ paste: { autoPaste } })}
          />
        </Row>
        <Row label="Method">
          <Select
            value={settings.paste.method}
            options={PASTE_METHODS}
            onChange={(method) => void patch({ paste: { method } })}
          />
        </Row>
        <Row
          label="Restore clipboard after"
          hint="Give the target app time to read the clipboard before it is restored. 0 disables restoring."
        >
          <NumberField
            value={settings.paste.restoreClipboardMs}
            min={0}
            max={5000}
            step={100}
            suffix="ms"
            onChange={(restoreClipboardMs) => void patch({ paste: { restoreClipboardMs } })}
          />
        </Row>
        <Row
          label="Hide from clipboard history"
          hint="Asks Windows not to put the transcript in Win+V history."
        >
          <Toggle
            checked={settings.paste.excludeFromClipboardHistory}
            onChange={(excludeFromClipboardHistory) =>
              void patch({ paste: { excludeFromClipboardHistory } })
            }
          />
        </Row>
        <PasteOverrideEditor
          overrides={settings.paste.overrides}
          onChange={(overrides) => void patch({ paste: { overrides } })}
        />
      </Section>

      <Section
        title="Text clean-up"
        description="Applied to every transcript before it is pasted. Deterministic, no model involved."
      >
        <Row label="Normalise whitespace and punctuation">
          <Toggle
            checked={settings.postProcess.trimWhitespace}
            onChange={(trimWhitespace) => void patch({ postProcess: { trimWhitespace } })}
          />
        </Row>
        <Row label="Remove filler words" hint={settings.postProcess.fillerWords.join(', ')}>
          <Toggle
            checked={settings.postProcess.removeFillerWords}
            onChange={(removeFillerWords) => void patch({ postProcess: { removeFillerWords } })}
          />
        </Row>
        <div className="px-5 py-4">
          <label className="mb-1 block text-[13px] text-ink-100">Filler word list</label>
          <p className="mb-2 text-xs text-ink-300">
            One per line. Matched on word boundaries, case-insensitive.
          </p>
          <TextField
            multiline
            value={settings.postProcess.fillerWords.join('\n')}
            onChange={(value) =>
              void patch({
                postProcess: {
                  fillerWords: value
                    .split('\n')
                    .map((w) => w.trim())
                    .filter(Boolean)
                }
              })
            }
          />
        </div>
        <ReplacementEditor
          replacements={settings.postProcess.wordReplacements}
          onChange={(wordReplacements) => void patch({ postProcess: { wordReplacements } })}
        />
      </Section>

      <Section
        title="Personal dictionary"
        description="Names, jargon and acronyms. These are fed to whisper as decoding context, which biases it towards your spelling instead of a phonetic guess."
      >
        <div className="px-5 py-4">
          <TextField
            multiline
            placeholder="Kietus, Alomelis, Nx, rxResource"
            value={settings.postProcess.dictionary.join('\n')}
            onChange={(value) =>
              void patch({
                postProcess: {
                  dictionary: value
                    .split('\n')
                    .map((w) => w.trim())
                    .filter(Boolean)
                }
              })
            }
          />
        </div>
        <div className="px-5 py-4">
          <label className="mb-1 block text-[13px] text-ink-100">Extra prompt</label>
          <p className="mb-2 text-xs text-ink-300">
            Free-form context appended to the dictionary. Keep it short: whisper only attends to the
            last couple of hundred tokens.
          </p>
          <TextField
            multiline
            value={settings.whisper.initialPrompt}
            onChange={(initialPrompt) => void patch({ whisper: { initialPrompt } })}
          />
        </div>
      </Section>

      <Section title="Application">
        <Row label="Show the floating recorder while dictating">
          <Toggle
            checked={settings.ui.showMiniRecorder}
            onChange={(showMiniRecorder) => void patch({ ui: { showMiniRecorder } })}
          />
        </Row>
        <Row label="Start with Windows">
          <Toggle
            checked={settings.ui.launchAtLogin}
            onChange={(launchAtLogin) => void patch({ ui: { launchAtLogin } })}
          />
        </Row>
        <Row label="Start hidden in the tray">
          <Toggle
            checked={settings.ui.startMinimized}
            onChange={(startMinimized) => void patch({ ui: { startMinimized } })}
          />
        </Row>
      </Section>

      <Section
        title="Privacy"
        description="Everything runs on this machine. Audio and transcripts never leave it."
      >
        <Row
          label="Keep the audio files"
          hint="Off by default: the WAV is deleted once transcribed."
        >
          <Toggle
            checked={settings.privacy.storeAudio}
            onChange={(storeAudio) => void patch({ privacy: { storeAudio } })}
          />
        </Row>
        <Row label="Delete history older than" hint="0 keeps everything.">
          <NumberField
            value={settings.privacy.historyRetentionDays}
            min={0}
            max={3650}
            suffix="days"
            onChange={(historyRetentionDays) => void patch({ privacy: { historyRetentionDays } })}
          />
        </Row>
        <Row label="Data folder" hint="Settings, history database, models and the engine.">
          <Button
            size="sm"
            onClick={() =>
              void api.system.appInfo().then((info) => api.system.openPath(info.userDataDir))
            }
          >
            Open folder
          </Button>
        </Row>
      </Section>

      <Section title="Reset">
        <Row label="Restore default settings" hint="Models and history are left untouched.">
          <Button variant="danger" onClick={() => void reset()}>
            Reset settings
          </Button>
        </Row>
      </Section>
    </div>
  )
}
