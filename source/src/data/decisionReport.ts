/**
 * BlinkLab auditable Decision Report (schema v1).
 *
 * Pure TypeScript with zero top-level DOM dependencies so identical validation,
 * Web Crypto SHA-256 input digesting, deterministic replay verification,
 * Markdown serialization, and 1200x675 Canvas 2D summary-card drawing run in
 * the browser UI and in Node verification gates.
 */

import { ANALYSIS_BOX, analysisSize } from '../engine/analysis'
import {
  buildComparisonMetrics,
  checkFramingAlignment,
  comparisonFactors,
  parseThiefLabel,
  thiefGridCoord,
  thiefRectToCell,
  type ComparisonMetrics,
  type ComparisonMode,
  type ComparisonViewMode,
  type FixationRank,
} from '../engine/comparison'
import type {
  EngineImage,
  FactorVector,
  Fixation,
  NormRect,
  Patch,
  PatchKind,
  SaliencyParams,
  SaliencyResult,
  ThiefInfo,
} from '../engine/saliency'
import { runAnalyzeRequest, type AnalyzeRequest, type AnalyzeResponse } from '../engine/worker'
import { PRESETS } from '../presets/presets'
import {
  evaluateVerificationPreset,
  getVerificationPreset,
  matchesVerificationPreset,
  verificationRois,
} from '../presets/verificationPresets'
import {
  calibrationDecision,
  evidenceSources,
  fixedReplay,
  groupedLoocv,
  replayDataset,
  studyModels,
  trackBHumanLabels,
  trackBResults,
} from './iterationEvidence'

export const DECISION_REPORT_KIND = 'blinklab-decision-report' as const
export const DECISION_REPORT_SCHEMA_VERSION = 1 as const
export const DECISION_REPORT_METRICS_VERSION = 1 as const
export const ENGINE_REVISION = 'blinklab-saliency-256-r1' as const
export const DECISION_REPORT_MAX_BYTES = 256 * 1024
export const DECISION_REPORT_MAX_PATCHES = 128
export const DECISION_REPORT_MAX_FIXATIONS = 3
export const REPLAY_FLOAT_TOLERANCE = 1e-6
export const SUMMARY_CARD_WIDTH = 1200
export const SUMMARY_CARD_HEIGHT = 675

export type ApprovedModelId = 'v2' | 'v3'
export type ReportPaletteId = 'cividis' | 'original'
export type SideInputSource = 'legacy-preset' | 'verification-image' | 'local-upload'
export type FixtureCheckOp = '<=' | '>=' | '='

export const KNOWN_ENGINE_REVISIONS: ReadonlySet<string> = new Set([ENGINE_REVISION])

export const APPROVED_MODELS: Readonly<Partial<Record<ApprovedModelId, Readonly<SaliencyParams>>>> = {
  v2: studyModels.v2,
}

export const LEGACY_PRESET_IDS: ReadonlySet<string> = new Set(PRESETS.map((p) => p.id))

const TRACK_B_PAIR_NUMBERS = [
  '01',
  '02',
  '03',
  '04',
  '05',
  '06',
  '07',
  '08',
  '09',
  '10',
  '11',
  '12',
  '13',
  '14',
] as const

export const VERIFICATION_FIXTURE_IDS: ReadonlySet<string> = new Set(
  TRACK_B_PAIR_NUMBERS.map((n) => `TB-${n}`),
)

export const VERIFICATION_IMAGE_IDS: ReadonlySet<string> = new Set([
  ...TRACK_B_PAIR_NUMBERS.flatMap((n) => [`tb-${n}-a`, `tb-${n}-b`]),
  'tune-01-course',
  'holdout-01-shop',
  'holdout-02-delivery-mobile',
  'holdout-03-news',
])

export type { FactorVector } from '../engine/saliency'

export interface SideFactors {
  cta: FactorVector | null
  fixedThiefCell: FactorVector | null
}

export interface SideInput {
  source: SideInputSource
  assetId: string | null
  displaySize: [number, number]
  mapSize: [number, number]
  analysisInputDigest: string
  cta: NormRect | null
}

export interface ReportPatchItem {
  kind: PatchKind
  rect: NormRect
}

export interface SideResult {
  share: number | null
  pixelShare: number | null
  rank: FixationRank | null
  mapSize: [number, number]
  fixations: Fixation[]
  thief: ThiefInfo | null
  factors: SideFactors
}

export interface DecisionReportDelta {
  sharePp: number | null
  pixelSharePp: number | null
  rankSteps: number | null
  fixedThiefCellPp: number | null
}

export interface ReportFixedThiefCell {
  rect: NormRect
  beforeShare: number
  afterShare: number
}

export interface FixtureCheckItem {
  id: string
  actual: number
  op: FixtureCheckOp
  threshold: number
  pass: boolean
}

export interface DecisionReportEngineV1 {
  revision: string
  modelId: ApprovedModelId
  params: SaliencyParams
  beforeModelId?: 'v1'
  beforeParams?: SaliencyParams
  analysisBox: 256
  metricsVersion: 1
}

export interface DecisionReportComparisonV1 {
  mode: ComparisonMode
  fixtureId: string | null
  before: SideInput
  after: SideInput
  patches: ReportPatchItem[]
  stress: 'glare' | null
  aligned: boolean
}

export interface DecisionReportViewV1 {
  palette: ReportPaletteId
  opacity: number
  mode: ComparisonViewMode
  curtainPosition: number
  showFixations: [boolean, boolean, boolean]
}

export interface DecisionReportResultsV1 {
  before: SideResult
  after: SideResult
  delta: DecisionReportDelta
  fixedThiefCell: ReportFixedThiefCell | null
}

export interface DecisionReportV1 {
  kind: typeof DECISION_REPORT_KIND
  schemaVersion: typeof DECISION_REPORT_SCHEMA_VERSION
  engine: DecisionReportEngineV1
  comparison: DecisionReportComparisonV1
  view: DecisionReportViewV1
  results: DecisionReportResultsV1
  fixtureChecks: FixtureCheckItem[] | null
}

export interface AccessibilityFinding {
  id: string
  source: string
  severity: 'critical' | 'serious' | 'moderate' | 'minor' | 'pass'
  summary: string
}

export type DecisionReportErrorCode =
  | 'empty_payload'
  | 'payload_too_large'
  | 'invalid_json'
  | 'invalid_root'
  | 'invalid_kind'
  | 'unsupported_schema_version'
  | 'unknown_engine_revision'
  | 'unsupported_model'
  | 'unapproved_params'
  | 'invalid_engine'
  | 'invalid_comparison'
  | 'unknown_fixture_id'
  | 'unknown_asset_id'
  | 'invalid_asset_id'
  | 'invalid_dimensions'
  | 'invalid_digest'
  | 'invalid_rect'
  | 'too_many_patches'
  | 'invalid_patches'
  | 'misaligned_view_mode'
  | 'invalid_view'
  | 'invalid_results'
  | 'invalid_fixture_checks'
  | 'digest_mismatch'
  | 'replay_mismatch'

export type ValidationResult =
  | { ok: true; report: DecisionReportV1 }
  | { ok: false; code: DecisionReportErrorCode; message: string }

export type ReplayVerificationResult =
  | {
      ok: true
      beforeDigest: string
      afterDigest: string
      response: AnalyzeResponse
      metrics: ComparisonMetrics
      replayedReport: DecisionReportV1
      maxAbsNumericDiff: number
    }
  | {
      ok: false
      code: DecisionReportErrorCode
      message: string
    }

export interface MissingUploadDigestSlot {
  digest: string
  sides: ('before' | 'after')[]
  expectedDisplaySizes: [number, number][]
  expectedMapSize: [number, number]
}

/* ------------------------------------------------------------------ *
 * Numeric & crypto helpers
 * ------------------------------------------------------------------ */

const DIGEST_HEX_RE = /^[0-9a-f]{64}$/
const MAX_DISPLAY_DIM = 16384
const RECT_BOUND_EPS = 1e-6

function cleanZero(n: number): number {
  return Object.is(n, -0) ? 0 : n
}

function cleanNullable(n: number | null): number | null {
  return n === null ? null : cleanZero(n)
}

function cleanRect(rect: NormRect): NormRect {
  return {
    x: cleanZero(rect.x),
    y: cleanZero(rect.y),
    w: cleanZero(rect.w),
    h: cleanZero(rect.h),
  }
}

function cleanParams(params: Readonly<SaliencyParams>): SaliencyParams {
  return {
    contrast: cleanZero(params.contrast),
    color: cleanZero(params.color),
    edge: cleanZero(params.edge),
    text: cleanZero(params.text),
    center: cleanZero(params.center),
    smooth: cleanZero(params.smooth),
    iorRadius: cleanZero(params.iorRadius),
  }
}

function cleanFactorVector(vec: FactorVector | null | undefined): FactorVector | null {
  if (!vec) return null
  return {
    contrast: cleanZero(vec.contrast),
    color: cleanZero(vec.color),
    edge: cleanZero(vec.edge),
    text: cleanZero(vec.text),
    center: cleanZero(vec.center),
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

/**
 * Compute Web Crypto SHA-256 over big-endian uint32 width, big-endian uint32
 * height, and row-major working-size RGBA bytes (prior to stress and patches).
 */
export async function computeAnalysisInputDigest(image: {
  width: number
  height: number
  data: Uint8Array | Uint8ClampedArray
}): Promise<string> {
  const { width, height, data } = image
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.byteLength !== width * height * 4
  ) {
    throw new Error(
      `BlinkLab: invalid working RGBA buffer for SHA-256 digest (${width}x${height}, ${data.byteLength} bytes)`,
    )
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error('BlinkLab: Web Crypto subtle.digest is unavailable in this environment')
  }
  const payload = new Uint8Array(8 + data.byteLength)
  const view = new DataView(payload.buffer)
  view.setUint32(0, width >>> 0, false)
  view.setUint32(4, height >>> 0, false)
  payload.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 8)
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', payload)
  return bytesToHex(new Uint8Array(hashBuffer))
}

/* ------------------------------------------------------------------ *
 * Source mapping & report construction
 * ------------------------------------------------------------------ */

export interface BuildReportImageMeta {
  id: string
  source: 'preset' | 'bundled' | 'upload'
  width: number
  height: number
}

export interface BuildDecisionReportInput {
  mode: ComparisonMode
  fixtureId?: string | null
  modelId?: ApprovedModelId
  beforeImage: BuildReportImageMeta
  afterImage: BuildReportImageMeta
  beforeAnalysisDigest: string
  afterAnalysisDigest: string
  beforeCta: NormRect | null
  afterCta: NormRect | null
  patches: readonly Pick<Patch, 'kind' | 'rect'>[]
  stress: 'glare' | null
  aligned: boolean
  sameFramingConfirmed?: boolean
  autoAlignedPair?: boolean
  view: {
    palette: ReportPaletteId
    opacity: number
    mode: ComparisonViewMode
    curtainPosition: number
    showFixations: readonly boolean[]
  }
  results: {
    before: SaliencyResult
    after: SaliencyResult
    /** 4x4 thief-grid peak shares; recomputed from the heatmap when absent. */
    beforeThiefGrid?: readonly number[]
    afterThiefGrid?: readonly number[]
  }
  metrics?: ComparisonMetrics
  beforeFactors?: SideFactors | null
  afterFactors?: SideFactors | null
  fixtureChecks?: readonly FixtureCheckItem[] | null
}

export function mapLoadedSourceToSideSource(
  source: 'preset' | 'bundled' | 'upload',
): SideInputSource {
  if (source === 'preset') return 'legacy-preset'
  if (source === 'bundled') return 'verification-image'
  return 'local-upload'
}

function buildSideInput(
  meta: BuildReportImageMeta,
  mapSize: [number, number],
  digest: string,
  cta: NormRect | null,
): SideInput {
  const sideSource = mapLoadedSourceToSideSource(meta.source)
  const assetId = sideSource === 'local-upload' ? null : meta.id
  return {
    source: sideSource,
    assetId,
    displaySize: [meta.width, meta.height],
    mapSize: [mapSize[0], mapSize[1]],
    analysisInputDigest: digest.toLowerCase(),
    cta: cta ? cleanRect(cta) : null,
  }
}

