/**
 * Deterministic Track A baseline benchmark CLI for BlinkLab v1 and v2.
 *
 * Evaluates all Track A first-click fixtures sequentially with frozen explicit
 * 7-parameter snapshots for v1 and v2, computes historical tuning/holdout/all
 * rates plus descriptive 16-fold fixed-parameter replay and Wilson 95% CIs,
 * and writes deterministic JSON via an atomic sibling temp-file rename.
 *
 * Run from blinklab/source:
 *   node scripts/benchmark.ts
 *   node scripts/benchmark.ts --out <path>
 */
import { mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SaliencyParams } from '../src/engine/saliency.ts'
import {
  ANALYSIS_BOX_PX,
  CAPTURE_PERCENTILE,
  compareCodeUnits,
  createScreenCache,
  DEFAULT_RECORDS_DIR,
  DEFAULT_SCREENS_DIR,
  evaluateScreenSet,
  HIT_WIDTH_FRACTION,
  HOLDOUT_SCREEN_IDS,
  isHoldoutScreen,
  loadRecords,
  type RecordOutcome,
  renderScreen,
  scoreRecord,
  type SplitKind,
  TOP_K,
} from './record-eval.ts'

export const SCHEMA_VERSION = 1
export const BASELINE_COMMIT = 'f21b9c2d27a99b717aeadd06c9e329912b9aca09'
export const CONFIDENCE_LEVEL = 0.95
export const WILSON_Z_95 = 1.959963984540054

const DEFAULT_OUT_URL = new URL('../benchmark/baseline-v1-v2.json', import.meta.url)

/** Kickoff v2 snapshot (explicit seven parameters in fixed schema order). */
export const V2_SNAPSHOT_PARAMS: SaliencyParams = {
  contrast: 1,
  color: 0.75,
  edge: 0.8,
  text: 0.7,
  center: 0.32,
  smooth: 2,
  iorRadius: 0.22,
}

/** Kickoff v1 snapshot (identical to v2 except iorRadius = 0.13). */
export const V1_SNAPSHOT_PARAMS: SaliencyParams = {
  contrast: V2_SNAPSHOT_PARAMS.contrast,
  color: V2_SNAPSHOT_PARAMS.color,
  edge: V2_SNAPSHOT_PARAMS.edge,
  text: V2_SNAPSHOT_PARAMS.text,
  center: V2_SNAPSHOT_PARAMS.center,
  smooth: V2_SNAPSHOT_PARAMS.smooth,
  iorRadius: 0.13,
}

export interface Rate {
  successes: number
  n: number
  rate: number
  ci95: {
    low: number
    high: number
  }
}

export interface ModelRates {
  v1: {
    top3Hit: Rate
    capture: Rate
  }
  v2: {
    top3Hit: Rate
    capture: Rate
  }
}

export interface BenchmarkRecordRow {
  recordId: string
  screenId: string
  split: SplitKind
  v1: RecordOutcome
  v2: RecordOutcome
  failureNote: string | null
}

export interface BaselineBenchmarkDocument {
  schemaVersion: number
  baselineCommit: string
  dataset: {
    track: 'A'
    records: number
    screens: number
    holdoutScreenIds: string[]
  }
  scoring: {
    analysisBoxPx: number
    topK: number
    hitWidthFraction: number
    capturePercentile: number
    ciMethod: 'wilson'
    confidenceLevel: number
  }
  models: {
    v1: SaliencyParams
    v2: SaliencyParams
  }
  historical: {
    tuning: ModelRates
    holdout: ModelRates
    all: ModelRates
  }
  loocv: {
    method: 'fixed-parameter-replay'
    fitsPerFold: number
    folds: { testRecordId: string }[]
    metrics: ModelRates
  }
  records: BenchmarkRecordRow[]
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

function cloneParams(params: SaliencyParams): SaliencyParams {
  const out: SaliencyParams = {
    contrast: params.contrast,
    color: params.color,
    edge: params.edge,
    text: params.text,
    center: params.center,
    smooth: params.smooth,
    iorRadius: params.iorRadius,
  }
  for (const [key, val] of Object.entries(out)) {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Invalid model parameter "${key}"`)
    }
  }
  return out
}

export function computeWilsonRate(successes: number, n: number): Rate {
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Split sample size must be a positive integer (got n=${String(n)})`)
  }
  if (!Number.isInteger(successes) || successes < 0 || successes > n) {
    throw new Error(`Invalid successes=${String(successes)} for n=${String(n)}`)
  }
  const p = successes / n
  const z = WILSON_Z_95
  const z2 = z * z
  const d = 1 + z2 / n
  const center = (p + z2 / (2 * n)) / d
  const halfWidth = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d
  const low = clamp01(center - halfWidth)
  const high = clamp01(center + halfWidth)
  if (!Number.isFinite(p) || !Number.isFinite(low) || !Number.isFinite(high) || low > high) {
    throw new Error('Non-finite or inverted Wilson confidence interval')
  }
  return {
    successes,
    n,
    rate: p,
    ci95: {
      low,
      high,
    },
  }
}

