import type { Settings, WordReplacement } from '@shared/types'

/**
 * Deterministic text clean-up applied to every transcript, mirroring
 * VoiceInk's Transcription/Processing stage: filler-word removal, the user's
 * word replacements, and whitespace normalisation. No model involved.
 */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whether a term can use \b word boundaries. Boundaries only work when the
 * term starts and ends with a word character, so accented or punctuated
 * entries fall back to a plain substring match.
 */
function supportsWordBoundary(term: string): boolean {
  return /^[\w]/.test(term) && /[\w]$/.test(term)
}

function buildMatcher(term: string, wholeWord: boolean): RegExp | null {
  const trimmed = term.trim()
  if (!trimmed) return null
  const body = escapeRegExp(trimmed)
  const useBoundary = wholeWord && supportsWordBoundary(trimmed)
  return new RegExp(useBoundary ? `\\b${body}\\b` : body, 'giu')
}

export function removeFillerWords(text: string, fillers: string[]): string {
  let output = text
  for (const filler of fillers) {
    const matcher = buildMatcher(filler, true)
    if (!matcher) continue
    output = output.replace(matcher, '')
  }
  return output
}

export function applyReplacements(text: string, replacements: WordReplacement[]): string {
  let output = text
  for (const replacement of replacements) {
    if (!replacement.enabled) continue
    const matcher = buildMatcher(replacement.from, replacement.wholeWord)
    if (!matcher) continue
    output = output.replace(matcher, replacement.to)
  }
  return output
}

/**
 * Collapses the gaps left behind by filler removal: doubled spaces, a space
 * before punctuation, and a stray comma or period at the start of a sentence.
 */
export function normaliseWhitespace(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/([,.;:!?]){2,}/g, '$1')
    .replace(/(^|[.!?]\s+)[,;:]\s*/g, '$1')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Recapitalises the first letter when filler removal ate the original one. */
function capitaliseFirst(text: string): string {
  if (!text) return text
  const first = text[0]
  if (!first) return text
  return first.toUpperCase() + text.slice(1)
}

export interface ProcessedText {
  raw: string
  text: string
  wordCount: number
}

export function processTranscript(raw: string, settings: Settings): ProcessedText {
  let text = raw

  if (settings.postProcess.removeFillerWords) {
    text = removeFillerWords(text, settings.postProcess.fillerWords)
  }
  text = applyReplacements(text, settings.postProcess.wordReplacements)
  if (settings.postProcess.trimWhitespace) {
    text = normaliseWhitespace(text)
    text = capitaliseFirst(text)
  }

  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0
  return { raw, text, wordCount }
}

/**
 * Builds whisper's initial prompt from the personal dictionary. Whisper
 * conditions on this text, which biases it towards spelling names and jargon
 * the way the user wrote them -- the same trick VoiceInk's WhisperPrompt uses.
 */
export function buildInitialPrompt(settings: Settings): string {
  const parts: string[] = []
  const dictionary = settings.postProcess.dictionary.map((w) => w.trim()).filter(Boolean)
  if (dictionary.length > 0) parts.push(dictionary.join(', '))
  const custom = settings.whisper.initialPrompt.trim()
  if (custom) parts.push(custom)
  // Whisper only attends to roughly the last 224 tokens of the prompt.
  return parts.join('. ').slice(0, 900)
}