export function buildDecisionReport(input: BuildDecisionReportInput): DecisionReportV1 {
  const modelId: ApprovedModelId = input.modelId ?? 'v2'
  const approvedParams = APPROVED_MODELS[modelId]
  if (!approvedParams) {
    throw new Error(`BlinkLab: unapproved modelId "${modelId}" for Decision Report export`)
  }

  const beforeMapSize: [number, number] = [
    input.results.before.mapWidth,
    input.results.before.mapHeight,
  ]
  const afterMapSize: [number, number] = [
    input.results.after.mapWidth,
    input.results.after.mapHeight,
  ]

  const framing = checkFramingAlignment({
    mode: input.mode,
    beforeDisplaySize: [input.beforeImage.width, input.beforeImage.height],
    afterDisplaySize: [input.afterImage.width, input.afterImage.height],
    beforeMapSize,
    afterMapSize,
    sameFramingConfirmed: input.sameFramingConfirmed ?? input.aligned,
    autoAlignedPair: input.autoAlignedPair,
    analysisBox: ANALYSIS_BOX,
  })

  if (input.aligned && !framing.dimensionsCompatible) {
    throw new Error(
      'BlinkLab: cannot export aligned=true when aspect ratio or 256 px map dimensions differ',
    )
  }
  const effectiveAligned = input.aligned && framing.aligned
  if (!effectiveAligned && input.view.mode !== 'side-by-side') {
    throw new Error(
      `BlinkLab: view.mode "${input.view.mode}" requires framing alignment (aligned === true)`,
    )
  }

  const effectivePatches: ReportPatchItem[] =
    input.mode === 'patches'
      ? input.patches.map((p) => ({ kind: p.kind, rect: cleanRect(p.rect) }))
      : []

  const effectiveAfterImage = input.mode === 'pair' ? input.afterImage : input.beforeImage
  const effectiveAfterDigest =
    input.mode === 'pair' ? input.afterAnalysisDigest : input.beforeAnalysisDigest
  const effectiveAfterCta = input.mode === 'pair' ? input.afterCta : input.beforeCta

  const metrics =
    input.metrics ??
    buildComparisonMetrics({
      before: input.results.before,
      after: input.results.after,
      beforeCta: input.beforeCta,
      afterCta: effectiveAfterCta,
      beforeThiefGrid: input.results.beforeThiefGrid,
      afterThiefGrid: input.results.afterThiefGrid,
      aligned: effectiveAligned,
    })

  const engine: DecisionReportEngineV1 =
    input.mode === 'models'
      ? {
          revision: ENGINE_REVISION,
          modelId,
          params: cleanParams(approvedParams),
          beforeModelId: 'v1',
          beforeParams: cleanParams(studyModels.v1),
          analysisBox: ANALYSIS_BOX,
          metricsVersion: DECISION_REPORT_METRICS_VERSION,
        }
      : {
          revision: ENGINE_REVISION,
          modelId,
          params: cleanParams(approvedParams),
          analysisBox: ANALYSIS_BOX,
          metricsVersion: DECISION_REPORT_METRICS_VERSION,
        }

  const showFix: [boolean, boolean, boolean] = [
    Boolean(input.view.showFixations[0] ?? true),
    Boolean(input.view.showFixations[1] ?? true),
    Boolean(input.view.showFixations[2] ?? true),
  ]

  const cleanFixations = (list: readonly Fixation[]): Fixation[] =>
    list.slice(0, DECISION_REPORT_MAX_FIXATIONS).map((f) => ({
      x: cleanZero(f.x),
      y: cleanZero(f.y),
      value: cleanZero(f.value),
    }))

  const cleanThief = (thief: ThiefInfo | null): ThiefInfo | null =>
    thief
      ? {
          label: thief.label,
          share: cleanZero(thief.share),
          rect: cleanRect(thief.rect),
        }
      : null

  const cellIndex = metrics.fixedThiefCell?.cellIndex
  const beforeFactors = input.beforeFactors ?? comparisonFactors(input.results.before, cellIndex)
  const afterFactors = input.afterFactors ?? comparisonFactors(input.results.after, cellIndex)

  const report: DecisionReportV1 = {
    kind: DECISION_REPORT_KIND,
    schemaVersion: DECISION_REPORT_SCHEMA_VERSION,
    engine,
    comparison: {
      mode: input.mode,
      fixtureId: input.mode === 'pair' ? (input.fixtureId ?? null) : null,
      before: buildSideInput(
        input.beforeImage,
        beforeMapSize,
        input.beforeAnalysisDigest,
        input.beforeCta,
      ),
      after: buildSideInput(
        effectiveAfterImage,
        afterMapSize,
        effectiveAfterDigest,
        effectiveAfterCta,
      ),
      patches: effectivePatches,
      stress: input.stress,
      aligned: effectiveAligned,
    },
    view: {
      palette: input.view.palette,
      opacity: cleanZero(Math.min(1, Math.max(0, input.view.opacity))),
      mode: input.view.mode,
      curtainPosition: cleanZero(Math.min(1, Math.max(0, input.view.curtainPosition))),
      showFixations: showFix,
    },
    results: {
      before: {
        share: cleanNullable(metrics.beforeShare),
        pixelShare: cleanNullable(metrics.beforePixelShare),
        rank: metrics.beforeRank,
        mapSize: beforeMapSize,
        fixations: cleanFixations(input.results.before.fixations),
        thief: cleanThief(input.results.before.thief),
        factors: {
          cta: cleanFactorVector(beforeFactors.cta),
          fixedThiefCell: cleanFactorVector(beforeFactors.fixedThiefCell),
        },
      },
      after: {
        share: cleanNullable(metrics.afterShare),
        pixelShare: cleanNullable(metrics.afterPixelShare),
        rank: metrics.afterRank,
        mapSize: afterMapSize,
        fixations: cleanFixations(input.results.after.fixations),
        thief: cleanThief(input.results.after.thief),
        factors: {
          cta: cleanFactorVector(afterFactors.cta),
          fixedThiefCell: cleanFactorVector(afterFactors.fixedThiefCell),
        },
      },
      delta: {
        sharePp: cleanNullable(metrics.sharePp),
        pixelSharePp: cleanNullable(metrics.pixelSharePp),
        rankSteps: cleanNullable(metrics.rankSteps),
        fixedThiefCellPp: cleanNullable(metrics.fixedThiefCell?.deltaPp ?? null),
      },
      fixedThiefCell: metrics.fixedThiefCell
        ? {
            rect: cleanRect(metrics.fixedThiefCell.rect),
            beforeShare: cleanZero(metrics.fixedThiefCell.beforeShare),
            afterShare: cleanZero(metrics.fixedThiefCell.afterShare),
          }
        : null,
    },
    fixtureChecks: input.fixtureChecks
      ? input.fixtureChecks.map((chk) => ({
          id: chk.id,
          actual: cleanZero(chk.actual),
          op: chk.op,
          threshold: cleanZero(chk.threshold),
          pass: Boolean(chk.pass),
        }))
      : null,
  }

  const check = validateDecisionReportObject(report)
  if (!check.ok) {
    throw new Error(`BlinkLab: constructed Decision Report failed schema check (${check.code}): ${check.message}`)
  }
  return check.report
}

/**
 * Deterministic UTF-8 JSON serialization with fixed 2-space indentation and a
 * single trailing LF (zero timestamps, zero local filenames, zero image bytes).
 */
export function serializeDecisionReportJson(report: DecisionReportV1): string {
  return JSON.stringify(report, (_key, value) =>
    typeof value === 'number' ? cleanZero(value) : value,
  2) + '\n'
}

/**
 * Deterministic, privacy-safe filename stem (never includes local upload names
 * or wall-clock timestamps).
 */
export function buildDecisionReportFilenameStem(report: DecisionReportV1): string {
  const modeSlug = report.comparison.mode
  if (report.comparison.fixtureId) {
    return `blinklab-decision-report-${report.comparison.fixtureId.toLowerCase()}-${report.comparison.before.analysisInputDigest.slice(0, 8)}`
  }
  const beforeTag = report.comparison.before.assetId ?? 'local'
  const afterTag = report.comparison.after.assetId ?? 'local'
  const digestTag =
    report.comparison.before.analysisInputDigest === report.comparison.after.analysisInputDigest
      ? report.comparison.before.analysisInputDigest.slice(0, 8)
      : `${report.comparison.before.analysisInputDigest.slice(0, 6)}-${report.comparison.after.analysisInputDigest.slice(0, 6)}`
  const targetSlug = beforeTag === afterTag ? beforeTag : `${beforeTag}-vs-${afterTag}`
  return `blinklab-decision-report-${modeSlug}-${targetSlug}-${digestTag}`
}

/* ------------------------------------------------------------------ *
 * Strict fail-closed schema v1 parser & validator
 * ------------------------------------------------------------------ */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function hasExactKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(obj)
  if (keys.length !== allowed.length) return false
  const set = new Set(allowed)
  return keys.every((k) => set.has(k))
}

function isFiniteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}

function validateNormRect(raw: unknown): NormRect | null {
  if (!isPlainObject(raw) || !hasExactKeys(raw, ['x', 'y', 'w', 'h'])) return null
  const { x, y, w, h } = raw
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof w !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h)
  ) {
    return null
  }
  if (
    x < -RECT_BOUND_EPS ||
    y < -RECT_BOUND_EPS ||
    w <= 0 ||
    h <= 0 ||
    x > 1 + RECT_BOUND_EPS ||
    y > 1 + RECT_BOUND_EPS ||
    x + w > 1 + RECT_BOUND_EPS ||
    y + h > 1 + RECT_BOUND_EPS
  ) {
    return null
  }
  return cleanRect({ x, y, w, h })
}

function validateSaliencyParams(
  raw: unknown,
  expected: Readonly<SaliencyParams>,
): SaliencyParams | null {
  const keys = ['contrast', 'color', 'edge', 'text', 'center', 'smooth', 'iorRadius'] as const
  if (!isPlainObject(raw) || !hasExactKeys(raw, keys)) return null
  for (const key of keys) {
    const val = raw[key]
    if (typeof val !== 'number' || !Number.isFinite(val)) return null
    if (Math.abs(val - expected[key]) > 1e-9) return null
  }
  return cleanParams(expected)
}

function validateFactorVector(raw: unknown): FactorVector | null {
  const keys = ['contrast', 'color', 'edge', 'text', 'center'] as const
  if (!isPlainObject(raw) || !hasExactKeys(raw, keys)) return null
  for (const key of keys) {
    if (!isFiniteInRange(raw[key], 0, 100)) return null
  }
  return cleanFactorVector(raw as unknown as FactorVector)
}

function validateTuple2Int(
  raw: unknown,
  min: number,
  max: number,
): [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null
  const [a, b] = raw
  if (
    typeof a !== 'number' ||
    typeof b !== 'number' ||
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    a < min ||
    a > max ||
    b < min ||
    b > max
  ) {
    return null
  }
  return [a, b]
}

function validateSideInput(
  raw: unknown,
  sideLabel: 'before' | 'after',
): { ok: true; value: SideInput } | { ok: false; code: DecisionReportErrorCode; message: string } {
  if (
    !isPlainObject(raw) ||
    !hasExactKeys(raw, [
      'source',
      'assetId',
      'displaySize',
      'mapSize',
      'analysisInputDigest',
      'cta',
    ])
  ) {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: `comparison.${sideLabel} must have exact SideInput v1 fields.`,
    }
  }

  const { source, assetId, displaySize, mapSize, analysisInputDigest, cta } = raw
  if (
    source !== 'legacy-preset' &&
    source !== 'verification-image' &&
    source !== 'local-upload'
  ) {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: `comparison.${sideLabel}.source is invalid.`,
    }
  }

  if (source === 'local-upload') {
    if (assetId !== null) {
      return {
        ok: false,
        code: 'invalid_asset_id',
        message: `comparison.${sideLabel}.assetId must be null for local-upload (filenames are prohibited).`,
      }
    }
  } else {
    if (typeof assetId !== 'string' || assetId.length === 0) {
      return {
        ok: false,
        code: 'unknown_asset_id',
        message: `comparison.${sideLabel}.assetId must be a non-empty allowlisted ID.`,
      }
    }
    const allowlist =
      source === 'legacy-preset' ? LEGACY_PRESET_IDS : VERIFICATION_IMAGE_IDS
    if (!allowlist.has(assetId)) {
      return {
        ok: false,
        code: 'unknown_asset_id',
        message: `Unknown ${source} assetId "${assetId}" on comparison.${sideLabel}.`,
      }
    }
  }

  const parsedDisplay = validateTuple2Int(displaySize, 1, MAX_DISPLAY_DIM)
  const parsedMap = validateTuple2Int(mapSize, 1, ANALYSIS_BOX)
  if (!parsedDisplay || !parsedMap) {
    return {
      ok: false,
      code: 'invalid_dimensions',
      message: `comparison.${sideLabel} has invalid displaySize or mapSize bounds.`,
    }
  }

  const expectedMap = analysisSize(parsedDisplay[0], parsedDisplay[1], ANALYSIS_BOX)
  if (parsedMap[0] !== expectedMap.width || parsedMap[1] !== expectedMap.height) {
    return {
      ok: false,
      code: 'invalid_dimensions',
      message: `comparison.${sideLabel}.mapSize [${parsedMap[0]}, ${parsedMap[1]}] does not match 256-box dimensions [${expectedMap.width}, ${expectedMap.height}] for displaySize [${parsedDisplay[0]}, ${parsedDisplay[1]}].`,
    }
  }

  if (typeof analysisInputDigest !== 'string' || !DIGEST_HEX_RE.test(analysisInputDigest)) {
    return {
      ok: false,
      code: 'invalid_digest',
      message: `comparison.${sideLabel}.analysisInputDigest must be a 64-character lowercase hex SHA-256 string.`,
    }
  }

  let parsedCta: NormRect | null = null
  if (cta !== null) {
    parsedCta = validateNormRect(cta)
    if (!parsedCta) {
      return {
        ok: false,
        code: 'invalid_rect',
        message: `comparison.${sideLabel}.cta is out of normalized [0, 1] bounds.`,
      }
    }
  }

  return {
    ok: true,
    value: {
      source,
      assetId: source === 'local-upload' ? null : (assetId as string),
      displaySize: parsedDisplay,
      mapSize: parsedMap,
      analysisInputDigest,
      cta: parsedCta,
    },
  }
}

