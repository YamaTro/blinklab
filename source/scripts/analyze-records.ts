/**
 * BlinkLab user-test record analysis.
 *
 * Reads test records (../test-data/records/t1-*.json), recomputes the v1
 * prediction for each screen, and scores every real human click:
 *   - Top-3 Fixation Hit: distance from the click to the nearest of the
 *     predicted top-3 fixations <= 12% of the image width.
 *   - Heatmap Top-20% Capture: the saliency value at the clicked pixel is
 *     at or above the 80th percentile of the heatmap.
 *
 * Run with:  node scripts/analyze-records.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readdirSync, readFileSync } from 'node:fs'
import { computeSaliency, type EngineImage } from '../src/engine/saliency.ts'
import { drawPreset, getPreset, PRESETS } from '../src/presets/presets.ts'
import { analysisSize } from '../src/engine/analysis.ts'

const MAP_WIDTH = 256
const RECORDS_DIR = new URL('../../test-data/records/', import.meta.url)
const SCREENS_DIR = new URL('../../test-data/screens/', import.meta.url)

interface Rec { clickX: number; clickY: number; imageId: string; secondsToClick: number; sentence: string; timestamp: string; _file: string }

function loadRecords(): Rec[] {
  const files = readdirSync(RECORDS_DIR).filter((f) => /^t1-.*\.json$/.test(f)).sort()
  const out: Rec[] = []
  for (const f of files) {
    const parsed = JSON.parse(readFileSync(new URL(f, RECORDS_DIR), 'utf8'))
    // Quick-test exports arrive as one JSON array of records per file;
    // single-screen exports are one object per file. Accept both.
    const items = Array.isArray(parsed) ? parsed : [parsed]
    items.forEach((item, i) => out.push({ ...item, _file: Array.isArray(parsed) ? `${f}[${i}]` : f }))
  }
  return out
}

async function renderScreen(imageId: string): Promise<{ width: number; height: number; img: EngineImage }> {
  const isPreset = PRESETS.some((p) => p.id === imageId)
  let full: { width: number; height: number; data: Uint8ClampedArray }
  if (isPreset) {
    const preset = getPreset(imageId)
    const canvas = createCanvas(preset.width, preset.height)
    const ctx = canvas.getContext('2d')
    drawPreset(ctx as never, preset.id)
    const imgData = ctx.getImageData(0, 0, preset.width, preset.height)
    full = { width: preset.width, height: preset.height, data: new Uint8ClampedArray(imgData.data) }
  } else {
    const image = await loadImage(new URL(`${imageId}.png`, SCREENS_DIR))
    const canvas = createCanvas(image.width, image.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const imgData = ctx.getImageData(0, 0, image.width, image.height)
    full = { width: image.width, height: image.height, data: new Uint8ClampedArray(imgData.data) }
  }
  const size = analysisSize(full.width, full.height, MAP_WIDTH)
  const small = createCanvas(size.width, size.height)
  const sctx = small.getContext('2d')
  const src = createCanvas(full.width, full.height)
  const srcCtx = src.getContext('2d')
  const srcData = srcCtx.createImageData(full.width, full.height)
  srcData.data.set(full.data)
  srcCtx.putImageData(srcData, 0, 0)
  sctx.drawImage(src, 0, 0, size.width, size.height)
  const img = sctx.getImageData(0, 0, size.width, size.height)
  return { width: full.width, height: full.height, img: { width: size.width, height: size.height, data: new Uint8ClampedArray(img.data) } }
}

const records = loadRecords()
console.log(`records: ${records.length}`)
const byScreen = new Map<string, Rec[]>()
for (const r of records) {
  if (!byScreen.has(r.imageId)) byScreen.set(r.imageId, [])
  byScreen.get(r.imageId)!.push(r)
}

let totalHits = 0, totalCap = 0, total = 0
for (const [imageId, recs] of byScreen) {
  const { width, height, img } = await renderScreen(imageId)
  const res = computeSaliency(img, { params: { iorRadius: 0.13 } })
  const top3 = res.fixations.slice(0, 3)
  const sorted = [...res.heatmap].sort((a, b) => a - b)
  const p80 = sorted[Math.floor(sorted.length * 0.8)]
  console.log(`\n== ${imageId} (${width}x${height}) n=${recs.length}`)
  console.log('top3 fixations:', top3.map((f) => `(${f.x.toFixed(3)},${f.y.toFixed(3)})`).join(' '))
  for (const r of recs) {
    const nx = r.clickX / width, ny = r.clickY / height
    let minD = Infinity
    for (const f of top3) {
      const dx = (nx - f.x) * width, dy = (ny - f.y) * height
      minD = Math.min(minD, Math.hypot(dx, dy) / width)
    }
    const mx = Math.min(res.mapWidth - 1, Math.floor(nx * res.mapWidth))
    const my = Math.min(res.mapHeight - 1, Math.floor(ny * res.mapHeight))
    const val = res.heatmap[my * res.mapWidth + mx]
    const hit = minD <= 0.12, cap = val >= p80
    total++; if (hit) totalHits++; if (cap) totalCap++
    console.log(`${r._file}: click=(${r.clickX},${r.clickY}) nearestTop3=${(minD * 100).toFixed(1)}% hit=${hit} capture=${cap} t=${r.secondsToClick}s sentence=${JSON.stringify(r.sentence)}`)
  }
}
if (total > 0) {
  console.log(`\nTOTAL n=${total} Top-3 Hit Rate=${((totalHits / total) * 100).toFixed(1)}%  Top-20% Capture=${((totalCap / total) * 100).toFixed(1)}%`)
}
