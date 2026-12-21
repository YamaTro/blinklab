/**
 * Offline calibration experiment for BlinkLab v2.
 * Grid-searches saliency parameter variants against the REAL collected
 * clicks: tuning screens (13 records) for fitting and holdout screens
 * (3 records) for comparison. Prints Top-3 Hit Rate and Top-20% Capture
 * for v1, v2 (calibrated), and variants measured relative to v1.
 * Run with: node scripts/calibrate.ts
 */
import { DEFAULT_PARAMS, type SaliencyParams } from '../src/engine/saliency.ts'
import {
  aggregateOutcomes,
  createScreenCache,
  evaluateScreenSet,
  isHoldoutScreen,
  loadRecords,
  renderScreen,
  scoreRecords,
} from './record-eval.ts'

const V1_PARAMS = { iorRadius: 0.13 }

const records = loadRecords()
const tuning = records.filter((r) => !isHoldoutScreen(r.imageId))
const holdout = records.filter((r) => isHoldoutScreen(r.imageId))
const screens = [...new Set(records.map((r) => r.imageId))]
const cache = createScreenCache()
for (const s of screens) await renderScreen(s, { cache })
const renderedScreens = screens.map((s) => cache.get(s)!)
console.log(`tuning n=${tuning.length}, holdout n=${holdout.length}`)

async function evaluate(label: string, params: Partial<SaliencyParams>) {
  const results = evaluateScreenSet(renderedScreens, params)
  const t = aggregateOutcomes(scoreRecords(tuning, cache, results))
  const h = aggregateOutcomes(scoreRecords(holdout, cache, results))
  console.log(`${label}: tuning Hit ${t.hits}/${t.n} Cap ${t.caps}/${t.n} | holdout Hit ${h.hits}/${h.n} Cap ${h.caps}/${h.n}`)
  return { t, h }
}

await evaluate('v1', V1_PARAMS)
await evaluate('v2 (calibrated)', {})
const grid: [string, Partial<SaliencyParams>][] = []
for (const center of [0.2, 0.45, 0.6]) grid.push([`center=${center}`, { center }])
for (const text of [1.0, 1.3]) grid.push([`text=${text}`, { text }])
for (const iorRadius of [0.09, 0.18, 0.22]) grid.push([`ior=${iorRadius}`, { iorRadius }])
for (const edge of [1.1, 1.4]) grid.push([`edge=${edge}`, { edge }])
for (const color of [0.5, 1.0]) grid.push([`color=${color}`, { color }])
grid.push(['center=0.45+text=1.3', { center: 0.45, text: 1.3 }])
grid.push(['center=0.6+text=1.3', { center: 0.6, text: 1.3 }])
grid.push(['ior=0.18+text=1.3', { iorRadius: 0.18, text: 1.3 }])
grid.push(['ior=0.09+center=0.45', { iorRadius: 0.09, center: 0.45 }])
grid.push(['ior=0.26', { iorRadius: 0.26 }])
grid.push(['ior=0.30', { iorRadius: 0.30 }])
grid.push(['ior=0.22+center=0.45', { iorRadius: 0.22, center: 0.45 }])
for (const [label, overrides] of grid) await evaluate(label, { ...V1_PARAMS, ...overrides })
console.log('defaults:', JSON.stringify(DEFAULT_PARAMS))