function validateSideResult(
  raw: unknown,
  sideInput: SideInput,
  sideLabel: 'before' | 'after',
): { ok: true; value: SideResult } | { ok: false; code: DecisionReportErrorCode; message: string } {
  if (
    !isPlainObject(raw) ||
    !hasExactKeys(raw, ['share', 'pixelShare', 'rank', 'mapSize', 'fixations', 'thief', 'factors'])
  ) {
    return {
      ok: false,
      code: 'invalid_results',
      message: `results.${sideLabel} must have exact SideResult v1 fields.`,
    }
  }

  const hasCta = sideInput.cta !== null
  const { share, pixelShare, rank, mapSize, fixations, thief, factors } = raw

  if (hasCta) {
    if (!isFiniteInRange(share, 0, 100) || !isFiniteInRange(pixelShare, 0, 100)) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel} share/pixelShare must be finite percentages in [0, 100].`,
      }
    }
    if (rank !== 1 && rank !== 2 && rank !== 3 && rank !== 4) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.rank must be 1, 2, 3, or 4 when CTA is present.`,
      }
    }
  } else if (share !== null || pixelShare !== null || rank !== null) {
    return {
      ok: false,
      code: 'invalid_results',
      message: `results.${sideLabel} share/pixelShare/rank must be null when CTA is null.`,
    }
  }

  const parsedMap = validateTuple2Int(mapSize, 1, ANALYSIS_BOX)
  if (
    !parsedMap ||
    parsedMap[0] !== sideInput.mapSize[0] ||
    parsedMap[1] !== sideInput.mapSize[1]
  ) {
    return {
      ok: false,
      code: 'invalid_dimensions',
      message: `results.${sideLabel}.mapSize does not match comparison.${sideLabel}.mapSize.`,
    }
  }

  if (!Array.isArray(fixations) || fixations.length > DECISION_REPORT_MAX_FIXATIONS) {
    return {
      ok: false,
      code: 'invalid_results',
      message: `results.${sideLabel}.fixations must contain at most ${DECISION_REPORT_MAX_FIXATIONS} points.`,
    }
  }
  const parsedFixations: Fixation[] = []
  for (const item of fixations) {
    if (!isPlainObject(item) || !hasExactKeys(item, ['x', 'y', 'value'])) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.fixations contains an invalid entry.`,
      }
    }
    if (
      !isFiniteInRange(item.x, 0, 1) ||
      !isFiniteInRange(item.y, 0, 1) ||
      !isFiniteInRange(item.value, 0, 1)
    ) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.fixations coordinates/values must lie in [0, 1].`,
      }
    }
    parsedFixations.push({
      x: cleanZero(item.x),
      y: cleanZero(item.y),
      value: cleanZero(item.value),
    })
  }

  let parsedThief: ThiefInfo | null = null
  if (thief !== null) {
    if (!isPlainObject(thief) || !hasExactKeys(thief, ['label', 'share', 'rect'])) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.thief has an invalid shape.`,
      }
    }
    if (
      typeof thief.label !== 'string' ||
      thief.label.length === 0 ||
      thief.label.length > 160 ||
      !isFiniteInRange(thief.share, 0, 100)
    ) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.thief label or share is out of range.`,
      }
    }
    const thiefRect = validateNormRect(thief.rect)
    if (!thiefRect) {
      return {
        ok: false,
        code: 'invalid_rect',
        message: `results.${sideLabel}.thief.rect is out of normalized bounds.`,
      }
    }
    parsedThief = {
      label: thief.label,
      share: cleanZero(thief.share),
      rect: thiefRect,
    }
  }

  if (!isPlainObject(factors) || !hasExactKeys(factors, ['cta', 'fixedThiefCell'])) {
    return {
      ok: false,
      code: 'invalid_results',
      message: `results.${sideLabel}.factors must contain cta and fixedThiefCell.`,
    }
  }
  let parsedCtaFactors: FactorVector | null = null
  if (factors.cta !== null) {
    parsedCtaFactors = validateFactorVector(factors.cta)
    if (!parsedCtaFactors) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.factors.cta is invalid.`,
      }
    }
  }
  let parsedThiefFactors: FactorVector | null = null
  if (factors.fixedThiefCell !== null) {
    parsedThiefFactors = validateFactorVector(factors.fixedThiefCell)
    if (!parsedThiefFactors) {
      return {
        ok: false,
        code: 'invalid_results',
        message: `results.${sideLabel}.factors.fixedThiefCell is invalid.`,
      }
    }
  }

  return {
    ok: true,
    value: {
      share: hasCta ? cleanZero(share as number) : null,
      pixelShare: hasCta ? cleanZero(pixelShare as number) : null,
      rank: hasCta ? (rank as FixationRank) : null,
      mapSize: parsedMap,
      fixations: parsedFixations,
      thief: parsedThief,
      factors: {
        cta: parsedCtaFactors,
        fixedThiefCell: parsedThiefFactors,
      },
    },
  }
}

export function validateDecisionReportObject(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      code: 'invalid_root',
      message: 'Decision Report root must be a plain JSON object.',
    }
  }
  if (
    !hasExactKeys(raw, [
      'kind',
      'schemaVersion',
      'engine',
      'comparison',
      'view',
      'results',
      'fixtureChecks',
    ])
  ) {
    if (raw.kind !== undefined && raw.kind !== DECISION_REPORT_KIND) {
      return {
        ok: false,
        code: 'invalid_kind',
        message: `Expected kind "${DECISION_REPORT_KIND}".`,
      }
    }
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== DECISION_REPORT_SCHEMA_VERSION) {
      return {
        ok: false,
        code: 'unsupported_schema_version',
        message: `Unsupported schemaVersion "${String(raw.schemaVersion)}"; expected 1.`,
      }
    }
    return {
      ok: false,
      code: 'invalid_root',
      message: 'Decision Report JSON does not match closed v1 root fields.',
    }
  }

  if (raw.kind !== DECISION_REPORT_KIND) {
    return {
      ok: false,
      code: 'invalid_kind',
      message: `Expected kind "${DECISION_REPORT_KIND}", received "${String(raw.kind)}".`,
    }
  }
  if (raw.schemaVersion !== DECISION_REPORT_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'unsupported_schema_version',
      message: `Unsupported schemaVersion "${String(raw.schemaVersion)}"; only version 1 is supported.`,
    }
  }

  // Validate comparison header first so we know mode ('patches' | 'pair' | 'models')
  if (
    !isPlainObject(raw.comparison) ||
    !hasExactKeys(raw.comparison, [
      'mode',
      'fixtureId',
      'before',
      'after',
      'patches',
      'stress',
      'aligned',
    ])
  ) {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: 'comparison object does not match closed v1 fields.',
    }
  }
  const compMode = raw.comparison.mode
  if (compMode !== 'patches' && compMode !== 'pair' && compMode !== 'models') {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: `Unsupported comparison.mode "${String(compMode)}".`,
    }
  }

  // Validate engine
  if (!isPlainObject(raw.engine)) {
    return {
      ok: false,
      code: 'invalid_engine',
      message: 'engine must be an object.',
    }
  }
  const expectedEngineKeys =
    compMode === 'models'
      ? [
          'revision',
          'modelId',
          'params',
          'beforeModelId',
          'beforeParams',
          'analysisBox',
          'metricsVersion',
        ]
      : ['revision', 'modelId', 'params', 'analysisBox', 'metricsVersion']
  if (!hasExactKeys(raw.engine, expectedEngineKeys)) {
    if (typeof raw.engine.revision === 'string' && !KNOWN_ENGINE_REVISIONS.has(raw.engine.revision)) {
      return {
        ok: false,
        code: 'unknown_engine_revision',
        message: `Unknown engine.revision "${raw.engine.revision}".`,
      }
    }
    return {
      ok: false,
      code: 'invalid_engine',
      message: 'engine object has missing or unexpected fields.',
    }
  }
  if (
    typeof raw.engine.revision !== 'string' ||
    !KNOWN_ENGINE_REVISIONS.has(raw.engine.revision)
  ) {
    return {
      ok: false,
      code: 'unknown_engine_revision',
      message: `Incompatible or unknown engine.revision "${String(raw.engine.revision)}".`,
    }
  }
  if (raw.engine.analysisBox !== ANALYSIS_BOX || raw.engine.metricsVersion !== DECISION_REPORT_METRICS_VERSION) {
    return {
      ok: false,
      code: 'invalid_engine',
      message: 'engine.analysisBox must be 256 and engine.metricsVersion must be 1.',
    }
  }
  const modelId = raw.engine.modelId
  if (modelId !== 'v2' && modelId !== 'v3') {
    return {
      ok: false,
      code: 'unsupported_model',
      message: `Unknown engine.modelId "${String(modelId)}".`,
    }
  }
  const approvedParams = APPROVED_MODELS[modelId]
  if (!approvedParams) {
    return {
      ok: false,
      code: 'unsupported_model',
      message: `Model "${modelId}" is not enabled in this release (v2 was retained by calibration gates).`,
    }
  }
  const validatedParams = validateSaliencyParams(raw.engine.params, approvedParams)
  if (!validatedParams) {
    return {
      ok: false,
      code: 'unapproved_params',
      message: `engine.params do not match the locked ${modelId} parameter snapshot.`,
    }
  }

  let validatedBeforeParams: SaliencyParams | undefined
  if (compMode === 'models') {
    if (raw.engine.beforeModelId !== 'v1') {
      return {
        ok: false,
        code: 'unsupported_model',
        message: 'engine.beforeModelId must be "v1" in models comparison mode.',
      }
    }
    const vp = validateSaliencyParams(raw.engine.beforeParams, studyModels.v1)
    if (!vp) {
      return {
        ok: false,
        code: 'unapproved_params',
        message: 'engine.beforeParams do not match the locked v1 parameter snapshot.',
      }
    }
    validatedBeforeParams = vp
  }

  // Validate comparison details
  const rawFixtureId = raw.comparison.fixtureId
  if (rawFixtureId !== null) {
    if (typeof rawFixtureId !== 'string' || !VERIFICATION_FIXTURE_IDS.has(rawFixtureId)) {
      return {
        ok: false,
        code: 'unknown_fixture_id',
        message: `Unknown comparison.fixtureId "${String(rawFixtureId)}".`,
      }
    }
    if (compMode !== 'pair') {
      return {
        ok: false,
        code: 'invalid_comparison',
        message: 'comparison.fixtureId is only valid in pair mode.',
      }
    }
  }

  const beforeSide = validateSideInput(raw.comparison.before, 'before')
  if (!beforeSide.ok) return beforeSide
  const afterSide = validateSideInput(raw.comparison.after, 'after')
  if (!afterSide.ok) return afterSide

  if (compMode !== 'pair') {
    const b = beforeSide.value
    const a = afterSide.value
    const sameCta =
      (b.cta === null && a.cta === null) ||
      (b.cta !== null &&
        a.cta !== null &&
        Math.abs(b.cta.x - a.cta.x) <= 1e-9 &&
        Math.abs(b.cta.y - a.cta.y) <= 1e-9 &&
        Math.abs(b.cta.w - a.cta.w) <= 1e-9 &&
        Math.abs(b.cta.h - a.cta.h) <= 1e-9)
    if (
      b.source !== a.source ||
      b.assetId !== a.assetId ||
      b.analysisInputDigest !== a.analysisInputDigest ||
      b.displaySize[0] !== a.displaySize[0] ||
      b.displaySize[1] !== a.displaySize[1] ||
      !sameCta
    ) {
      return {
        ok: false,
        code: 'invalid_comparison',
        message: `comparison.before and comparison.after must reference the same base input in ${compMode} mode.`,
      }
    }
  }

  if (!Array.isArray(raw.comparison.patches)) {
    return {
      ok: false,
      code: 'invalid_patches',
      message: 'comparison.patches must be an array.',
    }
  }
  if (raw.comparison.patches.length > DECISION_REPORT_MAX_PATCHES) {
    return {
      ok: false,
      code: 'too_many_patches',
      message: `comparison.patches has ${raw.comparison.patches.length} items; maximum allowed is ${DECISION_REPORT_MAX_PATCHES}.`,
    }
  }
  if (compMode !== 'patches' && raw.comparison.patches.length > 0) {
    return {
      ok: false,
      code: 'invalid_patches',
      message: `comparison.patches must be empty in ${compMode} mode.`,
    }
  }
  const parsedPatches: ReportPatchItem[] = []
  for (const item of raw.comparison.patches) {
    if (!isPlainObject(item) || !hasExactKeys(item, ['kind', 'rect'])) {
      return {
        ok: false,
        code: 'invalid_patches',
        message: 'Each patch must have exact { kind, rect } fields.',
      }
    }
    if (item.kind !== 'dim' && item.kind !== 'boost') {
      return {
        ok: false,
        code: 'invalid_patches',
        message: `Invalid patch kind "${String(item.kind)}".`,
      }
    }
    const patchRect = validateNormRect(item.rect)
    if (!patchRect) {
      return {
        ok: false,
        code: 'invalid_rect',
        message: 'A patch rectangle in comparison.patches is out of normalized bounds.',
      }
    }
    parsedPatches.push({ kind: item.kind, rect: patchRect })
  }

  if (raw.comparison.stress !== null && raw.comparison.stress !== 'glare') {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: 'comparison.stress must be "glare" or null.',
    }
  }
  if (typeof raw.comparison.aligned !== 'boolean') {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: 'comparison.aligned must be a boolean.',
    }
  }

  const framing = checkFramingAlignment({
    mode: compMode,
    beforeDisplaySize: beforeSide.value.displaySize,
    afterDisplaySize: afterSide.value.displaySize,
    beforeMapSize: beforeSide.value.mapSize,
    afterMapSize: afterSide.value.mapSize,
    sameFramingConfirmed: raw.comparison.aligned,
    analysisBox: ANALYSIS_BOX,
  })
  if (raw.comparison.aligned && !framing.dimensionsCompatible) {
    return {
      ok: false,
      code: 'misaligned_view_mode',
      message: 'comparison.aligned cannot be true when Before and After aspect ratios or map sizes differ.',
    }
  }
  if (compMode !== 'pair' && !raw.comparison.aligned) {
    return {
      ok: false,
      code: 'invalid_comparison',
      message: `comparison.aligned must be true in ${compMode} mode.`,
    }
  }

  // Validate view
  if (
    !isPlainObject(raw.view) ||
    !hasExactKeys(raw.view, ['palette', 'opacity', 'mode', 'curtainPosition', 'showFixations'])
  ) {
    return {
      ok: false,
      code: 'invalid_view',
      message: 'view object does not match closed v1 fields.',
    }
  }
  if (raw.view.palette !== 'cividis' && raw.view.palette !== 'original') {
    return {
      ok: false,
      code: 'invalid_view',
      message: 'view.palette must be "cividis" or "original".',
    }
  }
  if (!isFiniteInRange(raw.view.opacity, 0, 1) || !isFiniteInRange(raw.view.curtainPosition, 0, 1)) {
    return {
      ok: false,
      code: 'invalid_view',
      message: 'view.opacity and view.curtainPosition must lie in [0, 1].',
    }
  }
  const viewMode = raw.view.mode
  if (viewMode !== 'side-by-side' && viewMode !== 'curtain' && viewMode !== 'difference') {
    return {
      ok: false,
      code: 'invalid_view',
      message: 'view.mode must be "side-by-side", "curtain", or "difference".',
    }
  }
  if (!raw.comparison.aligned && viewMode !== 'side-by-side') {
    return {
      ok: false,
      code: 'misaligned_view_mode',
      message: `view.mode "${viewMode}" is prohibited when comparison.aligned is false.`,
    }
  }
  if (
    !Array.isArray(raw.view.showFixations) ||
    raw.view.showFixations.length !== 3 ||
    !raw.view.showFixations.every((x) => typeof x === 'boolean')
  ) {
    return {
      ok: false,
      code: 'invalid_view',
      message: 'view.showFixations must be a 3-boolean tuple.',
    }
  }

  // Validate results
  if (
    !isPlainObject(raw.results) ||
    !hasExactKeys(raw.results, ['before', 'after', 'delta', 'fixedThiefCell'])
  ) {
    return {
      ok: false,
      code: 'invalid_results',
      message: 'results object does not match closed v1 fields.',
    }
  }
  const beforeRes = validateSideResult(raw.results.before, beforeSide.value, 'before')
  if (!beforeRes.ok) return beforeRes
  const afterRes = validateSideResult(raw.results.after, afterSide.value, 'after')
  if (!afterRes.ok) return afterRes

  if (
    !isPlainObject(raw.results.delta) ||
    !hasExactKeys(raw.results.delta, [
      'sharePp',
      'pixelSharePp',
      'rankSteps',
      'fixedThiefCellPp',
    ])
  ) {
    return {
      ok: false,
      code: 'invalid_results',
      message: 'results.delta does not match closed v1 fields.',
    }
  }
  const { sharePp, pixelSharePp, rankSteps, fixedThiefCellPp } = raw.results.delta
  const bothHaveCta = beforeSide.value.cta !== null && afterSide.value.cta !== null
  if (bothHaveCta) {
    if (!isFiniteInRange(sharePp, -100, 100) || !isFiniteInRange(pixelSharePp, -100, 100)) {
      return {
        ok: false,
        code: 'invalid_results',
        message: 'results.delta sharePp/pixelSharePp must be finite values in [-100, 100].',
      }
    }
    if (
      typeof rankSteps !== 'number' ||
      !Number.isInteger(rankSteps) ||
      rankSteps < -3 ||
      rankSteps > 3
    ) {
      return {
        ok: false,
        code: 'invalid_results',
        message: 'results.delta.rankSteps must be an integer in [-3, 3].',
      }
    }
  } else if (sharePp !== null || pixelSharePp !== null || rankSteps !== null) {
    return {
      ok: false,
      code: 'invalid_results',
      message: 'results.delta CTA deltas must be null when either side has no CTA.',
    }
  }

  let parsedFixedCell: ReportFixedThiefCell | null = null
  if (raw.results.fixedThiefCell !== null) {
    if (
      !isPlainObject(raw.results.fixedThiefCell) ||
      !hasExactKeys(raw.results.fixedThiefCell, ['rect', 'beforeShare', 'afterShare'])
    ) {
      return {
        ok: false,
        code: 'invalid_results',
        message: 'results.fixedThiefCell has an invalid shape.',
      }
    }
    const fcRect = validateNormRect(raw.results.fixedThiefCell.rect)
    if (!fcRect) {
      return {
        ok: false,
        code: 'invalid_rect',
        message: 'results.fixedThiefCell.rect is out of normalized bounds.',
      }
    }
    if (
      !isFiniteInRange(raw.results.fixedThiefCell.beforeShare, 0, 100) ||
      !isFiniteInRange(raw.results.fixedThiefCell.afterShare, 0, 100) ||
      !isFiniteInRange(fixedThiefCellPp, -100, 100)
    ) {
      return {
        ok: false,
        code: 'invalid_results',
        message: 'results.fixedThiefCell shares or fixedThiefCellPp are out of range.',
      }
    }
    parsedFixedCell = {
      rect: fcRect,
      beforeShare: cleanZero(raw.results.fixedThiefCell.beforeShare),
      afterShare: cleanZero(raw.results.fixedThiefCell.afterShare),
    }
  } else if (fixedThiefCellPp !== null) {
    return {
      ok: false,
      code: 'invalid_results',
      message: 'results.delta.fixedThiefCellPp must be null when fixedThiefCell is null.',
    }
  }

  // Validate fixtureChecks
  let parsedChecks: FixtureCheckItem[] | null = null
  if (raw.fixtureChecks !== null) {
    if (
      !Array.isArray(raw.fixtureChecks) ||
      raw.fixtureChecks.length === 0 ||
      raw.fixtureChecks.length > 32
    ) {
      return {
        ok: false,
        code: 'invalid_fixture_checks',
        message: 'fixtureChecks must be null or a non-empty array of at most 32 assertions.',
      }
    }
    parsedChecks = []
    for (const chk of raw.fixtureChecks) {
      if (
        !isPlainObject(chk) ||
        !hasExactKeys(chk, ['id', 'actual', 'op', 'threshold', 'pass']) ||
        typeof chk.id !== 'string' ||
        chk.id.length === 0 ||
        chk.id.length > 80 ||
        typeof chk.actual !== 'number' ||
        !Number.isFinite(chk.actual) ||
        (chk.op !== '<=' && chk.op !== '>=' && chk.op !== '=') ||
        typeof chk.threshold !== 'number' ||
        !Number.isFinite(chk.threshold) ||
        typeof chk.pass !== 'boolean'
      ) {
        return {
          ok: false,
          code: 'invalid_fixture_checks',
          message: 'fixtureChecks contains an invalid assertion entry.',
        }
      }
      parsedChecks.push({
        id: chk.id,
        actual: cleanZero(chk.actual),
        op: chk.op,
        threshold: cleanZero(chk.threshold),
        pass: chk.pass,
      })
    }
  }

  const engineOut: DecisionReportEngineV1 =
    compMode === 'models' && validatedBeforeParams
      ? {
          revision: raw.engine.revision,
          modelId,
          params: validatedParams,
          beforeModelId: 'v1',
          beforeParams: validatedBeforeParams,
          analysisBox: ANALYSIS_BOX,
          metricsVersion: DECISION_REPORT_METRICS_VERSION,
        }
      : {
          revision: raw.engine.revision,
          modelId,
          params: validatedParams,
          analysisBox: ANALYSIS_BOX,
          metricsVersion: DECISION_REPORT_METRICS_VERSION,
        }

  return {
    ok: true,
    report: {
      kind: DECISION_REPORT_KIND,
      schemaVersion: DECISION_REPORT_SCHEMA_VERSION,
      engine: engineOut,
      comparison: {
        mode: compMode,
        fixtureId: rawFixtureId as string | null,
        before: beforeSide.value,
        after: afterSide.value,
        patches: parsedPatches,
        stress: raw.comparison.stress,
        aligned: raw.comparison.aligned,
      },
      view: {
        palette: raw.view.palette,
        opacity: cleanZero(raw.view.opacity),
        mode: viewMode,
        curtainPosition: cleanZero(raw.view.curtainPosition),
        showFixations: [
          raw.view.showFixations[0] as boolean,
          raw.view.showFixations[1] as boolean,
          raw.view.showFixations[2] as boolean,
        ],
      },
      results: {
        before: beforeRes.value,
        after: afterRes.value,
        delta: {
          sharePp: bothHaveCta ? cleanZero(sharePp as number) : null,
          pixelSharePp: bothHaveCta ? cleanZero(pixelSharePp as number) : null,
          rankSteps: bothHaveCta ? cleanZero(rankSteps as number) : null,
          fixedThiefCellPp:
            parsedFixedCell !== null ? cleanZero(fixedThiefCellPp as number) : null,
        },
        fixedThiefCell: parsedFixedCell,
      },
      fixtureChecks: parsedChecks,
    },
  }
}

/**
 * Parse and validate a raw Decision Report JSON string or UTF-8 byte buffer,
 * enforcing the 256 KiB hard cap before accepting state.
 */
export function parseAndValidateDecisionReport(
  rawTextOrBytes: string | Uint8Array,
): ValidationResult {
  let bytes: Uint8Array
  let text: string
  if (typeof rawTextOrBytes === 'string') {
    bytes = new TextEncoder().encode(rawTextOrBytes)
    text = rawTextOrBytes
  } else {
    bytes = rawTextOrBytes
    text = new TextDecoder('utf-8', { fatal: false }).decode(rawTextOrBytes)
  }

  if (bytes.byteLength === 0 || text.trim().length === 0) {
    return {
      ok: false,
      code: 'empty_payload',
      message: 'Selected Decision Report file is empty.',
    }
  }
  if (bytes.byteLength > DECISION_REPORT_MAX_BYTES) {
    return {
      ok: false,
      code: 'payload_too_large',
      message: `Decision Report exceeds the 256 KiB limit (${bytes.byteLength.toLocaleString('en-US')} bytes).`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'File is not valid UTF-8 JSON.',
    }
  }

  return validateDecisionReportObject(parsed)
}

/* ------------------------------------------------------------------ *
 * Missing local-upload digest resolution & deterministic replay
 * ------------------------------------------------------------------ */

export function collectMissingUploadDigests(
  report: DecisionReportV1,
): MissingUploadDigestSlot[] {
  const byDigest = new Map<string, MissingUploadDigestSlot>()
  const visit = (side: 'before' | 'after', input: SideInput) => {
    if (input.source !== 'local-upload') return
    const existing = byDigest.get(input.analysisInputDigest)
    if (existing) {
      existing.sides.push(side)
      const hasDisplay = existing.expectedDisplaySizes.some(
        ([w, h]) => w === input.displaySize[0] && h === input.displaySize[1],
      )
      if (!hasDisplay) {
        existing.expectedDisplaySizes.push(input.displaySize)
      }
      return
    }
    byDigest.set(input.analysisInputDigest, {
      digest: input.analysisInputDigest,
      sides: [side],
      expectedDisplaySizes: [input.displaySize],
      expectedMapSize: input.mapSize,
    })
  }
  visit('before', report.comparison.before)
  visit('after', report.comparison.after)
  return Array.from(byDigest.values())
}

/**
 * Recompute SHA-256 digests on the supplied working-size RGBA images, execute
 * the exact registered model through runAnalyzeRequest + buildComparisonMetrics,
 * and verify every numeric snapshot field within 1e-6 (fail-closed on mismatch).
 */
export async function replayAndVerifyDecisionReport(
  report: DecisionReportV1,
  inputs: {
    before: EngineImage
    after: EngineImage
  },
): Promise<ReplayVerificationResult> {
  const validation = validateDecisionReportObject(report)
  if (!validation.ok) return validation

  const validReport = validation.report
  const [beforeDigest, afterDigest] = await Promise.all([
    computeAnalysisInputDigest(inputs.before),
    computeAnalysisInputDigest(inputs.after),
  ])

  if (beforeDigest !== validReport.comparison.before.analysisInputDigest) {
    return {
      ok: false,
      code: 'digest_mismatch',
      message: `Before image SHA-256 digest mismatch (expected ${validReport.comparison.before.analysisInputDigest.slice(0, 12)}…, computed ${beforeDigest.slice(0, 12)}…).`,
    }
  }
  if (afterDigest !== validReport.comparison.after.analysisInputDigest) {
    return {
      ok: false,
      code: 'digest_mismatch',
      message: `After image SHA-256 digest mismatch (expected ${validReport.comparison.after.analysisInputDigest.slice(0, 12)}…, computed ${afterDigest.slice(0, 12)}…).`,
    }
  }

  const { comparison } = validReport
  const fixture = getVerificationPreset(comparison.fixtureId)
  if ((fixture && !matchesVerificationPreset(fixture, comparison)) ||
      (validReport.fixtureChecks && !fixture)) {
    return {
      ok: false,
      code: 'replay_mismatch',
      message: 'The report’s fixture checks require the canonical screenshot pair, CTA regions, and baseline stress setting.',
    }
  }
  const mode = comparison.mode
  const patches: Patch[] = validReport.comparison.patches.map((p, idx) => ({
    id: `replay-${p.kind}-${idx}`,
    kind: p.kind,
    rect: p.rect,
  }))

  const beforeBuf = inputs.before.data.slice().buffer
  const req: AnalyzeRequest =
    mode === 'pair'
      ? {
          id: 1,
          revision: 1,
          image: {
            width: inputs.before.width,
            height: inputs.before.height,
            buffer: beforeBuf,
          },
          secondImage: {
            width: inputs.after.width,
            height: inputs.after.height,
            buffer: inputs.after.data.slice().buffer,
          },
          cta: validReport.comparison.before.cta,
          secondCta: validReport.comparison.after.cta,
          patches: [],
          params: validReport.engine.params,
          secondParams: validReport.engine.params,
          mapWidth: ANALYSIS_BOX,
          stress: validReport.comparison.stress,
        }
      : mode === 'models'
        ? {
            id: 1,
            revision: 1,
            image: {
              width: inputs.before.width,
              height: inputs.before.height,
              buffer: beforeBuf,
            },
            cta: validReport.comparison.before.cta,
            patches: [],
            params: validReport.engine.beforeParams ?? studyModels.v1,
            secondParams: validReport.engine.params,
            mapWidth: ANALYSIS_BOX,
            stress: validReport.comparison.stress,
          }
        : {
            id: 1,
            revision: 1,
            image: {
              width: inputs.before.width,
              height: inputs.before.height,
              buffer: beforeBuf,
            },
            cta: validReport.comparison.before.cta,
            patches,
            params: validReport.engine.params,
            mapWidth: ANALYSIS_BOX,
            stress: validReport.comparison.stress,
          }

  const response = runAnalyzeRequest({
    ...req,
    diagnostics: true,
    namedRois: fixture && verificationRois(fixture),
  })
  const metrics = buildComparisonMetrics({
    before: response.before,
    after: response.after,
    beforeCta: validReport.comparison.before.cta,
    afterCta: validReport.comparison.after.cta,
    beforeThiefGrid: response.beforeThiefGrid,
    afterThiefGrid: response.afterThiefGrid,
    aligned: validReport.comparison.aligned,
  })

  let maxAbsDiff = 0
  const mismatches: string[] = []

  const checkFloat = (path: string, expected: number | null, actual: number | null) => {
    if (expected === null && actual === null) return
    if (expected === null || actual === null) {
      mismatches.push(`${path}: expected ${String(expected)}, recomputed ${String(actual)}`)
      return
    }
    const diff = Math.abs(expected - actual)
    if (diff > maxAbsDiff) maxAbsDiff = diff
    if (diff > REPLAY_FLOAT_TOLERANCE) {
      mismatches.push(
        `${path}: expected ${expected.toFixed(6)}, recomputed ${actual.toFixed(6)} (|diff|=${diff.toExponential(2)})`,
      )
    }
  }

  const checkInt = (path: string, expected: number | null, actual: number | null) => {
    if (expected !== actual) {
      mismatches.push(`${path}: expected ${String(expected)}, recomputed ${String(actual)}`)
    }
  }

  const checkRect = (path: string, expected: NormRect, actual: NormRect) => {
    checkFloat(`${path}.x`, expected.x, actual.x)
    checkFloat(`${path}.y`, expected.y, actual.y)
    checkFloat(`${path}.w`, expected.w, actual.w)
    checkFloat(`${path}.h`, expected.h, actual.h)
  }

  const checkSide = (
    label: 'before' | 'after',
    expected: SideResult,
    recomputedRes: AnalyzeResponse['before'],
    recomputedShare: number | null,
    recomputedPixelShare: number | null,
    recomputedRank: FixationRank | null,
    recomputedFactors: SideFactors,
  ) => {
    checkInt(`results.${label}.mapSize[0]`, expected.mapSize[0], recomputedRes.mapWidth)
    checkInt(`results.${label}.mapSize[1]`, expected.mapSize[1], recomputedRes.mapHeight)
    checkFloat(`results.${label}.share`, expected.share, recomputedShare)
    checkFloat(`results.${label}.pixelShare`, expected.pixelShare, recomputedPixelShare)
    checkInt(`results.${label}.rank`, expected.rank, recomputedRank)

    if (expected.fixations.length !== recomputedRes.fixations.length) {
      mismatches.push(
        `results.${label}.fixations.length: expected ${expected.fixations.length}, recomputed ${recomputedRes.fixations.length}`,
      )
    } else {
      for (let i = 0; i < expected.fixations.length; i++) {
        checkFloat(
          `results.${label}.fixations[${i}].x`,
          expected.fixations[i].x,
          recomputedRes.fixations[i].x,
        )
        checkFloat(
          `results.${label}.fixations[${i}].y`,
          expected.fixations[i].y,
          recomputedRes.fixations[i].y,
        )
        checkFloat(
          `results.${label}.fixations[${i}].value`,
          expected.fixations[i].value,
          recomputedRes.fixations[i].value,
        )
      }
    }

    if ((expected.thief === null) !== (recomputedRes.thief === null)) {
      mismatches.push(
        `results.${label}.thief presence mismatch (expected ${expected.thief?.label ?? 'null'}, recomputed ${recomputedRes.thief?.label ?? 'null'})`,
      )
    } else if (expected.thief && recomputedRes.thief) {
      if (expected.thief.label !== recomputedRes.thief.label) {
        mismatches.push(
          `results.${label}.thief.label: expected "${expected.thief.label}", recomputed "${recomputedRes.thief.label}"`,
        )
      }
      checkFloat(`results.${label}.thief.share`, expected.thief.share, recomputedRes.thief.share)
      checkRect(`results.${label}.thief.rect`, expected.thief.rect, recomputedRes.thief.rect)
    }

    for (const slot of ['cta', 'fixedThiefCell'] as const) {
      const expectedFactors = expected.factors[slot]
      const actualFactors = recomputedFactors[slot]
      // Earlier schema-v1 exports left these fields null.
      if (expectedFactors && !actualFactors) {
        mismatches.push(`results.${label}.factors.${slot} presence mismatch`)
      } else if (expectedFactors && actualFactors) {
        for (const k of ['contrast', 'color', 'edge', 'text', 'center'] as const) {
          checkFloat(`results.${label}.factors.${slot}.${k}`, expectedFactors[k], actualFactors[k])
        }
      }
    }
  }

  const cellIndex = metrics.fixedThiefCell?.cellIndex
  const checks = fixture && evaluateVerificationPreset(fixture, response.before, response.after)
  if (validReport.fixtureChecks) {
    if (!checks || checks.length !== validReport.fixtureChecks.length) {
      mismatches.push('fixtureChecks length mismatch')
    } else {
      validReport.fixtureChecks.forEach((expected, index) => {
        const actual = checks[index]
        if (expected.id !== actual.id || expected.op !== actual.op ||
            expected.threshold !== actual.threshold || expected.pass !== actual.pass) {
          mismatches.push(`fixtureChecks[${index}] assertion mismatch`)
        }
        if (actual.integerExact) checkInt(`fixtureChecks[${index}].actual`, expected.actual, actual.actual)
        else checkFloat(`fixtureChecks[${index}].actual`, expected.actual, actual.actual)
      })
    }
  }

  checkSide(
    'before',
    validReport.results.before,
    response.before,
    metrics.beforeShare,
    metrics.beforePixelShare,
    metrics.beforeRank,
    comparisonFactors(response.before, cellIndex),
  )
  checkSide(
    'after',
    validReport.results.after,
    response.after,
    metrics.afterShare,
    metrics.afterPixelShare,
    metrics.afterRank,
    comparisonFactors(response.after, cellIndex),
  )

  checkFloat('results.delta.sharePp', validReport.results.delta.sharePp, metrics.sharePp)
  checkFloat(
    'results.delta.pixelSharePp',
    validReport.results.delta.pixelSharePp,
    metrics.pixelSharePp,
  )
  checkInt('results.delta.rankSteps', validReport.results.delta.rankSteps, metrics.rankSteps)
  checkFloat(
    'results.delta.fixedThiefCellPp',
    validReport.results.delta.fixedThiefCellPp,
    metrics.fixedThiefCell?.deltaPp ?? null,
  )

  if ((validReport.results.fixedThiefCell === null) !== (metrics.fixedThiefCell === null)) {
    mismatches.push('results.fixedThiefCell presence mismatch')
  } else if (validReport.results.fixedThiefCell && metrics.fixedThiefCell) {
    checkRect(
      'results.fixedThiefCell.rect',
      validReport.results.fixedThiefCell.rect,
      metrics.fixedThiefCell.rect,
    )
    checkFloat(
      'results.fixedThiefCell.beforeShare',
      validReport.results.fixedThiefCell.beforeShare,
      metrics.fixedThiefCell.beforeShare,
    )
    checkFloat(
      'results.fixedThiefCell.afterShare',
      validReport.results.fixedThiefCell.afterShare,
      metrics.fixedThiefCell.afterShare,
    )
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      code: 'replay_mismatch',
      message: `Replay verification failed (1e-6 tolerance): ${mismatches[0]}`,
    }
  }

  const sourceToLoaded = (s: SideInputSource): 'preset' | 'bundled' | 'upload' =>
    s === 'legacy-preset' ? 'preset' : s === 'verification-image' ? 'bundled' : 'upload'

  const replayedReport = buildDecisionReport({
    mode: validReport.comparison.mode,
    fixtureId: validReport.comparison.fixtureId,
    modelId: validReport.engine.modelId,
    beforeImage: {
      id: validReport.comparison.before.assetId ?? 'local-upload',
      source: sourceToLoaded(validReport.comparison.before.source),
      width: validReport.comparison.before.displaySize[0],
      height: validReport.comparison.before.displaySize[1],
    },
    afterImage: {
      id: validReport.comparison.after.assetId ?? 'local-upload',
      source: sourceToLoaded(validReport.comparison.after.source),
      width: validReport.comparison.after.displaySize[0],
      height: validReport.comparison.after.displaySize[1],
    },
    beforeAnalysisDigest: beforeDigest,
    afterAnalysisDigest: afterDigest,
    beforeCta: validReport.comparison.before.cta,
    afterCta: validReport.comparison.after.cta,
    patches: validReport.comparison.patches,
    stress: validReport.comparison.stress,
    aligned: validReport.comparison.aligned,
    sameFramingConfirmed: validReport.comparison.aligned,
    view: validReport.view,
    results: response,
    metrics,
    fixtureChecks: checks ?? null,
  })

  return {
    ok: true,
    beforeDigest,
    afterDigest,
    response,
    metrics,
    replayedReport,
    maxAbsNumericDiff: maxAbsDiff,
  }
}

/* ------------------------------------------------------------------ *
 * Deterministic English Markdown (.md) export
 * ------------------------------------------------------------------ */

function escapeMd(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/[\r\n]+/g, ' ')
    .trim()
}

function fmtPct(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return '—'
  return `${v.toFixed(digits)}%`
}

function fmtSignedPp(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return '—'
  const thr = 0.5 * Math.pow(10, -digits)
  const c = Math.abs(v) < thr ? 0 : v
  if (c > 0) return `+${c.toFixed(digits)} pp`
  if (c < 0) return `${c.toFixed(digits)} pp`
  return `${(0).toFixed(digits)} pp`
}

function fmtSignedScore(v: number, digits = 4): string {
  const thr = 0.5 * Math.pow(10, -digits)
  const c = Math.abs(v) < thr ? 0 : v
  if (c > 0) return `+${c.toFixed(digits)}`
  return c.toFixed(digits)
}

function fmtRank(rank: FixationRank | null): string {
  if (rank === null) return '—'
  return rank === 4 ? 'Unranked (4)' : `#${rank}`
}

