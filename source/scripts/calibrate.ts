/**
 * Offline calibration experiment for BlinkLab v2.
 * Grid-searches saliency parameter variants against the REAL collected
 * clicks: tuning screens (13 records) for fitting and holdout screens
 * (3 records) for comparison. Prints Top-3 Hit Rate and Top-20% Capture
 * for v1, v2 (calibrated), and variants measured relative to v1.
 * Run with: node scripts/calibrate.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readdirSync, readFileSync } from 'node:fs'
import { computeSaliency, DEFAULT_PARAMS, type EngineImage, type SaliencyParams } from '../src/engine/saliency.ts'
import { drawPreset, getPreset, PRESETS } from '../src/presets/presets.ts'
import { analysisSize } from '../src/engine/analysis.ts'

const MAP_WIDTH = 256
const RECORDS_DIR = new URL('../../test-data/records/', import.meta.url)
const SCREENS_DIR = new URL('../../test-data/screens/', import.meta.url)
const HOLDOUT = new Set(['holdout-01-shop', 'holdout-02-delivery-mobile', 'holdout-03-news'])
const V1_PARAMS = { iorRadius: 0.13 }

interface Rec { clickX: number; clickY: number; imageId: string }

function loadRecords(): Rec[] {
  const files = readdirSync(RECORDS_DIR).filter((f) => /^t1-.*\.json$/.test(f)).sort()
  const out: Rec[] = []
  for (const f of files) {
    const parsed = JSON.parse(readFileSync(new URL(f, RECORDS_DIR), 'utf8'))
    for (const item of Array.isArray(parsed) ? parsed : [parsed]) out.push(item)
  }
  return out
}

const cache = new Map<string, { width: number; height: number; img: EngineImage }>()
async function renderScreen(imageId: string) {
  if (cache.has(imageId)) return cache.get(imageId)!
  let full: { width: number; height: number; data: Uint8ClampedArray }
  if (PRESETS.some((p) => p.id === imageId)) {
    const preset = getPreset(imageId)
    const canvas = createCanvas(preset.width, preset.height)
    const ctx = canvas.getContext('2d')
    drawPreset(ctx as never, preset.id)
    const d = ctx.getImageData(0, 0, preset.width, preset.height)
    full = { width: preset.width, height: preset.height, data: new Uint8ClampedArray(d.data) }
  } else {
    const image = await loadImage(new URL(`${imageId}.png`, SCREENS_DIR))
    const canvas = createCanvas(image.width, image.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const d = ctx.getImageData(0, 0, image.width, image.height)
    full = { width: image.width, height: image.height, data: new Uint8ClampedArray(d.data) }
  }
  const size = analysisSize(full.width, full.height, MAP_WIDTH)
  const src = createCanvas(full.width, full.height)
  const sctx = src.getContext('2d')
  const sd = sctx.createImageData(full.width, full.height)
  sd.data.set(full.data); sctx.putImageData(sd, 0, 0)
  const small = createCanvas(size.width, size.height)
  const smctx = small.getContext('2d')
  smctx.drawImage(src, 0, 0, size.width, size.height)
  const d = smctx.getImageData(0, 0, size.width, size.height)
  const out = { width: full.width, height: full.height, img: { width: size.width, height: size.height, data: new Uint8ClampedArray(d.data) } }
  cache.set(imageId, out)
  return out
}

function score(recs: Rec[], results: Map<string, ReturnType<typeof computeSaliency>>) {
  let hits = 0, caps = 0
  for (const r of recs) {
    const res = results.get(r.imageId)!
    const scr = cache.get(r.imageId)!
    const nx = r.clickX / scr.width, ny = r.clickY / scr.height
    let minD = Infinity
    for (const f of res.fixations.slice(0, 3)) {
      minD = Math.min(minD, Math.hypot((nx - f.x) * scr.width, (ny - f.y) * scr.height) / scr.width)
    }
    if (minD <= 0.12) hits++
    const sorted = [...res.heatmap].sort((a, b) => a - b)
    const p80 = sorted[Math.floor(sorted.length * 0.8)]
    const mx = Math.min(res.mapWidth - 1, Math.floor(nx * res.mapWidth))
    const my = Math.min(res.mapHeight - 1, Math.floor(ny * res.mapHeight))
    if (res.heatmap[my * res.mapWidth + mx] >= p80) caps++
  }
  return { hits, caps, n: recs.length }
}

const records = loadRecords()
const tuning = records.filter((r) => !HOLDOUT.has(r.imageId))
const holdout = records.filter((r) => HOLDOUT.has(r.imageId))
const screens = [...new Set(records.map((r) => r.imageId))]
for (const s of screens) await renderScreen(s)
console.log(`tuning n=${tuning.length}, holdout n=${holdout.length}`)

async function evaluate(label: string, params: Partial<SaliencyParams>) {
  const results = new Map()
  for (const s of screens) results.set(s, computeSaliency(cache.get(s)!.img, { params }))
  const t = score(tuning, results), h = score(holdout, results)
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
