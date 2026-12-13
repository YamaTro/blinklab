import type { BlinkRecord } from '../components/BlinkRound'
import { computeSaliency, type SaliencyResult } from '../engine/saliency'
import { loadAnalysisImage, loadBundledScreen, renderPreset } from '../imageUtils'
import { PRESETS } from '../presets/presets'
import records from './records.json'

const HOLDOUT = new Set(['holdout-01-shop', 'holdout-02-delivery-mobile', 'holdout-03-news'])

type Scores = { hits: number; captured: number }

function score(result: SaliencyResult, clicks: BlinkRecord[], width: number, height: number): Scores {
  const sorted = result.heatmap.slice().sort()
  const p80 = sorted[Math.floor(sorted.length * 0.8)]
  const fixations = result.fixations.slice(0, 3)
  let hits = 0
  let captured = 0
  for (const { clickX, clickY } of clicks) {
    const x = clickX / width
    const y = clickY / height
    if (fixations.some((f) => Math.hypot((x - f.x) * width, (y - f.y) * height) <= 0.12 * width)) hits++
    const mapX = Math.min(result.mapWidth - 1, Math.floor(x * result.mapWidth))
    const mapY = Math.min(result.mapHeight - 1, Math.floor(y * result.mapHeight))
    if (result.heatmap[mapY * result.mapWidth + mapX] >= p80) captured++
  }
  return { hits, captured }
}

async function loadScreen(id: string, clicks: BlinkRecord[]) {
  const [image, pixels] = await Promise.all([
    PRESETS.some((preset) => preset.id === id) ? renderPreset(id) : loadBundledScreen(id),
    loadAnalysisImage(id),
  ])
  const v1 = computeSaliency(pixels, { params: { iorRadius: 0.13 } })
  const v2 = computeSaliency(pixels)
  const { width, height } = image
  return {
    id,
    holdout: HOLDOUT.has(id),
    screenshot: image.canvas.toDataURL(),
    width,
    height,
    clicks,
    fixations: { v1: v1.fixations.slice(0, 3), v2: v2.fixations.slice(0, 3) },
    v1: score(v1, clicks, width, height),
    v2: score(v2, clicks, width, height),
  }
}

export type StudyScreen = Awaited<ReturnType<typeof loadScreen>>

function summarize(screens: StudyScreen[]) {
  const total = { n: 0, v1: { hits: 0, captured: 0 }, v2: { hits: 0, captured: 0 } }
  for (const screen of screens) {
    total.n += screen.clicks.length
    total.v1.hits += screen.v1.hits
    total.v1.captured += screen.v1.captured
    total.v2.hits += screen.v2.hits
    total.v2.captured += screen.v2.captured
  }
  return total
}

async function loadStudy() {
  const grouped = new Map(PRESETS.map(({ id }) => [id, [] as BlinkRecord[]]))
  for (const record of records) {
    const clicks = grouped.get(record.imageId)
    if (clicks) clicks.push(record)
    else grouped.set(record.imageId, [record])
  }
  const screens = await Promise.all([...grouped].map(([id, clicks]) => loadScreen(id, clicks)))
  return {
    screens,
    overall: summarize(screens),
    tuning: summarize(screens.filter((screen) => !screen.holdout)),
    holdout: summarize(screens.filter((screen) => screen.holdout)),
  }
}

export type IterationStudy = Awaited<ReturnType<typeof loadStudy>>

let study: Promise<IterationStudy> | undefined

export function loadIterationStudy() {
  study ??= loadStudy().catch((error) => {
    study = undefined
    throw error
  })
  return study
}