function fmtRankDelta(steps: number | null): string {
  if (steps === null) return '—'
  if (steps === 0) return '0 (unchanged)'
  return steps < 0 ? `${steps} (earlier)` : `+${steps} (later)`
}

function fmtRectPct(rect: NormRect | null): string {
  if (!rect) return 'None'
  return `x=${(rect.x * 100).toFixed(1)}%, y=${(rect.y * 100).toFixed(1)}%, w=${(rect.w * 100).toFixed(1)}%, h=${(rect.h * 100).toFixed(1)}%`
}

function syntheticSideLabel(side: SideInput, slot: 'Before' | 'After'): string {
  if (side.source === 'legacy-preset' && side.assetId) {
    const preset = PRESETS.find((p) => p.id === side.assetId)
    return preset ? `${preset.name} (${side.assetId})` : side.assetId
  }
  if (side.source === 'verification-image' && side.assetId) {
    return `Verification image (${side.assetId})`
  }
  return `Local upload (${slot})`
}

function formatThiefSummary(thief: ThiefInfo | null): string {
  if (!thief) return 'None (< 2% peak share)'
  const cell = thiefRectToCell(thief.rect)
  const coord = thiefGridCoord(cell.col, cell.row)
  const parsed = parseThiefLabel(thief.label)
  const where = parsed.position ? `${coord} · ${parsed.position}` : coord
  return `${escapeMd(parsed.kind)} (${escapeMd(where)}) · ${thief.share.toFixed(2)}%`
}