function computeModelRates(rows: readonly BenchmarkRecordRow[]): ModelRates {
  const n = rows.length
  if (n <= 0) {
    throw new Error('Zero-sized split encountered in baseline benchmark')
  }
  let v1Hits = 0
  let v1Caps = 0
  let v2Hits = 0
  let v2Caps = 0
  for (const row of rows) {
    if (row.v1.top3Hit) v1Hits++
    if (row.v1.capture) v1Caps++
    if (row.v2.top3Hit) v2Hits++
    if (row.v2.capture) v2Caps++
  }
  return {
    v1: {
      top3Hit: computeWilsonRate(v1Hits, n),
      capture: computeWilsonRate(v1Caps, n),
    },
    v2: {
      top3Hit: computeWilsonRate(v2Hits, n),
      capture: computeWilsonRate(v2Caps, n),
    },
  }
}

function cloneOutcome(outcome: RecordOutcome): RecordOutcome {
  return {
    top3Hit: outcome.top3Hit,
    capture: outcome.capture,
    nearestTop3WidthFraction: outcome.nearestTop3WidthFraction,
  }
}

function assertAllNumbersFinite(value: unknown, pathLabel = 'root'): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite numeric value at ${pathLabel}`)
    }
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertAllNumbersFinite(value[i], `${pathLabel}[${i}]`)
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertAllNumbersFinite(v, `${pathLabel}.${k}`)
    }
  }
}

function assertRatesEqual(a: Rate, b: Rate, label: string): void {
  if (
    a.successes !== b.successes ||
    a.n !== b.n ||
    a.rate !== b.rate ||
    a.ci95.low !== b.ci95.low ||
    a.ci95.high !== b.ci95.high
  ) {
    throw new Error(`Replay/full parity mismatch for ${label}`)
  }
}

function validateBenchmarkDocument(doc: BaselineBenchmarkDocument): void {
  assertAllNumbersFinite(doc)

  if (doc.records.length === 0 || doc.dataset.records !== doc.records.length) {
    throw new Error('Record count mismatch in benchmark document')
  }
  const recordIds = new Set(doc.records.map((r) => r.recordId))
  if (recordIds.size !== doc.records.length) {
    throw new Error('Duplicate recordId detected in benchmark document')
  }
  const foldIds = new Set(doc.loocv.folds.map((f) => f.testRecordId))
  if (doc.loocv.folds.length !== doc.records.length || foldIds.size !== doc.records.length) {
    throw new Error('Fold count or unique testRecordId mismatch in benchmark document')
  }
  for (const r of doc.records) {
    if (!foldIds.has(r.recordId)) {
      throw new Error(`Missing fold for recordId "${r.recordId}"`)
    }
  }
  const screenIds = new Set(doc.records.map((r) => r.screenId))
  if (screenIds.size === 0 || doc.dataset.screens !== screenIds.size) {
    throw new Error('Screen count mismatch in benchmark document')
  }

  for (const model of ['v1', 'v2'] as const) {
    for (const metric of ['top3Hit', 'capture'] as const) {
      const t = doc.historical.tuning[model][metric]
      const h = doc.historical.holdout[model][metric]
      const all = doc.historical.all[model][metric]
      const replay = doc.loocv.metrics[model][metric]
      if (t.n + h.n !== all.n || t.successes + h.successes !== all.successes) {
        throw new Error(`Split/all aggregate mismatch for ${model}.${metric}`)
      }
      assertRatesEqual(replay, all, `${model}.${metric}`)
    }
  }
}

export async function buildBaselineBenchmark(
  options: { recordsDir?: URL; screensDir?: URL } = {},
): Promise<BaselineBenchmarkDocument> {
  const recordsDir = options.recordsDir ?? DEFAULT_RECORDS_DIR
  const screensDir = options.screensDir ?? DEFAULT_SCREENS_DIR
  const rawRecords = loadRecords(recordsDir)

  const uniqueScreenIds = [...new Set(rawRecords.map((r) => r.imageId))].sort(compareCodeUnits)
  if (uniqueScreenIds.length === 0) {
    throw new Error('No screens referenced by Track A records')
  }

  const cache = createScreenCache()
  for (const screenId of uniqueScreenIds) {
    await renderScreen(screenId, {
      cache,
      screensDir,
      analysisBoxPx: ANALYSIS_BOX_PX,
    })
  }
  const orderedScreens = uniqueScreenIds.map((id) => cache.get(id)!)

  const v1Params = cloneParams(V1_SNAPSHOT_PARAMS)
  const v2Params = cloneParams(V2_SNAPSHOT_PARAMS)

  const v1ScreenResults = evaluateScreenSet(orderedScreens, v1Params)
  const v2ScreenResults = evaluateScreenSet(orderedScreens, v2Params)

  const scoringConfig = {
    topK: TOP_K,
    hitWidthFraction: HIT_WIDTH_FRACTION,
    capturePercentile: CAPTURE_PERCENTILE,
  }

  const rows: BenchmarkRecordRow[] = []
  const rowById = new Map<string, BenchmarkRecordRow>()

  for (let i = 0; i < rawRecords.length; i++) {
    const rec = rawRecords[i]
    const screen = cache.get(rec.imageId)
    const v1Result = v1ScreenResults.get(rec.imageId)
    const v2Result = v2ScreenResults.get(rec.imageId)
    if (!screen || !v1Result || !v2Result) {
      throw new Error(`Missing cached evaluation for screen "${rec.imageId}"`)
    }

    const recordId = `ta-${String(i + 1).padStart(2, '0')}`
    const split: SplitKind = isHoldoutScreen(rec.imageId) ? 'holdout' : 'tuning'
    const v1Outcome = scoreRecord(rec, screen, v1Result, scoringConfig)
    const v2Outcome = scoreRecord(rec, screen, v2Result, scoringConfig)

    const row: BenchmarkRecordRow = {
      recordId,
      screenId: rec.imageId,
      split,
      v1: cloneOutcome(v1Outcome),
      v2: cloneOutcome(v2Outcome),
      failureNote: null,
    }
    rows.push(row)
    rowById.set(recordId, row)
  }

  const tuningRows = rows.filter((r) => r.split === 'tuning')
  const holdoutRows = rows.filter((r) => r.split === 'holdout')
  const holdoutScreenIds = [...HOLDOUT_SCREEN_IDS].sort(compareCodeUnits)

  for (const holdoutId of holdoutScreenIds) {
    if (!cache.has(holdoutId)) {
      throw new Error(`Expected historical holdout screen "${holdoutId}" missing from dataset`)
    }
  }

  const folds = rows.map((r) => ({ testRecordId: r.recordId }))
  const foldRows = folds.map((fold) => {
    const row = rowById.get(fold.testRecordId)
    if (!row) {
      throw new Error(`Fold references unknown testRecordId "${fold.testRecordId}"`)
    }
    return row
  })

  const doc: BaselineBenchmarkDocument = {
    schemaVersion: SCHEMA_VERSION,
    baselineCommit: BASELINE_COMMIT,
    dataset: {
      track: 'A',
      records: rows.length,
      screens: uniqueScreenIds.length,
      holdoutScreenIds,
    },
    scoring: {
      analysisBoxPx: ANALYSIS_BOX_PX,
      topK: TOP_K,
      hitWidthFraction: HIT_WIDTH_FRACTION,
      capturePercentile: CAPTURE_PERCENTILE,
      ciMethod: 'wilson',
      confidenceLevel: CONFIDENCE_LEVEL,
    },
    models: {
      v1: v1Params,
      v2: v2Params,
    },
    historical: {
      tuning: computeModelRates(tuningRows),
      holdout: computeModelRates(holdoutRows),
      all: computeModelRates(rows),
    },
    loocv: {
      method: 'fixed-parameter-replay',
      fitsPerFold: 0,
      folds,
      metrics: computeModelRates(foldRows),
    },
    records: rows,
  }

  validateBenchmarkDocument(doc)
  return doc
}

function parseCliArgs(argv: readonly string[]): { outPath: string } {
  let outArg: string | null = null

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out') {
      if (outArg !== null) {
        throw new Error('Duplicate --out option')
      }
      const next = argv[i + 1]
      if (next === undefined || next.trim().length === 0) {
        throw new Error('Missing output file path after --out')
      }
      outArg = next
      i++
    } else if (arg.startsWith('--out=')) {
      if (outArg !== null) {
        throw new Error('Duplicate --out option')
      }
      const value = arg.slice('--out='.length)
      if (value.trim().length === 0) {
        throw new Error('Empty output file path in --out=<path>')
      }
      outArg = value
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  const outPath =
    outArg !== null ? resolve(process.cwd(), outArg) : fileURLToPath(DEFAULT_OUT_URL)
  return { outPath }
}

function writeJsonAtomic(outPath: string, payload: BaselineBenchmarkDocument): void {
  const dir = dirname(outPath)
  mkdirSync(dir, { recursive: true })
  const serialized = JSON.stringify(payload, null, 2) + '\n'
  const tmpPath = join(dir, `.${basename(outPath)}.tmp-${process.pid}`)
  try {
    writeFileSync(tmpPath, serialized, 'utf8')
    renameSync(tmpPath, outPath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp file on write/rename error
    }
    throw err
  }
}

async function main(): Promise<void> {
  const { outPath } = parseCliArgs(process.argv.slice(2))
  const doc = await buildBaselineBenchmark()
  writeJsonAtomic(outPath, doc)
}

function isDirectCliRun(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url)
  }
}

if (isDirectCliRun()) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`benchmark error: ${message}`)
    process.exit(1)
  })
}
