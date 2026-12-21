/**
 * Shared side-effect-free Track A record loader, screen renderer, and scorer.
 *
 * Extracted from scripts/calibrate.ts so both calibrate.ts and benchmark.ts
 * share identical pixel decoding, 256-box resizing, Top-3 hit classification,
 * and p80 heatmap capture logic without top-level execution on import.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readdirSync, readFileSync } from 'node:fs'
import {
  computeSaliency,
  type EngineImage,
  type SaliencyParams,
  type SaliencyResult,
} from '../src/engine/saliency.ts'
import { drawPreset, getPreset, PRESETS } from '../src/presets/presets.ts'
import { ANALYSIS_BOX, analysisSize } from '../src/engine/analysis.ts'

export const ANALYSIS_BOX_PX = ANALYSIS_BOX
export const TOP_K = 3
export const HIT_WIDTH_FRACTION = 0.12
export const CAPTURE_PERCENTILE = 0.8

export const DEFAULT_RECORDS_DIR = new URL('../../test-data/records/', import.meta.url)
export const DEFAULT_SCREENS_DIR = new URL('../../test-data/screens/', import.meta.url)

export const HOLDOUT_SCREEN_IDS = [
  'holdout-01-shop',
  'holdout-02-delivery-mobile',
  'holdout-03-news',
] as const

const HOLDOUT_SCREEN_SET: ReadonlySet<string> = new Set<string>(HOLDOUT_SCREEN_IDS)

export type SplitKind = 'tuning' | 'holdout'

export interface TrackARecord {
  clickX: number
  clickY: number
  imageId: string
  fileName: string
  arrayIndex: number
  sourceLabel: string
}

export interface RenderedScreen {
  imageId: string
  width: number
  height: number
  img: EngineImage
}

export type ScreenCache = Map<string, RenderedScreen>

export interface RecordOutcome {
  top3Hit: boolean
  capture: boolean
  nearestTop3WidthFraction: number | null
}

export interface ScoreAggregate {
  hits: number
  caps: number
  n: number
}

export interface ScoringConfig {
  topK?: number
  hitWidthFraction?: number
  capturePercentile?: number
}

export interface RenderScreenOptions {
  cache?: ScreenCache
  screensDir?: URL
  analysisBoxPx?: number
}

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function isHoldoutScreen(imageId: string): boolean {
  return HOLDOUT_SCREEN_SET.has(imageId)
}

export function createScreenCache(): ScreenCache {
  return new Map<string, RenderedScreen>()
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseRecordItem(
  raw: unknown,
  fileName: string,
  arrayIndex: number,
  sourceLabel: string,
): TrackARecord {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid record in ${sourceLabel}: expected JSON object`)
  }
  const { clickX, clickY, imageId } = raw
  if (
    typeof imageId !== 'string' ||
    imageId.trim().length === 0 ||
    imageId !== imageId.trim() ||
    imageId.includes('/') ||
    imageId.includes('\\') ||
    imageId.includes('..')
  ) {
    throw new Error(`Invalid imageId in ${sourceLabel}`)
  }
  if (typeof clickX !== 'number' || !Number.isFinite(clickX) || clickX < 0) {
    throw new Error(`Invalid clickX in ${sourceLabel}`)
  }
  if (typeof clickY !== 'number' || !Number.isFinite(clickY) || clickY < 0) {
    throw new Error(`Invalid clickY in ${sourceLabel}`)
  }
  return {
    clickX,
    clickY,
    imageId,
    fileName,
    arrayIndex,
    sourceLabel,
  }
}

export function loadRecords(recordsDir: URL = DEFAULT_RECORDS_DIR): TrackARecord[] {
  let entries: string[]
  try {
    entries = readdirSync(recordsDir)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Unable to read records directory: ${detail}`)
  }

  const files = entries.filter((f) => /^t1-.*\.json$/.test(f)).sort(compareCodeUnits)
  if (files.length === 0) {
    throw new Error('No Track A record fixtures matching t1-*.json found')
  }

  const out: TrackARecord[] = []
  for (const fileName of files) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(new URL(fileName, recordsDir), 'utf8'))
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error(`Failed to parse record fixture ${fileName}: ${detail}`)
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        throw new Error(`Record fixture ${fileName} contains an empty array`)
      }
      for (let i = 0; i < parsed.length; i++) {
        out.push(parseRecordItem(parsed[i], fileName, i, `${fileName}[${i}]`))
      }
    } else if (isPlainObject(parsed)) {
      out.push(parseRecordItem(parsed, fileName, 0, fileName))
    } else {
      throw new Error(`Record fixture ${fileName} must be a JSON object or array`)
    }
  }

  return out
}

export async function renderScreen(
  imageId: string,
  options: RenderScreenOptions = {},
): Promise<RenderedScreen> {
  if (typeof imageId !== 'string' || imageId.trim().length === 0) {
    throw new Error('renderScreen requires a non-empty imageId')
  }
  const cache = options.cache
  if (cache?.has(imageId)) {
    return cache.get(imageId)!
  }

  const screensDir = options.screensDir ?? DEFAULT_SCREENS_DIR
  const boxPx = options.analysisBoxPx ?? ANALYSIS_BOX_PX
  if (!Number.isInteger(boxPx) || boxPx <= 0) {
    throw new Error(`Invalid analysisBoxPx: ${String(boxPx)}`)
  }

  let full: { width: number; height: number; data: Uint8ClampedArray }
  if (PRESETS.some((p) => p.id === imageId)) {
    const preset = getPreset(imageId)
    const canvas = createCanvas(preset.width, preset.height)
    const ctx = canvas.getContext('2d')
    drawPreset(ctx as never, preset.id)
    const d = ctx.getImageData(0, 0, preset.width, preset.height)
    full = { width: preset.width, height: preset.height, data: new Uint8ClampedArray(d.data) }
  } else {
    let image: Awaited<ReturnType<typeof loadImage>>
    try {
      image = await loadImage(new URL(`${imageId}.png`, screensDir))
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error(`Missing or unreadable screen fixture for "${imageId}": ${detail}`)
    }
    const canvas = createCanvas(image.width, image.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const d = ctx.getImageData(0, 0, image.width, image.height)
    full = { width: image.width, height: image.height, data: new Uint8ClampedArray(d.data) }
  }

  if (
    !Number.isInteger(full.width) ||
    full.width <= 0 ||
    !Number.isInteger(full.height) ||
    full.height <= 0
  ) {
    throw new Error(`Invalid rendered screen dimensions for "${imageId}"`)
  }

  const size = analysisSize(full.width, full.height, boxPx)
  const src = createCanvas(full.width, full.height)
  const sctx = src.getContext('2d')
  const sd = sctx.createImageData(full.width, full.height)
  sd.data.set(full.data)
  sctx.putImageData(sd, 0, 0)

  const small = createCanvas(size.width, size.height)
  const smctx = small.getContext('2d')
  smctx.drawImage(src, 0, 0, size.width, size.height)
  const d = smctx.getImageData(0, 0, size.width, size.height)

  const out: RenderedScreen = {
    imageId,
    width: full.width,
    height: full.height,
    img: {
      width: size.width,
      height: size.height,
      data: new Uint8ClampedArray(d.data),
    },
  }
  cache?.set(imageId, out)
  return out
}

export function evaluateScreenSet(
  screens: Iterable<RenderedScreen>,
  params?: Partial<SaliencyParams>,
): Map<string, SaliencyResult> {
  if (params) {
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val))) {
        throw new Error(`Non-finite saliency parameter "${key}"`)
      }
    }
  }
  const results = new Map<string, SaliencyResult>()
  for (const screen of screens) {
    results.set(screen.imageId, computeSaliency(screen.img, { params }))
  }
  return results
}

function validateSaliencyResult(result: SaliencyResult, label: string): void {
  if (
    !Number.isInteger(result.mapWidth) ||
    result.mapWidth <= 0 ||
    !Number.isInteger(result.mapHeight) ||
    result.mapHeight <= 0
  ) {
    throw new Error(`Invalid saliency map dimensions for ${label}`)
  }
  if (result.heatmap.length !== result.mapWidth * result.mapHeight || result.heatmap.length === 0) {
    throw new Error(`Mismatched heatmap length for ${label}`)
  }
  for (let i = 0; i < result.heatmap.length; i++) {
    if (!Number.isFinite(result.heatmap[i])) {
      throw new Error(`Non-finite heatmap value at index ${i} for ${label}`)
    }
  }
  for (const f of result.fixations) {
    if (
      !Number.isFinite(f.x) ||
      !Number.isFinite(f.y) ||
      !Number.isFinite(f.value) ||
      f.x < 0 ||
      f.x > 1 ||
      f.y < 0 ||
      f.y > 1
    ) {
      throw new Error(`Invalid fixation coordinates or value for ${label}`)
    }
  }
}

export function scoreRecord(
  rec: Pick<TrackARecord, 'clickX' | 'clickY' | 'imageId'> & { sourceLabel?: string },
  screen: Pick<RenderedScreen, 'imageId' | 'width' | 'height'>,
  result: SaliencyResult,
  config: ScoringConfig = {},
): RecordOutcome {
  const label = rec.sourceLabel ?? rec.imageId
  const topK = config.topK ?? TOP_K
  const hitWidthFraction = config.hitWidthFraction ?? HIT_WIDTH_FRACTION
  const capturePercentile = config.capturePercentile ?? CAPTURE_PERCENTILE

  if (!Number.isInteger(topK) || topK <= 0) {
    throw new Error(`Invalid topK: ${String(topK)}`)
  }
  if (!Number.isFinite(hitWidthFraction) || hitWidthFraction < 0) {
    throw new Error(`Invalid hitWidthFraction: ${String(hitWidthFraction)}`)
  }
  if (!Number.isFinite(capturePercentile) || capturePercentile < 0 || capturePercentile >= 1) {
    throw new Error(`Invalid capturePercentile: ${String(capturePercentile)}`)
  }
  if (rec.imageId !== screen.imageId) {
    throw new Error(`Mismatched screen "${screen.imageId}" while scoring ${label}`)
  }
  if (
    !Number.isFinite(screen.width) ||
    screen.width <= 0 ||
    !Number.isFinite(screen.height) ||
    screen.height <= 0
  ) {
    throw new Error(`Invalid screen dimensions for ${label}`)
  }
  if (
    typeof rec.clickX !== 'number' ||
    !Number.isFinite(rec.clickX) ||
    rec.clickX < 0 ||
    rec.clickX > screen.width ||
    typeof rec.clickY !== 'number' ||
    !Number.isFinite(rec.clickY) ||
    rec.clickY < 0 ||
    rec.clickY > screen.height
  ) {
    throw new Error(
      `Out-of-bounds or non-finite click (${String(rec.clickX)}, ${String(rec.clickY)}) on ${screen.width}x${screen.height} for ${label}`,
    )
  }

  validateSaliencyResult(result, label)

  const nx = rec.clickX / screen.width
  const ny = rec.clickY / screen.height
  const topFixations = result.fixations.slice(0, topK)

  let minD = Infinity
  for (const f of topFixations) {
    const dist =
      Math.hypot((nx - f.x) * screen.width, (ny - f.y) * screen.height) / screen.width
    if (!Number.isFinite(dist)) {
      throw new Error(`Non-finite fixation distance for ${label}`)
    }
    minD = Math.min(minD, dist)
  }

  const nearestTop3WidthFraction = topFixations.length > 0 ? minD : null
  if (nearestTop3WidthFraction !== null && !Number.isFinite(nearestTop3WidthFraction)) {
    throw new Error(`Non-finite nearestTop3WidthFraction for ${label}`)
  }
  const top3Hit =
    nearestTop3WidthFraction !== null && nearestTop3WidthFraction <= hitWidthFraction

  const sorted = [...result.heatmap].sort((a, b) => a - b)
  const p80 = sorted[Math.floor(sorted.length * capturePercentile)]
  if (!Number.isFinite(p80)) {
    throw new Error(`Non-finite capture threshold for ${label}`)
  }
  const mx = Math.min(result.mapWidth - 1, Math.floor(nx * result.mapWidth))
  const my = Math.min(result.mapHeight - 1, Math.floor(ny * result.mapHeight))
  const clickedVal = result.heatmap[my * result.mapWidth + mx]
  if (!Number.isFinite(clickedVal)) {
    throw new Error(`Non-finite clicked saliency score for ${label}`)
  }
  const capture = clickedVal >= p80

  return {
    top3Hit,
    capture,
    nearestTop3WidthFraction,
  }
}

export function scoreRecords(
  recs: readonly TrackARecord[],
  screens: ReadonlyMap<string, RenderedScreen>,
  results: ReadonlyMap<string, SaliencyResult>,
  config: ScoringConfig = {},
): RecordOutcome[] {
  const outcomes: RecordOutcome[] = []
  for (const rec of recs) {
    const screen = screens.get(rec.imageId)
    if (!screen) {
      throw new Error(`Missing rendered screen "${rec.imageId}" for ${rec.sourceLabel}`)
    }
    const result = results.get(rec.imageId)
    if (!result) {
      throw new Error(`Missing saliency result "${rec.imageId}" for ${rec.sourceLabel}`)
    }
    outcomes.push(scoreRecord(rec, screen, result, config))
  }
  return outcomes
}

export function aggregateOutcomes(outcomes: readonly RecordOutcome[]): ScoreAggregate {
  let hits = 0
  let caps = 0
  for (const outcome of outcomes) {
    if (outcome.top3Hit) hits++
    if (outcome.capture) caps++
  }
  return {
    hits,
    caps,
    n: outcomes.length,
  }
}