function describeMode(mode: ComparisonMode): string {
  if (mode === 'patches') return 'Current patches (single screen + Quiet/Boost sandbox)'
  if (mode === 'pair') return 'Two screenshots (paired Before vs After)'
  return 'Model v1 vs v2 (same screenshot, IOR 0.13 vs IOR 0.22)'
}

function isPointInRectReport(x: number, y: number, rect: NormRect | null): boolean {
  if (!rect) return false
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
}

export interface MarkdownReportOptions {
  includeBenchmarkContext?: boolean
  accessibilityFindings?: readonly AccessibilityFinding[] | null
}

export function formatDecisionReportMarkdown(
  report: DecisionReportV1,
  options: MarkdownReportOptions = {},
): string {
  const includeBenchmark = options.includeBenchmarkContext !== false
  const lines: string[] = []

  lines.push('# BlinkLab Decision Report')
  lines.push('')
  lines.push(
    '> Deterministic in-browser visual salience comparison (`blinklab-decision-report` schema v1). Scores and `1 → 2 → 3` scanpath fixations are deterministic bottom-up feature salience model outputs that proxy early visual competition, not human eye-tracking or click ground truth.',
  )
  lines.push('')

  // Section 1: Engine & Comparison Configuration
  lines.push('## 1. Engine & Comparison Configuration')
  lines.push('')
  lines.push(
    `- **Engine revision**: \`${escapeMd(report.engine.revision)}\` · **Schema**: \`v${report.schemaVersion}\` · **Analysis box**: \`${report.engine.analysisBox} px\` · **Metrics version**: \`v${report.engine.metricsVersion}\``,
  )
  if (report.comparison.mode === 'models' && report.engine.beforeParams) {
    lines.push(
      `- **Before model**: \`v1\` (uncalibrated baseline) — \`contrast=${report.engine.beforeParams.contrast}, color=${report.engine.beforeParams.color}, edge=${report.engine.beforeParams.edge}, text=${report.engine.beforeParams.text}, center=${report.engine.beforeParams.center}, smooth=${report.engine.beforeParams.smooth}, iorRadius=${report.engine.beforeParams.iorRadius}\``,
    )
    lines.push(
      `- **After model**: \`${report.engine.modelId}\` (calibrated, retained at \`${evidenceSources.v3.commit.slice(0, 7)}\`) — \`contrast=${report.engine.params.contrast}, color=${report.engine.params.color}, edge=${report.engine.params.edge}, text=${report.engine.params.text}, center=${report.engine.params.center}, smooth=${report.engine.params.smooth}, iorRadius=${report.engine.params.iorRadius}\``,
    )
  } else {
    lines.push(
      `- **Active model**: \`${report.engine.modelId}\` (calibrated, retained at \`${evidenceSources.v3.commit.slice(0, 7)}\`) — \`contrast=${report.engine.params.contrast}, color=${report.engine.params.color}, edge=${report.engine.params.edge}, text=${report.engine.params.text}, center=${report.engine.params.center}, smooth=${report.engine.params.smooth}, iorRadius=${report.engine.params.iorRadius}\``,
    )
  }
  lines.push(`- **Comparison mode**: ${describeMode(report.comparison.mode)}`)
  if (report.comparison.fixtureId) {
    lines.push(`- **Verification fixture ID**: \`${escapeMd(report.comparison.fixtureId)}\``)
  }
  lines.push(
    `- **Stress simulation**: ${report.comparison.stress === 'glare' ? 'Outdoor glare (`glare`)' : 'None'} · **Framing alignment**: ${report.comparison.aligned ? 'Aligned' : 'Unaligned (Side-by-side metrics only)'}`,
  )
  lines.push(
    `- **View state**: mode=\`${report.view.mode}\`, palette=\`${report.view.palette}\`, opacity=\`${Math.round(report.view.opacity * 100)}%\`, curtain=\`${Math.round(report.view.curtainPosition * 100)}%\`, fixations=\`[${report.view.showFixations.map((b, i) => (b ? `#${i + 1}:on` : `#${i + 1}:off`)).join(', ')}]\``,
  )
  lines.push('')

  const bIn = report.comparison.before
  const aIn = report.comparison.after
  lines.push('| Side | Source kind | Synthetic label | Display size | Map size | Goal CTA ROI | Working RGBA SHA-256 (`analysisInputDigest`) |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  lines.push(
    `| **Before** | \`${bIn.source}\` | ${escapeMd(syntheticSideLabel(bIn, 'Before'))} | ${bIn.displaySize[0]}×${bIn.displaySize[1]} px | ${bIn.mapSize[0]}×${bIn.mapSize[1]} px | ${fmtRectPct(bIn.cta)} | \`${bIn.analysisInputDigest}\` |`,
  )
  lines.push(
    `| **After** | \`${aIn.source}\` | ${escapeMd(syntheticSideLabel(aIn, 'After'))} | ${aIn.displaySize[0]}×${aIn.displaySize[1]} px | ${aIn.mapSize[0]}×${aIn.mapSize[1]} px | ${fmtRectPct(aIn.cta)} | \`${aIn.analysisInputDigest}\` |`,
  )
  lines.push('')

  if (report.comparison.mode === 'patches' && bIn.source === 'legacy-preset') {
    lines.push(
      '*Stock preset artwork note: the interactive Predict stage renders `predict` canvas typography, while worker analysis and `analysisInputDigest` use the canonical 256 px original-art `analysis-screens/*.png` asset.*',
    )
    lines.push('')
  }

  if (report.comparison.mode === 'patches') {
    if (report.comparison.patches.length === 0) {
      lines.push('- **Applied patches**: None (`0` patches)')
    } else {
      lines.push(`- **Applied patches (${report.comparison.patches.length}, ordered)**:`)
      report.comparison.patches.forEach((p, idx) => {
        const kindLabel = p.kind === 'dim' ? 'Quiet / Dim (`dim`)' : 'Boost / Spot (`boost`)'
        lines.push(`  ${idx + 1}. ${kindLabel} — ${fmtRectPct(p.rect)}`)
      })
    }
    lines.push('')
  }

  // Section 2: Quantitative Before / After / Delta Table
  const bRes = report.results.before
  const aRes = report.results.after
  const d = report.results.delta
  const fc = report.results.fixedThiefCell

  const activeThiefDelta =
    bRes.thief === null && aRes.thief === null
      ? null
      : (aRes.thief?.share ?? 0) - (bRes.thief?.share ?? 0)

  let thiefSwitchNote = ''
  if (bRes.thief) {
    const bCell = thiefRectToCell(bRes.thief.rect)
    if (!aRes.thief) {
      thiefSwitchNote = ' (cleared < 2%)'
    } else {
      const aCell = thiefRectToCell(aRes.thief.rect)
      thiefSwitchNote =
        aCell.cellIndex !== bCell.cellIndex
          ? ` (winner switched to ${thiefGridCoord(aCell.col, aCell.row)})`
          : ' (same 4×4 cell)'
    }
  }

  let fixedCellCoord = 'Fixed Before thief cell'
  if (fc) {
    const cell = thiefRectToCell(fc.rect)
    fixedCellCoord = `Fixed Before thief cell (${thiefGridCoord(cell.col, cell.row)})`
  }

  lines.push('## 2. Quantitative Before / After / Δ Summary')
  lines.push('')
  lines.push('| Metric | Before | After | Signed Δ (After − Before) |')
  lines.push('| --- | --- | --- | --- |')
  lines.push(
    `| **Goal CTA peak share** (primary) | ${fmtPct(bRes.share)} | ${fmtPct(aRes.share)} | **${fmtSignedPp(d.sharePp)}** |`,
  )
  lines.push(
    `| **Goal CTA pixel share** (secondary) | ${fmtPct(bRes.pixelShare)} | ${fmtPct(aRes.pixelShare)} | ${fmtSignedPp(d.pixelSharePp)} |`,
  )
  lines.push(
    `| **Goal CTA scanpath rank** (Top-3) | ${fmtRank(bRes.rank)} | ${fmtRank(aRes.rank)} | ${fmtRankDelta(d.rankSteps)} |`,
  )
  lines.push(
    `| **Detected attention thief** (≥ 2% cutoff) | ${formatThiefSummary(bRes.thief)} | ${formatThiefSummary(aRes.thief)} | ${fmtSignedPp(activeThiefDelta)}${escapeMd(thiefSwitchNote)} |`,
  )
  if (fc) {
    lines.push(
      `| **${escapeMd(fixedCellCoord)}** | ${fmtPct(fc.beforeShare)} | ${fmtPct(fc.afterShare)} | **${fmtSignedPp(d.fixedThiefCellPp)}** |`,
    )
  } else {
    lines.push(`| **${escapeMd(fixedCellCoord)}** | — | — | — |`)
  }
  lines.push('')

  // Section 3: Scanpath 1 -> 2 -> 3
  lines.push('## 3. Predicted Scanpath (`1 → 2 → 3` Model Fixations)')
  lines.push('')
  lines.push('| Fixation | Before (x%, y%) | After (x%, y%) | Shift (After − Before) |')
  lines.push('| --- | --- | --- | --- |')
  const diag = Math.hypot(Math.max(1, bRes.mapSize[0]), Math.max(1, bRes.mapSize[1]))
  for (let i = 0; i < 3; i++) {
    const bf = bRes.fixations[i] ?? null
    const af = aRes.fixations[i] ?? null
    const bText = bf
      ? `(${(bf.x * 100).toFixed(1)}%, ${(bf.y * 100).toFixed(1)}%)${isPointInRectReport(bf.x, bf.y, bIn.cta) ? ' [In CTA]' : ''}`
      : '—'
    const aText = af
      ? `(${(af.x * 100).toFixed(1)}%, ${(af.y * 100).toFixed(1)}%)${isPointInRectReport(af.x, af.y, aIn.cta) ? ' [In CTA]' : ''}`
      : '—'
    let shiftText = '—'
    if (bf && af) {
      const dxPct = (af.x - bf.x) * 100
      const dyPct = (af.y - bf.y) * 100
      const diagPct =
        (Math.hypot((af.x - bf.x) * bRes.mapSize[0], (af.y - bf.y) * bRes.mapSize[1]) / diag) *
        100
      shiftText =
        diagPct < 0.05
          ? '0.0% diag (unchanged)'
          : `Δx ${dxPct >= 0 ? '+' : ''}${dxPct.toFixed(1)}%, Δy ${dyPct >= 0 ? '+' : ''}${dyPct.toFixed(1)}% (${diagPct.toFixed(1)}% diag)`
    }
    lines.push(`| **Fixation #${i + 1}** | ${bText} | ${aText} | ${shiftText} |`)
  }
  lines.push('')

  // Section 4: Factor breakdown (ONLY when real factor vectors are present)
  const hasCtaFactors = bRes.factors.cta !== null && aRes.factors.cta !== null
  const hasThiefFactors =
    bRes.factors.fixedThiefCell !== null && aRes.factors.fixedThiefCell !== null
  if (hasCtaFactors || hasThiefFactors) {
    lines.push('## 4. Pre-Smoothing 5-Factor Breakdown (Weighted Score)')
    lines.push('')
    lines.push(
      'Mean weighted pre-smoothing channel contributions (`channel × weight`). Box-blur smoothing (`blurTwice`), peak-gamma `1.7` sharpening, peak extraction, and Inhibition of Return follow the channel sum.',
    )
    lines.push('')

    const renderFactorBlock = (title: string, bVec: FactorVector, aVec: FactorVector) => {
      const entries = (
        [
          ['contrast', 'Multi-scale luminance contrast'],
          ['color', 'R-G / B-Y colour opponency'],
          ['edge', 'Sobel edge density'],
          ['text', 'Text-block edge proxy'],
          ['center', 'Centre bias prior'],
        ] as const
      ).map(([key, label]) => ({
        key,
        label,
        before: bVec[key],
        after: aVec[key],
        delta: aVec[key] - bVec[key],
      }))

      lines.push(`### ${title}`)
      lines.push('')
      lines.push('| Channel | Before (weighted score) | After (weighted score) | Signed Δ |')
      lines.push('| --- | --- | --- | --- |')
      for (const e of entries) {
        lines.push(
          `| **${e.label}** (\`${e.key}\`) | ${e.before.toFixed(4)} | ${e.after.toFixed(4)} | ${fmtSignedScore(e.delta)} |`,
        )
      }
      const bSum = entries.reduce((acc, e) => acc + e.before, 0)
      const aSum = entries.reduce((acc, e) => acc + e.after, 0)
      lines.push(
        `| **Pre-smoothing sum** | ${bSum.toFixed(4)} | ${aSum.toFixed(4)} | ${fmtSignedScore(aSum - bSum)} |`,
      )
      const ranked = [...entries].sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
      const top = ranked.filter((e) => Math.abs(e.delta) >= 1e-4).slice(0, 2)
      if (top.length > 0) {
        lines.push('')
        lines.push(
          `- **Top factor movements**: ${top.map((e) => `\`${e.key}\` (${fmtSignedScore(e.delta)})`).join(', ')}`,
        )
      }
      lines.push('')
    }

    if (hasCtaFactors && bRes.factors.cta && aRes.factors.cta) {
      renderFactorBlock('Goal CTA Region', bRes.factors.cta, aRes.factors.cta)
    }
    if (hasThiefFactors && bRes.factors.fixedThiefCell && aRes.factors.fixedThiefCell) {
      renderFactorBlock(
        fixedCellCoord,
        bRes.factors.fixedThiefCell,
        aRes.factors.fixedThiefCell,
      )
    }
  }

  // Optional Section: Measured Fixture Assertions
  if (report.fixtureChecks && report.fixtureChecks.length > 0) {
    lines.push('## Measured Fixture Assertions')
    lines.push('')
    lines.push('| Assertion ID | Actual | Condition | Status |')
    lines.push('| --- | --- | --- | --- |')
    for (const chk of report.fixtureChecks) {
      lines.push(
        `| \`${escapeMd(chk.id)}\` | ${chk.actual.toFixed(4)} | \`${chk.op} ${chk.threshold}\` | **${chk.pass ? 'PASS' : 'FAIL'}** |`,
      )
    }
    lines.push('')
  }

  // Optional Section: Accessibility Findings (ONLY when real measured findings exist; never invent)
  if (options.accessibilityFindings && options.accessibilityFindings.length > 0) {
    lines.push('## Recorded Accessibility Findings')
    lines.push('')
    lines.push('| Check ID | Source | Severity | Summary |')
    lines.push('| --- | --- | --- | --- |')
    for (const item of options.accessibilityFindings) {
      lines.push(
        `| \`${escapeMd(item.id)}\` | ${escapeMd(item.source)} | \`${item.severity}\` | ${escapeMd(item.summary)} |`,
      )
    }
    lines.push('')
  }

  // Benchmark Context & Statistical Caveats (single-source from iterationEvidence.ts)
  if (includeBenchmark) {
    const allV1Hit = fixedReplay.all.v1.top3Hit
    const allV2Hit = fixedReplay.all.v2.top3Hit
    const allV2Cap = fixedReplay.all.v2.capture
    const tuneV1Hit = fixedReplay.tuning.v1.top3Hit
    const tuneV2Hit = fixedReplay.tuning.v2.top3Hit
    const holdV1Hit = fixedReplay.holdout.v1.top3Hit
    const holdV2Hit = fixedReplay.holdout.v2.top3Hit
    const dirV2 = trackBResults.directional.v2
    const stabV2 = trackBResults.stability.v2
    const presetV2 = trackBResults.verificationPresets.v2

    lines.push('## Calibration Context & Statistical Caveats')
    lines.push('')
    lines.push(
      `- **Adopted calibration (\`${calibrationDecision.adoptedModel}\` retained, commit \`${evidenceSources.v3.commit.slice(0, 7)}\`)**: Full-data Track A selection chose incumbent \`v2\` on tie-break; none of the 8 single-parameter \`v3\` challengers met the locked Track B directional gate (\`>= ${calibrationDecision.directionalMin}\` with \`+${calibrationDecision.directionalMinLiftOverV2}\` lift over \`v2\`).`,
    )
    lines.push(
      `- **Track A — Fixed-parameter replay (\`0\` fits, descriptive; \`${replayDataset.records}\` first-click records across \`${replayDataset.screens}\` unique UI screens, commit \`${evidenceSources.replay.commit.slice(0, 7)}\`)**: \`v1 -> v2\` Top-3 Hit \`${allV1Hit.successes}/${allV1Hit.n}\` (\`${(allV1Hit.rate * 100).toFixed(1)}%\`, Wilson 95% CI \`${(allV1Hit.ci95.low * 100).toFixed(1)}%-${(allV1Hit.ci95.high * 100).toFixed(1)}%\`) -> \`${allV2Hit.successes}/${allV2Hit.n}\` (\`${(allV2Hit.rate * 100).toFixed(1)}%\`, Wilson 95% CI \`${(allV2Hit.ci95.low * 100).toFixed(1)}%-${(allV2Hit.ci95.high * 100).toFixed(1)}%\`; 8-screen equal-weight macro Hit \`3/10 -> 67/120\`, paired \`+4\` recoveries / \`-1\` regression / \`11\` ties). Top-20% Capture remained \`${allV2Cap.successes}/${allV2Cap.n}\` (\`${(allV2Cap.rate * 100).toFixed(1)}%\`, Wilson 95% CI \`${(allV2Cap.ci95.low * 100).toFixed(1)}%-${(allV2Cap.ci95.high * 100).toFixed(1)}%\`, macro \`14/15\`) for both. Historical split (\`${tuneV1Hit.n}\` tuning: \`${tuneV1Hit.successes}/${tuneV1Hit.n} -> ${tuneV2Hit.successes}/${tuneV2Hit.n}\` Hit; \`${holdV1Hit.n}\` historical holdout: \`${holdV1Hit.successes}/${holdV1Hit.n} -> ${holdV2Hit.successes}/${holdV2Hit.n}\` Hit) was visible during \`v2\` development.`,
    )
    lines.push(
      `- **Track A — 8-screen grouped outer LOOCV (selection-procedure check on inspected data)**: Excluding all sibling clicks sharing a held-out screen yielded pooled Top-3 Hit \`${groupedLoocv.top3Hit.successes}/${groupedLoocv.top3Hit.n}\` (\`${((groupedLoocv.top3Hit.successes / groupedLoocv.top3Hit.n) * 100).toFixed(1)}%\`, screen-macro \`${groupedLoocv.macroHit}\`) and Capture \`${groupedLoocv.capture.successes}/${groupedLoocv.capture.n}\` (screen-macro \`${groupedLoocv.macroCapture}\`).`,
    )
    lines.push(
      `- **Track B — Synthetic perturbation & invariance suite (\`14\` procedural pairs, \`${trackBHumanLabels}\` human click or eye-tracking labels, commit \`${evidenceSources.trackB.commit.slice(0, 7)}\`)**: Retained \`v2\` passed \`${dirV2.passed}/${dirV2.total}\` single-variable directional edits, \`${stabV2.passed}/${stabV2.total}\` scale/JPEG-80/crop stability controls, and \`${presetV2.passed}/${presetV2.total}\` verification presets (\`TB-01..04\`). Track B tests deterministic model sensitivity to isolated visual edits, not human accuracy.`,
    )
    lines.push(
      `- **Statistical & scope caveats**: At \`n = ${replayDataset.records}\`, one record shifts pooled rate by \`${(100 / replayDataset.records).toFixed(2)} pp\`; repeated records on shared screens (\`pitch-slide\` x5, \`mobile-signup\` x3, \`hackathon-page\` x3) induce within-screen correlation. Nominal Wilson 95% intervals describe marginal binomial proportions (interval overlap does not test paired differences; narrowing a 50% Wilson half-width below \`+-12 pp\` requires \`n >= 65\` independent screens with one prespecified observation each). Saliency outputs proxy low-level visual competition in the browser (\`0\` bytes uploaded) and do not replace human testing.`,
    )
    lines.push('')
  }

  return lines.join('\n')
}

