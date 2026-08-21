#!/usr/bin/env node
// Reads the capture-latency JSONL the app appends during normal use
// (%APPDATA%/WinkInk/metrics/capture-latency.jsonl, one line per dictation
// session) and prints count / p50 / p95 for the three deltas measured from
// the arming transition: stream-ready, first-chunk, first-audible.
//
// Usage:
//   node scripts/latency-report.mjs [path-to-jsonl] [--since YYYY-MM-DD]
//
// Push-to-talk sessions arm `pushToTalkHoldMs` (default 250 ms) after the
// physical key-down; add that offset to reason about key-down-relative time.

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

function defaultFile() {
  const appData = process.env.APPDATA
  if (!appData) {
    console.error('APPDATA is not set; pass the JSONL path explicitly')
    process.exit(1)
  }
  return join(appData, 'WinkInk', 'metrics', 'capture-latency.jsonl')
}

const args = process.argv.slice(2)
let file = null
let since = null
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--since') {
    since = new Date(args[i + 1])
    i += 1
  } else {
    file = args[i]
  }
}
file = file ?? defaultFile()

if (!existsSync(file)) {
  console.error(`no samples yet: ${file}`)
  console.error('the file accumulates one line per dictation session during normal use')
  process.exit(1)
}

const samples = readFileSync(file, 'utf8')
  .split('\n')
  .filter((line) => line.trim().length > 0)
  .map((line) => {
    try {
      return JSON.parse(line)
    } catch {
      return null
    }
  })
  .filter((s) => s !== null)
  .filter((s) => !since || new Date(s.at) >= since)

if (samples.length === 0) {
  console.error(`no samples${since ? ` since ${since.toISOString().slice(0, 10)}` : ''} in ${file}`)
  process.exit(1)
}

// Nearest-rank percentile on the sorted values.
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[rank - 1]
}

function row(label, values) {
  if (values.length === 0) {
    return { metric: label, count: 0, p50: '-', p95: '-', min: '-', max: '-' }
  }
  return {
    metric: label,
    count: values.length,
    p50: `${percentile(values, 50)} ms`,
    p95: `${percentile(values, 95)} ms`,
    min: `${Math.min(...values)} ms`,
    max: `${Math.max(...values)} ms`
  }
}

const metrics = ['streamReadyMs', 'firstChunkMs', 'firstAudibleMs']
const labels = {
  streamReadyMs: 'arm -> stream-ready',
  firstChunkMs: 'arm -> first chunk',
  firstAudibleMs: 'arm -> first audible'
}

const byTrigger = new Map()
for (const s of samples) {
  const key = s.trigger ?? 'unknown'
  if (!byTrigger.has(key)) byTrigger.set(key, [])
  byTrigger.get(key).push(s)
}

console.log(`file:     ${file}`)
console.log(`sessions: ${samples.length}${since ? ` (since ${since.toISOString().slice(0, 10)})` : ''}`)
console.log(
  `triggers: ${[...byTrigger.entries()].map(([k, v]) => `${k}=${v.length}`).join(', ')}`
)
console.log('')
console.table(
  metrics.map((m) =>
    row(
      labels[m],
      samples.map((s) => s[m]).filter((v) => typeof v === 'number')
    )
  )
)
console.log('deltas are measured from the arming transition; push-to-talk sessions sit')
console.log('pushToTalkHoldMs (default 250 ms) after the physical key-down.')
