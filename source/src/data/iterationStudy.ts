import type { BlinkRecord } from '../components/BlinkRound'
import { computeSaliency, type SaliencyResult } from '../engine/saliency'
import { loadAnalysisImage, loadBundledScreen, renderPreset } from '../imageUtils'
import { PRESETS } from '../presets/presets'
import { replayDataset, studyModels } from './iterationEvidence'
import records from './records.json'

const HOLDOUT = new Set(replayDataset.holdoutScreenIds)

type Scores = { hits: number; captured: number }

function score(result: SaliencyResult, clicks: BlinkRecord[], width: number, height: number): Scores {
  const sorted = result.heatmap.slice().sort()
  const { capturePercentile, hitWidthFraction, topK } = replayDataset
  const p80 = sorted[Math.floor(sorted.length * capturePercentile)]
  const fixations = result.fixations.slice(0, topK)
  let hits = 0
  let captured = 0
  for (const { clickX, clickY } of clicks) {
    const x = clickX / width
    const y = clickY / height
    if (fixations.some((f) => Math.hypot((x - f.x) * width, (y - f.y) * height) <= hitWidthFraction * width)) hits++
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
  const v1 = computeSaliency(pixels, { params: studyModels.v1 })
  const v2 = computeSaliency(pixels, { params: studyModels.v2 })
  const { width, height } = image
  return {
    id,
    holdout: HOLDOUT.has(id),
    screenshot: image.canvas.toDataURL(),
    width,
    height,
    clicks,
    fixations: {
      v1: v1.fixations.slice(0, replayDataset.topK),
      v2: v2.fixations.slice(0, replayDataset.topK),
    },
    v1: score(v1, clicks, width, height),
    v2: score(v2, clicks, width, height),
  }
}

export type StudyScreen = Awaited<ReturnType<typeof loadScreen>>

async function loadStudy() {
  const grouped = new Map(PRESETS.map(({ id }) => [id, [] as BlinkRecord[]]))
  for (const record of records) {
    const clicks = grouped.get(record.imageId)
    if (clicks) clicks.push(record)
    else grouped.set(record.imageId, [record])
  }
  return Promise.all([...grouped].map(([id, clicks]) => loadScreen(id, clicks)))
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