/* ------------------------------------------------------------------ *
 * 1200x675 PNG Summary Card Renderer (Browser & Node Canvas 2D)
 * ------------------------------------------------------------------ */

export interface SummaryCardImageSource {
  width: number
  height: number
}

export interface SummaryCardCtx2D {
  fillStyle: unknown
  strokeStyle: unknown
  lineWidth: number
  font: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
  globalAlpha: number
  fillRect(x: number, y: number, w: number, h: number): void
  strokeRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number, maxWidth?: number): void
  measureText(text: string): { width: number }
  beginPath(): void
  closePath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void
  rect(x: number, y: number, w: number, h: number): void
  fill(): void
  stroke(): void
  clip(): void
  save(): void
  restore(): void
  setLineDash(segments: number[]): void
  drawImage(
    image: unknown,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void
}

export interface SummaryCardCanvasLike {
  width: number
  height: number
  getContext(contextId: '2d'): unknown
}

export interface SummaryCardOptions {
  beforePreview?: SummaryCardImageSource | null
  afterPreview?: SummaryCardImageSource | null
  /**
   * For bundled/preset inputs previews are shown by default. For local-upload
   * inputs, previews are omitted unless includeLocalScreenshots is explicitly true.
   */
  includeLocalScreenshots?: boolean
}

const CARD_FONT_FAMILY =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans JP', 'Helvetica Neue', Arial, sans-serif"
const CARD_MONO_FAMILY =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace"

function cardFont(size: number, weight = 400, mono = false): string {
  return `${weight} ${size}px ${mono ? CARD_MONO_FAMILY : CARD_FONT_FAMILY}`
}

function cardRoundRect(
  ctx: SummaryCardCtx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

function fillStrokeCardBox(
  ctx: SummaryCardCtx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
  lineWidth = 1,
): void {
  cardRoundRect(ctx, x, y, w, h, r)
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = lineWidth
    ctx.stroke()
  }
}

/**
 * EN + JA (CJK grapheme-safe) line wrapper using Canvas 2D measureText.
 */
function wrapMeasuredLines(
  ctx: SummaryCardCtx2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const tokens = text.match(/\S+\s*|\s+/g) ?? [text]
  const units: string[] = []
  for (const tok of tokens) {
    if (ctx.measureText(tok).width <= maxWidth || tok.length <= 1) {
      units.push(tok)
    } else {
      for (const ch of Array.from(tok)) units.push(ch)
    }
  }

  const lines: string[] = []
  let current = ''
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    const candidate = current + unit
    if (current.length > 0 && ctx.measureText(candidate.trimEnd()).width > maxWidth) {
      if (lines.length === maxLines - 1) {
        let truncated = current.trimEnd()
        while (truncated.length > 1 && ctx.measureText(truncated + '…').width > maxWidth) {
          truncated = truncated.slice(0, -1)
        }
        lines.push(truncated + '…')
        return lines
      }
      lines.push(current.trimEnd())
      current = unit.trimStart()
    } else {
      current = candidate
    }
  }
  if (current.trim().length > 0 && lines.length < maxLines) {
    lines.push(current.trimEnd())
  }
  return lines
}

function truncateToWidth(ctx: SummaryCardCtx2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let out = text
  while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) {
    out = out.slice(0, -1)
  }
  return out + '…'
}

function drawThumbnailSlot(
  ctx: SummaryCardCtx2D,
  opts: {
    x: number
    y: number
    w: number
    h: number
    title: string
    sideInput: SideInput
    sideResult: SideResult
    preview: SummaryCardImageSource | null
    showScreenshot: boolean
    accentColor: string
    showFixations: [boolean, boolean, boolean]
  },
): void {
  const {
    x,
    y,
    w,
    h,
    title,
    sideInput,
    sideResult,
    preview,
    showScreenshot,
    accentColor,
    showFixations,
  } = opts

  fillStrokeCardBox(ctx, x, y, w, h, 14, '#0B1526', '#1E293B', 1.5)

  // Slot header
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = cardFont(14, 700)
  ctx.fillStyle = accentColor
  ctx.fillText(title, x + 14, y + 23)

  ctx.font = cardFont(11, 500, true)
  ctx.fillStyle = '#CBD5E1'
  const dimLabel = `${sideInput.displaySize[0]}×${sideInput.displaySize[1]} · #${sideInput.analysisInputDigest.slice(0, 8)}`
  ctx.textAlign = 'right'
  ctx.fillText(dimLabel, x + w - 14, y + 23)

  ctx.textAlign = 'left'
  ctx.font = cardFont(12, 500)
  ctx.fillStyle = '#E2E8F0'
  const subLabel = truncateToWidth(
    ctx,
    syntheticSideLabel(sideInput, title.startsWith('Before') ? 'Before' : 'After'),
    w - 28,
  )
  ctx.fillText(subLabel, x + 14, y + 42)

  // Preview viewport box
  const vx = x + 12
  const vy = y + 52
  const vw = w - 24
  const vh = h - 98
  fillStrokeCardBox(ctx, vx, vy, vw, vh, 10, '#050B14', '#1E293B', 1)

  const srcW = Math.max(1, sideInput.displaySize[0])
  const srcH = Math.max(1, sideInput.displaySize[1])
  const pad = 8
  const availW = vw - pad * 2
  const availH = vh - pad * 2
  const scale = Math.min(availW / srcW, availH / srcH)
  const drawW = Math.max(16, Math.round(srcW * scale))
  const drawH = Math.max(16, Math.round(srcH * scale))
  const drawX = Math.round(vx + (vw - drawW) / 2)
  const drawY = Math.round(vy + (vh - drawH) / 2)

  ctx.save()
  cardRoundRect(ctx, vx + 1, vy + 1, vw - 2, vh - 2, 9)
  ctx.clip()

  if (showScreenshot && preview && preview.width > 0 && preview.height > 0) {
    ctx.drawImage(preview, drawX, drawY, drawW, drawH)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'
    ctx.lineWidth = 1
    ctx.strokeRect(drawX, drawY, drawW, drawH)
  } else {
    // Neutral schematic block for local uploads when screenshots are not opted in
    fillStrokeCardBox(ctx, drawX, drawY, drawW, drawH, 6, '#0F1A2E', '#334155', 1)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)'
    ctx.lineWidth = 1
    for (let c = 1; c < 4; c++) {
      const gx = drawX + (drawW * c) / 4
      ctx.beginPath()
      ctx.moveTo(gx, drawY)
      ctx.lineTo(gx, drawY + drawH)
      ctx.stroke()
    }
    for (let r = 1; r < 4; r++) {
      const gy = drawY + (drawH * r) / 4
      ctx.beginPath()
      ctx.moveTo(drawX, gy)
      ctx.lineTo(drawX + drawW, gy)
      ctx.stroke()
    }
    ctx.fillStyle = '#CBD5E1'
    ctx.font = cardFont(11, 600)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const msg =
      sideInput.source === 'local-upload'
        ? 'Local screenshot omitted by default'
        : 'Schematic ROI & scanpath view'
    ctx.fillText(truncateToWidth(ctx, msg, drawW - 12), drawX + drawW / 2, drawY + drawH / 2)
  }

  // Overlay Goal CTA dashed box
  if (sideInput.cta) {
    const cx = drawX + sideInput.cta.x * drawW
    const cy = drawY + sideInput.cta.y * drawH
    const cw = Math.max(6, sideInput.cta.w * drawW)
    const ch = Math.max(6, sideInput.cta.h * drawH)
    ctx.save()
    ctx.strokeStyle = '#38BDF8'
    ctx.lineWidth = 2
    ctx.setLineDash([5, 3])
    ctx.strokeRect(cx, cy, cw, ch)
    ctx.restore()
  }

  // Overlay numbered Top-3 fixation nodes
  sideResult.fixations.forEach((f, idx) => {
    if (!showFixations[idx]) return
    const fx = drawX + f.x * drawW
    const fy = drawY + f.y * drawH
    ctx.beginPath()
    ctx.arc(fx, fy, 10, 0, Math.PI * 2)
    ctx.fillStyle = '#07111F'
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#FFFFFF'
    ctx.stroke()

    ctx.fillStyle = '#FFFFFF'
    ctx.font = cardFont(11, 700)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(idx + 1), fx, fy + 0.5)
  })

  ctx.restore()

  // Bottom KPI strip inside thumbnail slot
  const stripY = y + h - 22
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.font = cardFont(12, 600)
  ctx.fillStyle = '#F8FAFC'
  ctx.fillText(`CTA Peak: ${fmtPct(sideResult.share)}`, x + 14, stripY)

  ctx.textAlign = 'right'
  ctx.font = cardFont(12, 600)
  ctx.fillStyle = '#CBD5E1'
  ctx.fillText(`Rank: ${fmtRank(sideResult.rank)}`, x + w - 14, stripY)
}

/**
 * Render a self-contained 1200x675 PNG summary card directly from the canonical
 * DecisionReportV1 snapshot (no DOM capture library or Stage screenshot dependency).
 */
export function drawDecisionReportCard(
  canvas: SummaryCardCanvasLike,
  report: DecisionReportV1,
  options: SummaryCardOptions = {},
): void {
  canvas.width = SUMMARY_CARD_WIDTH
  canvas.height = SUMMARY_CARD_HEIGHT
  const ctx = canvas.getContext('2d') as SummaryCardCtx2D | null
  if (!ctx) {
    throw new Error('BlinkLab: 2D canvas context is unavailable for summary card')
  }

  const W = SUMMARY_CARD_WIDTH
  const H = SUMMARY_CARD_HEIGHT
  const includeLocal = Boolean(options.includeLocalScreenshots)

  // Opaque dark surface (#07111F)
  ctx.globalAlpha = 1
  ctx.setLineDash([])
  ctx.fillStyle = '#07111F'
  ctx.fillRect(0, 0, W, H)

  // Top header bar
  fillStrokeCardBox(ctx, 24, 18, W - 48, 58, 14, '#0F1A2E', '#1E293B', 1.5)
  fillStrokeCardBox(ctx, 38, 30, 34, 34, 9, '#38BDF8')
  ctx.fillStyle = '#07111F'
  ctx.font = cardFont(19, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('B', 55, 48)

  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#F8FAFC'
  ctx.font = cardFont(20, 800)
  ctx.fillText('BlinkLab Decision Report', 84, 45)

  ctx.fillStyle = '#CBD5E1'
  ctx.font = cardFont(12, 500)
  const modeShort =
    report.comparison.mode === 'patches'
      ? `Current patches (${report.comparison.patches.length})`
      : report.comparison.mode === 'pair'
        ? report.comparison.fixtureId
          ? `Verification pair · ${report.comparison.fixtureId}`
          : 'Two screenshots (Before vs After)'
        : 'Model v1 (IOR 0.13) vs v2 (IOR 0.22)'
  ctx.fillText(
    `${modeShort} · Schema v${report.schemaVersion} · ${report.comparison.stress === 'glare' ? 'Outdoor glare ON' : 'Standard lighting'}`,
    84,
    63,
  )

  // Right header badge
  const modelTag =
    report.comparison.mode === 'models'
      ? `v1 -> ${report.engine.modelId} · 256 px`
      : `Model ${report.engine.modelId} (retained) · 256 px`
  ctx.font = cardFont(12, 700, true)
  const badgeW = Math.ceil(ctx.measureText(modelTag).width) + 26
  fillStrokeCardBox(
    ctx,
    W - 38 - badgeW,
    31,
    badgeW,
    32,
    8,
    '#082F49',
    '#38BDF8',
    1,
  )
  ctx.fillStyle = '#E0F2FE'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(modelTag, W - 38 - badgeW / 2, 47.5)

  // Left comparison thumbnails (2 side-by-side slots)
  const showBeforeImg =
    report.comparison.before.source !== 'local-upload' || includeLocal
  const showAfterImg =
    report.comparison.after.source !== 'local-upload' || includeLocal

  const beforeTitle =
    report.comparison.mode === 'models' ? 'Before · Model v1' : 'Before'
  const afterTitle =
    report.comparison.mode === 'models'
      ? `After · Model ${report.engine.modelId}`
      : 'After'

  drawThumbnailSlot(ctx, {
    x: 24,
    y: 88,
    w: 336,
    h: 342,
    title: beforeTitle,
    sideInput: report.comparison.before,
    sideResult: report.results.before,
    preview: options.beforePreview ?? null,
    showScreenshot: showBeforeImg,
    accentColor: '#CBD5E1',
    showFixations: report.view.showFixations,
  })

  drawThumbnailSlot(ctx, {
    x: 372,
    y: 88,
    w: 336,
    h: 342,
    title: afterTitle,
    sideInput: report.comparison.after,
    sideResult: report.results.after,
    preview: options.afterPreview ?? null,
    showScreenshot: showAfterImg,
    accentColor: '#7DD3FC',
    showFixations: report.view.showFixations,
  })

  // Right Quantitative Delta Panel
  const rx = 722
  const ry = 88
  const rw = W - 24 - rx
  const rh = 342
  fillStrokeCardBox(ctx, rx, ry, rw, rh, 14, '#0B1526', '#1E293B', 1.5)

  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#F8FAFC'
  ctx.font = cardFont(15, 700)
  ctx.fillText('Before / After / Signed Δ Summary', rx + 18, ry + 27)

  const bRes = report.results.before
  const aRes = report.results.after
  const d = report.results.delta
  const fc = report.results.fixedThiefCell
  const activeThiefDelta =
    bRes.thief === null && aRes.thief === null
      ? null
      : (aRes.thief?.share ?? 0) - (bRes.thief?.share ?? 0)

  const fixedCoord = fc
    ? thiefGridCoord(thiefRectToCell(fc.rect).col, thiefRectToCell(fc.rect).row)
    : null

  const metricRows: {
    label: string
    pairText: string
    deltaText: string
    tone: 'good' | 'bad' | 'neutral'
  }[] = [
    {
      label: 'Goal CTA peak share (primary)',
      pairText: `${fmtPct(bRes.share)} → ${fmtPct(aRes.share)}`,
      deltaText: fmtSignedPp(d.sharePp),
      tone:
        d.sharePp === null || Math.abs(d.sharePp) < 0.005
          ? 'neutral'
          : d.sharePp > 0
            ? 'good'
            : 'bad',
    },
    {
      label: 'Goal CTA pixel share (secondary)',
      pairText: `${fmtPct(bRes.pixelShare)} → ${fmtPct(aRes.pixelShare)}`,
      deltaText: fmtSignedPp(d.pixelSharePp),
      tone:
        d.pixelSharePp === null || Math.abs(d.pixelSharePp) < 0.005
          ? 'neutral'
          : d.pixelSharePp > 0
            ? 'good'
            : 'bad',
    },
    {
      label: 'Goal CTA scanpath rank (Top-3)',
      pairText: `${fmtRank(bRes.rank)} → ${fmtRank(aRes.rank)}`,
      deltaText: fmtRankDelta(d.rankSteps),
      tone:
        d.rankSteps === null || d.rankSteps === 0
          ? 'neutral'
          : d.rankSteps < 0
            ? 'good'
            : 'bad',
    },
    {
      label: 'Winning attention thief (≥ 2%)',
      pairText: `${bRes.thief ? `${bRes.thief.share.toFixed(1)}%` : 'None'} → ${aRes.thief ? `${aRes.thief.share.toFixed(1)}%` : 'None'}`,
      deltaText: fmtSignedPp(activeThiefDelta),
      tone:
        activeThiefDelta === null || Math.abs(activeThiefDelta) < 0.005
          ? 'neutral'
          : activeThiefDelta < 0
            ? 'good'
            : 'bad',
    },
    {
      label: fixedCoord
        ? `Fixed Before thief cell (${fixedCoord})`
        : 'Fixed Before thief cell',
      pairText: fc ? `${fmtPct(fc.beforeShare)} → ${fmtPct(fc.afterShare)}` : '—',
      deltaText: fmtSignedPp(d.fixedThiefCellPp),
      tone:
        d.fixedThiefCellPp === null || Math.abs(d.fixedThiefCellPp) < 0.005
          ? 'neutral'
          : d.fixedThiefCellPp < 0
            ? 'good'
            : 'bad',
    },
  ]

  metricRows.forEach((row, idx) => {
    const rowY = ry + 42 + idx * 58
    fillStrokeCardBox(ctx, rx + 14, rowY, rw - 28, 50, 10, '#07111F', '#1E293B', 1)

    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#CBD5E1'
    ctx.font = cardFont(12, 600)
    ctx.fillText(truncateToWidth(ctx, row.label, rw - 170), rx + 26, rowY + 19)

    ctx.fillStyle = '#F8FAFC'
    ctx.font = cardFont(13, 700, true)
    ctx.fillText(truncateToWidth(ctx, row.pairText, rw - 170), rx + 26, rowY + 39)

    // Signed delta pill (high contrast + explicit sign/text)
    const pillFill =
      row.tone === 'good' ? '#064E3B' : row.tone === 'bad' ? '#4C0519' : '#1E293B'
    const pillStroke =
      row.tone === 'good' ? '#34D399' : row.tone === 'bad' ? '#FB7185' : '#475569'
    const pillText =
      row.tone === 'good' ? '#D1FAE5' : row.tone === 'bad' ? '#FFE4E6' : '#F1F5F9'

    ctx.font = cardFont(12, 700, true)
    const pw = Math.max(96, Math.ceil(ctx.measureText(row.deltaText).width) + 20)
    const px = rx + rw - 24 - pw
    const py = rowY + 11
    fillStrokeCardBox(ctx, px, py, pw, 28, 7, pillFill, pillStroke, 1)
    ctx.fillStyle = pillText
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(row.deltaText, px + pw / 2, py + 14.5)
  })

  // Middle strip: Left = Engine weights & provenance, Right = Factors / Fixture checks / Scanpath shifts
  const my = 442
  const mh = 122
  fillStrokeCardBox(ctx, 24, my, 684, mh, 14, '#0B1526', '#1E293B', 1.5)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#F8FAFC'
  ctx.font = cardFont(14, 700)
  ctx.fillText('Engine Parameters & SHA-256 Reproducibility', 40, my + 24)

  const p = report.engine.params
  ctx.fillStyle = '#CBD5E1'
  ctx.font = cardFont(11.5, 600, true)
  const engineLine = `rev=${report.engine.revision} · model=${report.engine.modelId} · metrics v${report.engine.metricsVersion} · ${report.engine.analysisBox} px`
  ctx.fillText(truncateToWidth(ctx, engineLine, 652), 40, my + 44)
  ctx.font = cardFont(11.5, 500)
  const weightsLine = `contrast=${p.contrast} color=${p.color} edge=${p.edge} text=${p.text} center=${p.center} smooth=${p.smooth} iorRadius=${p.iorRadius}`
  ctx.fillText(truncateToWidth(ctx, weightsLine, 652), 40, my + 62)
  ctx.font = cardFont(12, 500)
  ctx.fillStyle = '#E2E8F0'
  const bShort = report.comparison.before.analysisInputDigest.slice(0, 16)
  const aShort = report.comparison.after.analysisInputDigest.slice(0, 16)
  const digestLine =
    bShort === aShort
      ? `Base RGBA SHA-256: ${bShort}… (shared Before & After working buffer)`
      : `Before SHA-256: ${bShort}… · After SHA-256: ${aShort}…`
  ctx.fillText(truncateToWidth(ctx, digestLine, 652), 40, my + 84)

  ctx.fillStyle = '#CBD5E1'
  ctx.font = cardFont(11, 500)
  const privacyLine =
    report.comparison.before.source === 'local-upload' ||
    report.comparison.after.source === 'local-upload'
      ? includeLocal
        ? 'Local upload notice: screenshots included by explicit user opt-in; local filenames omitted from all exports.'
        : 'Privacy guard: local screenshot pixels and filenames omitted by default; SHA-256 digest enables fail-closed re-attach.'
      : report.comparison.mode === 'patches' &&
          report.comparison.before.source === 'legacy-preset'
        ? 'Stock preset note: Stage displays Predict typography; worker scores canonical 256 px original-art analysis PNGs.'
        : 'Bundled synthetic input: deterministic replay verified from allowlisted asset registry within 1e-6 tolerance.'
  ctx.fillText(truncateToWidth(ctx, privacyLine, 652), 40, my + 106)

  // Right middle box: Factor deltas if available, else Fixture checks, else Scanpath 1-2-3 shift
  fillStrokeCardBox(ctx, rx, my, rw, mh, 14, '#0B1526', '#1E293B', 1.5)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#F8FAFC'
  ctx.font = cardFont(14, 700)

  if (report.fixtureChecks && report.fixtureChecks.length > 0) {
    const passCount = report.fixtureChecks.filter((c) => c.pass).length
    ctx.fillText(
      `Fixture Assertions (${passCount}/${report.fixtureChecks.length} PASS)`,
      rx + 18,
      my + 24,
    )
    report.fixtureChecks.slice(0, 3).forEach((chk, idx) => {
      const cy = my + 48 + idx * 23
      ctx.font = cardFont(11, 600, true)
      ctx.fillStyle = chk.pass ? '#A7F3D0' : '#FECDD3'
      const line = `${chk.pass ? 'PASS' : 'FAIL'} · ${chk.id}: ${chk.actual.toFixed(2)} (${chk.op} ${chk.threshold})`
      ctx.fillText(truncateToWidth(ctx, line, rw - 36), rx + 18, cy)
    })
  } else if (bRes.factors.cta && aRes.factors.cta) {
    ctx.fillText('Goal CTA Pre-Smoothing Factor Δ', rx + 18, my + 24)
    const keys = ['contrast', 'color', 'edge', 'text', 'center'] as const
    keys.forEach((k, idx) => {
      const col = idx % 3
      const row = Math.floor(idx / 3)
      const cx = rx + 18 + col * 142
      const cy = my + 52 + row * 34
      const dv = aRes.factors.cta![k] - bRes.factors.cta![k]
      ctx.font = cardFont(11, 600)
      ctx.fillStyle = '#CBD5E1'
      ctx.fillText(k, cx, cy)
      ctx.font = cardFont(12, 700, true)
      ctx.fillStyle = '#F8FAFC'
      ctx.fillText(fmtSignedScore(dv, 3), cx, cy + 16)
    })
  } else {
    ctx.fillText('Predicted Scanpath Shift (1 → 2 → 3)', rx + 18, my + 24)
    const diag = Math.hypot(Math.max(1, bRes.mapSize[0]), Math.max(1, bRes.mapSize[1]))
    for (let i = 0; i < 3; i++) {
      const bf = bRes.fixations[i]
      const af = aRes.fixations[i]
      const cy = my + 50 + i * 24
      ctx.font = cardFont(12, 600, true)
      ctx.fillStyle = '#E2E8F0'
      let rowStr = `#${i + 1}: —`
      if (bf && af) {
        const diagPct =
          (Math.hypot(
            (af.x - bf.x) * bRes.mapSize[0],
            (af.y - bf.y) * bRes.mapSize[1],
          ) /
            diag) *
          100
        const ctaHit = isPointInRectReport(af.x, af.y, report.comparison.after.cta)
          ? ' [In CTA]'
          : ''
        rowStr = `#${i + 1}: (${(bf.x * 100).toFixed(0)}%,${(bf.y * 100).toFixed(0)}%) → (${(af.x * 100).toFixed(0)}%,${(af.y * 100).toFixed(0)}%) · ${diagPct.toFixed(1)}% diag${ctaHit}`
      }
      ctx.fillText(truncateToWidth(ctx, rowStr, rw - 36), rx + 18, cy)
    }
  }

  // Footer statistical & proxy-salience caveat
  const fy = 576
  const fh = H - 16 - fy
  fillStrokeCardBox(ctx, 24, fy, W - 48, fh, 12, '#0A1322', '#1E293B', 1)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = cardFont(11.5, 500)
  ctx.fillStyle = '#CBD5E1'

  const caveatText =
    `Caveat: Deterministic bottom-up feature salience proxy computed locally (0 bytes uploaded); predicted fixations are model outputs, not human eye-tracking. ` +
    `Calibration: Track A fixed replay v1→v2 Top-3 Hit ${fixedReplay.all.v1.top3Hit.successes}/${replayDataset.records}→${fixedReplay.all.v2.top3Hit.successes}/${replayDataset.records} (Capture ${fixedReplay.all.v2.capture.successes}/${replayDataset.records}) across ${replayDataset.screens} screens ` +
    `(1 record = ${(100 / replayDataset.records).toFixed(2)} pp, shared-screen correlation; 8-screen grouped LOOCV ${groupedLoocv.top3Hit.successes}/${groupedLoocv.top3Hit.n}). Track B: 14 synthetic pairs (${trackBHumanLabels} human labels; v2 ${trackBResults.directional.v2.passed}/${trackBResults.directional.v2.total} directional, ${trackBResults.stability.v2.passed}/${trackBResults.stability.v2.total} stability).`

  const wrapped = wrapMeasuredLines(ctx, caveatText, W - 80, 3)
  wrapped.forEach((line, idx) => {
    ctx.fillText(line, 40, fy + 23 + idx * 20)
  })
}
