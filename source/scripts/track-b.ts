/**
 * Deterministic Track B assertion runner for BlinkLab v1 and v2.
 *
 * Loads test-data/track-b/manifest.json and its 28 canonical working PNGs,
 * computes P (heatmap pixel-mass share), S (selected peak-mass share),
 * r (Top-3 half-open ROI fixation rank, 4 = unranked), F_L (pre-smoothing
 * weighted luminance contrast mean, verified via exact Float32 heatmap
 * reconstruction and 5-factor sum parity), and stability transform metrics,
 * evaluates all NEON-20261222-CHECKPOINT-04 Q4 Option A assertions, and writes
 * deterministic JSON via atomic sibling temp-file rename.
 *
 * Run from blinklab/source:
 *   node scripts/track-b.ts
 *   node scripts/track-b.ts --out <path> [--manifest <path>]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  computeSaliency,
  downscaleToWidth,
  type EngineImage,
  type Fixation,
  type NormRect,
  type SaliencyParams,
} from '../src/engine/saliency.ts'
import { V1_SNAPSHOT_PARAMS, V2_SNAPSHOT_PARAMS } from './benchmark.ts'
import type {
  ManifestAssertion,
  ManifestPair,
  ManifestRoi,
  TrackBManifest,
} from './generate-track-b.ts'

export const TRACK_B_RESULTS_SCHEMA_VERSION = 1

const DEFAULT_MANIFEST_URL = new URL('../../test-data/track-b/manifest.json', import.meta.url)
const DEFAULT_OUT_URL = new URL('../benchmark/track-b-v1-v2.json', import.meta.url)

export interface FactorBreakdownVector {
  contrast: number
  color: number
  edge: number
  text: number
  center: number
}

export interface RoiMeasurement {
  roiId: string
  label: string
  mapBounds: [number, number, number, number]
  mapPixelCount: number
  P: number
  S: number
  r: 1 | 2 | 3 | 4
  F_L: number
  factors: FactorBreakdownVector
  preSmoothingRawMean: number
  factorSumAbsError: number
  absolutePixelMass: number
  absolutePeakMass: number
}

export interface SideEvaluation {
  assetId: string
  mapSize: [number, number]
  totalPixelMass: number
  totalPeakMass: number
  fixationCount: number
  fixations: Fixation[]
  rois: Record<string, RoiMeasurement>
  gridMaxFactorSumAbsError: number
}

export interface AssertionEvaluation {
  id: string
  clause: string
  metric: ManifestAssertion['metric']
  roiId: string | null
  op: ManifestAssertion['op']
  threshold: number
  unit: ManifestAssertion['unit']
  integerExact: boolean
  actual: number
  pass: boolean
}

export interface StabilityDiagnostics {
  fixationDriftsDiag?: number[]
  maxFixationDriftDiag?: number
  heatmapCosine?: number
  alignedOverlapCosine?: number
  alignedOverlapMatchedSamples?: number
}

export interface PairModelEvaluation {
  pass: boolean
  passedAssertions: number
  totalAssertions: number
  failedAssertionIds: string[]
  sideA: SideEvaluation
  sideB: SideEvaluation
  deltas: Record<
    string,
    {
      deltaP: number
      deltaS: number
      deltaRank: number
      deltaFL: number
    }
  >
  stabilityDiagnostics: StabilityDiagnostics | null
  assertions: AssertionEvaluation[]
}

export interface SubsetCountSummary {
  passed: number
  total: number
  rate: number
  passedIds: string[]
  failedIds: string[]
}

export interface ModelTrackBSummary {
  all: SubsetCountSummary
  directional: SubsetCountSummary
  stability: SubsetCountSummary
  verificationPresets: SubsetCountSummary
  factorSumCheck: {
    checkedRegions: number
    maxAbsError: number
    tolerance: number
    pass: boolean
  }
}

export interface TrackBBenchmarkDocument {
  schemaVersion: number
  decisionPacketId: 'NEON-20261222-CHECKPOINT-04'
  decisionRuleOption: 'A'
  dataset: {
    track: 'B'
    manifestSha256: string
    pairCount: number
    directionalCount: number
    stabilityCount: number
    verificationPresetCount: number
    humanLabels: 0
  }
  scoring: {
    analysisBoxPx: number
    floatTolerance: number
    unrankedFixationRank: 4
    signedDeltaConvention: 'B_minus_A'
  }
  models: {
    v1: SaliencyParams
    v2: SaliencyParams
  }
  summary: {
    v1: ModelTrackBSummary
    v2: ModelTrackBSummary
    comparisonV1ToV2: {
      directionalPassDelta: number
      stabilityPassDelta: number
      presetPassDelta: number
      directionalGainedIds: string[]
      directionalLostIds: string[]
      directionalTiedPassIds: string[]
      directionalTiedFailIds: string[]
      v2DirectionalAtLeast10Of11: boolean
      neonQ3OptionACeilingImplication: string
    }
  }
  pairs: {
    id: string
    slug: string
    category: ManifestPair['category']
    isVerificationPreset: boolean
    presetName: string | null
    theme: ManifestPair['theme']
    archetype: string
    edit: ManifestPair['edit']
    thresholdNote?: string
    v1: PairModelEvaluation
    v2: PairModelEvaluation
  }[]
}

/* ------------------------------------------------------------------ *
 * Exact Float32 pre-smoothing channel mirror (verified bit-identical to saliency.ts)
 * ------------------------------------------------------------------ */

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
const lum = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src.slice()
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  const norm = 1 / (2 * r + 1)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let acc = src[row] * (r + 1)
    for (let x = 1; x <= r; x++) acc += src[row + Math.min(x, w - 1)]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc * norm
      const add = src[row + Math.min(x + r + 1, w - 1)]
      const sub = src[row + Math.max(x - r, 0)]
      acc += add - sub
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = tmp[x] * (r + 1)
    for (let y = 1; y <= r; y++) acc += tmp[Math.min(y, h - 1) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc * norm
      const add = tmp[Math.min(y + r + 1, h - 1) * w + x]
      const sub = tmp[Math.max(y - r, 0) * w + x]
      acc += add - sub
    }
  }
  return out
}

function blurTwice(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src.slice()
  return boxBlur(boxBlur(src, w, h, r), w, h, r)
}

function normalizePercentile(src: Float32Array, pct = 0.99): Float32Array {
  const n = src.length
  let max = 0
  for (let i = 0; i < n; i++) if (src[i] > max) max = src[i]
  const out = new Float32Array(n)
  if (max <= 0) return out
  const bins = new Uint32Array(1024)
  for (let i = 0; i < n; i++) {
    const b = (src[i] / max) * 1023
    bins[b > 1023 ? 1023 : b | 0]++
  }
  const target = n * pct
  let acc = 0
  let bin = 0
  for (; bin < 1024; bin++) {
    acc += bins[bin]
    if (acc >= target) break
  }
  const thr = Math.max((bin + 1) / 1023, 1e-6) * max
  for (let i = 0; i < n; i++) out[i] = clamp01(src[i] / thr)
  return out
}

function normalizeSharp(src: Float32Array, gamma: number): Float32Array {
  const n = src.length
  let max = 0
  for (let i = 0; i < n; i++) if (src[i] > max) max = src[i]
  const out = new Float32Array(n)
  if (max <= 0) return out
  const inv = 1 / max
  for (let i = 0; i < n; i++) {
    const t = src[i] * inv
    out[i] = t <= 0 ? 0 : Math.pow(t, gamma)
  }
  return out
}

interface PreSmoothingChannels {
  w: number
  h: number
  contrast: Float32Array
  color: Float32Array
  edge: Float32Array
  text: Float32Array
  center: Float32Array
}

function extractPreSmoothingChannels(
  img: EngineImage,
  mapWidth = 256,
): PreSmoothingChannels {
  const base = downscaleToWidth(img, mapWidth)
  const w = base.width
  const h = base.height
  const n = w * h
  const L = new Float32Array(n)
  const L2 = new Float32Array(n)
  const rg = new Float32Array(n)
  const by = new Float32Array(n)
  const data = base.data

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const l = lum(r, g, b)
    L[p] = l
    L2[p] = l * l
    const o = (r + g) / 2
    rg[p] = (r - g) / 255
    by[p] = (b - o) / 255
  }

  const radii = [2, 5, 10]
  const weights = [0.45, 0.33, 0.22]
  const contrast = new Float32Array(n)
  const meanSmall = boxBlur(L, w, h, radii[0])
  const meanLarge = boxBlur(L, w, h, radii[2])
  for (let s = 0; s < radii.length; s++) {
    const r = radii[s]
    const mean = s === 0 ? meanSmall : s === 2 ? meanLarge : boxBlur(L, w, h, r)
    const mean2 = boxBlur(L2, w, h, r)
    const std = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const v = mean2[i] - mean[i] * mean[i]
      std[i] = v > 0 ? Math.sqrt(v) : 0
    }
    const norm = normalizePercentile(std)
    for (let i = 0; i < n; i++) contrast[i] += weights[s] * norm[i]
  }
  const cs = new Float32Array(n)
  for (let i = 0; i < n; i++) cs[i] = Math.abs(meanSmall[i] - meanLarge[i])
  const csNorm = normalizePercentile(cs)
  for (let i = 0; i < n; i++) contrast[i] += 0.35 * csNorm[i]

  const rgRaw = new Float32Array(n)
  const byRaw = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    rgRaw[i] = Math.abs(rg[i])
    byRaw[i] = Math.abs(by[i])
  }
  const rgBlur = boxBlur(rg, w, h, 6)
  const byBlur = boxBlur(by, w, h, 6)
  const color = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    color[i] = rgRaw[i] + byRaw[i] + Math.abs(rg[i] - rgBlur[i]) + Math.abs(by[i] - byBlur[i])
  }
  const colorNorm = normalizePercentile(color)

  const sobel = new Float32Array(n)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const tl = L[i - w - 1]
      const t = L[i - w]
      const tr = L[i - w + 1]
      const l = L[i - 1]
      const r = L[i + 1]
      const bl = L[i + w - 1]
      const b = L[i + w]
      const br = L[i + w + 1]
      const gx = tl + 2 * l + bl - (tr + 2 * r + br)
      const gy = tl + 2 * t + tr - (bl + 2 * b + br)
      sobel[i] = Math.sqrt(gx * gx + gy * gy)
    }
  }
  const edgeNorm = normalizePercentile(sobel)
  const textRaw = blurTwice(sobel, w, h, 7)
  const textNorm = normalizePercentile(textRaw)

  const center = new Float32Array(n)
  const aspect = w / Math.max(1, h)
  for (let y = 0; y < h; y++) {
    const ny = y / Math.max(1, h - 1) - 0.5
    for (let x = 0; x < w; x++) {
      const nx = (x / Math.max(1, w - 1) - 0.5) * aspect
      center[y * w + x] = Math.exp(-(nx * nx + ny * ny) / (2 * 0.22 * 0.22))
    }
  }

  return {
    w,
    h,
    contrast,
    color: colorNorm,
    edge: edgeNorm,
    text: textNorm,
    center,
  }
}

function buildRawAndVerifyParity(
  ch: PreSmoothingChannels,
  weights: SaliencyParams,
  expectedHeatmap: Float32Array,
  label: string,
): Float32Array {
  const n = ch.w * ch.h
  if (expectedHeatmap.length !== n) {
    throw new Error(`${label}: heatmap length mismatch (${expectedHeatmap.length} !== ${n})`)
  }
  const raw = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    raw[i] =
      weights.contrast * ch.contrast[i] +
      weights.color * ch.color[i] +
      weights.edge * ch.edge[i] +
      weights.text * ch.text[i] +
      weights.center * ch.center[i]
  }
  const smoothed = blurTwice(raw, ch.w, ch.h, Math.max(1, Math.round(weights.smooth)))
  const reconstructed = normalizeSharp(smoothed, 1.7)
  for (let i = 0; i < n; i++) {
    if (reconstructed[i] !== expectedHeatmap[i]) {
      throw new Error(
        `${label}: pre-smoothing channel reconstruction diverged from computeSaliency at pixel ${i}`,
      )
    }
  }
  return raw
}

/* ------------------------------------------------------------------ *
 * Metric computation helpers
 * ------------------------------------------------------------------ */

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

async function loadWorkingPng(
  filePath: string,
  expectedSha256: string,
  expectedSize: [number, number],
  label: string,
): Promise<EngineImage> {
  if (!existsSync(filePath)) {
    throw new Error(`${label}: missing working PNG at ${filePath}`)
  }
  const buf = readFileSync(filePath)
  const actualSha = sha256Hex(buf)
  if (actualSha !== expectedSha256) {
    throw new Error(`${label}: SHA-256 mismatch (expected ${expectedSha256}, got ${actualSha})`)
  }
  const decoded = await loadImage(buf)
  if (decoded.width !== expectedSize[0] || decoded.height !== expectedSize[1]) {
    throw new Error(
      `${label}: working size mismatch (expected ${expectedSize[0]}x${expectedSize[1]}, got ${decoded.width}x${decoded.height})`,
    )
  }
  const canvas = createCanvas(decoded.width, decoded.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(decoded, 0, 0)
  const imgData = ctx.getImageData(0, 0, decoded.width, decoded.height)
  return {
    width: decoded.width,
    height: decoded.height,
    data: new Uint8ClampedArray(imgData.data),
  }
}

export function computeFixationRank(
  fixations: readonly Fixation[],
  norm: NormRect,
): 1 | 2 | 3 | 4 {
  const maxRank = Math.min(3, fixations.length)
  for (let k = 0; k < maxRank; k++) {
    const f = fixations[k]
    if (f.x >= norm.x && f.x < norm.x + norm.w && f.y >= norm.y && f.y < norm.y + norm.h) {
      return (k + 1) as 1 | 2 | 3
    }
  }
  return 4
}

function computeRegionFactors(
  ch: PreSmoothingChannels,
  raw: Float32Array,
  weights: SaliencyParams,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  tolerance: number,
  label: string,
): {
  factors: FactorBreakdownVector
  rawMean: number
  sumAbsError: number
  pixelCount: number
} {
  const pixelCount = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
  if (pixelCount <= 0) {
    throw new Error(`${label}: empty map region [${x0},${y0},${x1},${y1}]`)
  }
  let sContrast = 0
  let sColor = 0
  let sEdge = 0
  let sText = 0
  let sCenter = 0
  let sRaw = 0

  for (let y = y0; y < y1; y++) {
    const row = y * ch.w
    for (let x = x0; x < x1; x++) {
      const i = row + x
      sContrast += weights.contrast * ch.contrast[i]
      sColor += weights.color * ch.color[i]
      sEdge += weights.edge * ch.edge[i]
      sText += weights.text * ch.text[i]
      sCenter += weights.center * ch.center[i]
      sRaw += raw[i]
    }
  }

  const factors: FactorBreakdownVector = {
    contrast: sContrast / pixelCount,
    color: sColor / pixelCount,
    edge: sEdge / pixelCount,
    text: sText / pixelCount,
    center: sCenter / pixelCount,
  }
  const rawMean = sRaw / pixelCount
  const factorSum =
    factors.contrast + factors.color + factors.edge + factors.text + factors.center
  const sumAbsError = Math.abs(factorSum - rawMean)

  if (!Number.isFinite(sumAbsError) || sumAbsError > tolerance) {
    throw new Error(
      `${label}: 5-factor sum (${factorSum}) diverged from pre-smoothing raw mean (${rawMean}) by ${sumAbsError}`,
    )
  }

  return { factors, rawMean, sumAbsError, pixelCount }
}

function evaluateSide(
  img: EngineImage,
  ch: PreSmoothingChannels,
  assetId: string,
  rois: readonly ManifestRoi[],
  sideKey: 'A' | 'B',
  includeOutsideModal: boolean,
  weights: SaliencyParams,
  tolerance: number,
): {
  evaluation: SideEvaluation
  heatmap: Float32Array
  checkedFactorRegions: number
  maxFactorSumError: number
} {
  // Full-frame call yields authoritative map, fixations, and total peak-mass denominator
  const fullRes = computeSaliency(img, {
    cta: { x: 0, y: 0, w: 1, h: 1 },
    params: weights,
  })
  const mw = fullRes.mapWidth
  const mh = fullRes.mapHeight
  const heatmap = fullRes.heatmap

  let totalPixelMass = 0
  for (let i = 0; i < heatmap.length; i++) {
    if (!Number.isFinite(heatmap[i])) {
      throw new Error(`${assetId}: non-finite heatmap value at index ${i}`)
    }
    totalPixelMass += heatmap[i]
  }
  const totalPeakMass = fullRes.ctaMass
  if (!(totalPixelMass > 0) || !Number.isFinite(totalPixelMass)) {
    throw new Error(`${assetId}: non-positive total heatmap pixel mass (${totalPixelMass})`)
  }
  if (!(totalPeakMass > 0) || !Number.isFinite(totalPeakMass)) {
    throw new Error(`${assetId}: non-positive total peak mass (${totalPeakMass})`)
  }

  const raw = buildRawAndVerifyParity(ch, weights, heatmap, assetId)

  let checkedFactorRegions = 0
  let maxFactorSumError = 0

  // Verify 4x4 thief-grid cell 5-factor sums
  let gridMaxFactorSumAbsError = 0
  for (let cy = 0; cy < 4; cy++) {
    for (let cx = 0; cx < 4; cx++) {
      const gx0 = Math.floor((cx * mw) / 4)
      const gx1 = Math.floor(((cx + 1) * mw) / 4)
      const gy0 = Math.floor((cy * mh) / 4)
      const gy1 = Math.floor(((cy + 1) * mh) / 4)
      const gCheck = computeRegionFactors(
        ch,
        raw,
        weights,
        gx0,
        gx1,
        gy0,
        gy1,
        tolerance,
        `${assetId}:grid(${cx},${cy})`,
      )
      checkedFactorRegions++
      if (gCheck.sumAbsError > gridMaxFactorSumAbsError) {
        gridMaxFactorSumAbsError = gCheck.sumAbsError
      }
      if (gCheck.sumAbsError > maxFactorSumError) {
        maxFactorSumError = gCheck.sumAbsError
      }
    }
  }

  const roiMap: Record<string, RoiMeasurement> = {}

  for (const roi of rois) {
    const norm = sideKey === 'A' ? roi.normA : roi.normB
    const roiRes = computeSaliency(img, { cta: norm, params: weights })

    const x0 = Math.max(0, Math.floor(norm.x * mw))
    const x1 = Math.min(mw, Math.ceil((norm.x + norm.w) * mw))
    const y0 = Math.max(0, Math.floor(norm.y * mh))
    const y1 = Math.min(mh, Math.ceil((norm.y + norm.h) * mh))

    let insidePixelMass = 0
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) insidePixelMass += heatmap[y * mw + x]
    }
    const localP = (insidePixelMass / totalPixelMass) * 100
    if (Math.abs(localP - roiRes.ctaPixelShare) > 1e-11) {
      throw new Error(`${assetId}:${roi.id}: ctaPixelShare parity mismatch`)
    }

    const fCheck = computeRegionFactors(
      ch,
      raw,
      weights,
      x0,
      x1,
      y0,
      y1,
      tolerance,
      `${assetId}:roi(${roi.id})`,
    )
    checkedFactorRegions++
    if (fCheck.sumAbsError > maxFactorSumError) {
      maxFactorSumError = fCheck.sumAbsError
    }

    const rank = computeFixationRank(fullRes.fixations, norm)

    roiMap[roi.id] = {
      roiId: roi.id,
      label: roi.label,
      mapBounds: [x0, y0, x1 - x0, y1 - y0],
      mapPixelCount: fCheck.pixelCount,
      P: roiRes.ctaPixelShare,
      S: roiRes.ctaShare,
      r: rank,
      F_L: fCheck.factors.contrast,
      factors: fCheck.factors,
      preSmoothingRawMean: fCheck.rawMean,
      factorSumAbsError: fCheck.sumAbsError,
      absolutePixelMass: insidePixelMass,
      absolutePeakMass: roiRes.ctaMass,
    }
  }

  if (includeOutsideModal) {
    const modal = roiMap['modal']
    if (!modal) {
      throw new Error(`${assetId}: TB-10 missing "modal" ROI for complement computation`)
    }
    const [mx0, my0, mwBox, mhBox] = modal.mapBounds
    const mx1 = mx0 + mwBox
    const my1 = my0 + mhBox
    let outPixelMass = 0
    let outCount = 0
    let sContrast = 0
    let sColor = 0
    let sEdge = 0
    let sText = 0
    let sCenter = 0
    let sRaw = 0

    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        if (x >= mx0 && x < mx1 && y >= my0 && y < my1) continue
        const idx = y * mw + x
        outPixelMass += heatmap[idx]
        sContrast += weights.contrast * ch.contrast[idx]
        sColor += weights.color * ch.color[idx]
        sEdge += weights.edge * ch.edge[idx]
        sText += weights.text * ch.text[idx]
        sCenter += weights.center * ch.center[idx]
        sRaw += raw[idx]
        outCount++
      }
    }
    if (outCount <= 0) {
      throw new Error(`${assetId}: empty outsideModal complement`)
    }
    const outP = (outPixelMass / totalPixelMass) * 100
    if (Math.abs(outP - (100 - modal.P)) > 1e-10) {
      throw new Error(`${assetId}: outsideModal P (${outP}) !== 100 - modal.P (${100 - modal.P})`)
    }
    const outPeakMass = Math.max(0, totalPeakMass - modal.absolutePeakMass)
    const outS = (outPeakMass / totalPeakMass) * 100
    const factors: FactorBreakdownVector = {
      contrast: sContrast / outCount,
      color: sColor / outCount,
      edge: sEdge / outCount,
      text: sText / outCount,
      center: sCenter / outCount,
    }
    const rawMean = sRaw / outCount
    const sumErr = Math.abs(
      factors.contrast + factors.color + factors.edge + factors.text + factors.center - rawMean,
    )
    if (sumErr > tolerance) {
      throw new Error(`${assetId}: outsideModal 5-factor sum error ${sumErr} > ${tolerance}`)
    }
    checkedFactorRegions++
    if (sumErr > maxFactorSumError) maxFactorSumError = sumErr

    let outRank: 1 | 2 | 3 | 4 = 4
    const modalRoi = rois.find((r) => r.id === 'modal')!
    const modalNorm = sideKey === 'A' ? modalRoi.normA : modalRoi.normB
    for (let k = 0; k < Math.min(3, fullRes.fixations.length); k++) {
      const f = fullRes.fixations[k]
      const insideModal =
        f.x >= modalNorm.x &&
        f.x < modalNorm.x + modalNorm.w &&
        f.y >= modalNorm.y &&
        f.y < modalNorm.y + modalNorm.h
      if (!insideModal) {
        outRank = (k + 1) as 1 | 2 | 3
        break
      }
    }

    roiMap['outsideModal'] = {
      roiId: 'outsideModal',
      label: 'Outside Modal Complement',
      mapBounds: [0, 0, mw, mh],
      mapPixelCount: outCount,
      P: outP,
      S: outS,
      r: outRank,
      F_L: factors.contrast,
      factors,
      preSmoothingRawMean: rawMean,
      factorSumAbsError: sumErr,
      absolutePixelMass: outPixelMass,
      absolutePeakMass: outPeakMass,
    }
  }

  return {
    evaluation: {
      assetId,
      mapSize: [mw, mh],
      totalPixelMass,
      totalPeakMass,
      fixationCount: fullRes.fixations.length,
      fixations: fullRes.fixations.map((f) => ({ x: f.x, y: f.y, value: f.value })),
      rois: roiMap,
      gridMaxFactorSumAbsError,
    },
    heatmap,
    checkedFactorRegions,
    maxFactorSumError,
  }
}

export function computeHeatmapCosine(mapA: Float32Array, mapB: Float32Array, label: string): number {
  if (mapA.length !== mapB.length || mapA.length === 0) {
    throw new Error(`${label}: cosine requires equal non-empty map arrays`)
  }
  let dot = 0
  let normA2 = 0
  let normB2 = 0
  for (let i = 0; i < mapA.length; i++) {
    const a = mapA[i]
    const b = mapB[i]
    dot += a * b
    normA2 += a * a
    normB2 += b * b
  }
  if (!(normA2 > 0) || !(normB2 > 0)) {
    throw new Error(`${label}: zero heatmap norm in cosine similarity`)
  }
  const cos = dot / (Math.sqrt(normA2) * Math.sqrt(normB2))
  if (!Number.isFinite(cos)) {
    throw new Error(`${label}: non-finite cosine similarity`)
  }
  return cos
}

export function computeAlignedOverlapCosine(
  mapA: Float32Array,
  sizeMapA: [number, number],
  origSizeA: [number, number],
  mapB: Float32Array,
  sizeMapB: [number, number],
  origSizeB: [number, number],
  shiftOriginalPx: [number, number],
  label: string,
): { cosine: number; matchedSamples: number } {
  const [mwA, mhA] = sizeMapA
  const [mwB, mhB] = sizeMapB
  const [wA, hA] = origSizeA
  const [wB, hB] = origSizeB
  const [shiftX, shiftY] = shiftOriginalPx

  let dot = 0
  let normA2 = 0
  let normB2 = 0
  let matchedSamples = 0

  for (let iy = 0; iy < mhA; iy++) {
    const origYA = ((iy + 0.5) / mhA) * hA
    const origYB = origYA - shiftY
    const by = (origYB / hB) * mhB - 0.5
    if (by < 0 || by > mhB - 1) continue

    const y0 = Math.floor(by)
    const y1 = Math.min(mhB - 1, y0 + 1)
    const ty = by - y0

    for (let ix = 0; ix < mwA; ix++) {
      const origXA = ((ix + 0.5) / mwA) * wA
      const origXB = origXA - shiftX
      const bx = (origXB / wB) * mwB - 0.5
      if (bx < 0 || bx > mwB - 1) continue

      const x0 = Math.floor(bx)
      const x1 = Math.min(mwB - 1, x0 + 1)
      const tx = bx - x0

      const v00 = mapB[y0 * mwB + x0]
      const v10 = mapB[y0 * mwB + x1]
      const v01 = mapB[y1 * mwB + x0]
      const v11 = mapB[y1 * mwB + x1]
      const top = (1 - tx) * v00 + tx * v10
      const bot = (1 - tx) * v01 + tx * v11
      const valB = (1 - ty) * top + ty * bot
      const valA = mapA[iy * mwA + ix]

      dot += valA * valB
      normA2 += valA * valA
      normB2 += valB * valB
      matchedSamples++
    }
  }

  if (matchedSamples <= 0) {
    throw new Error(`${label}: aligned overlap produced 0 matched samples`)
  }
  if (!(normA2 > 0) || !(normB2 > 0)) {
    throw new Error(`${label}: aligned overlap produced zero norm`)
  }
  const cosine = dot / (Math.sqrt(normA2) * Math.sqrt(normB2))
  if (!Number.isFinite(cosine)) {
    throw new Error(`${label}: non-finite aligned overlap cosine`)
  }
  return { cosine, matchedSamples }
}

function checkOperator(
  actual: number,
  op: ManifestAssertion['op'],
  threshold: number,
  integerExact: boolean,
  epsilon: number,
): boolean {
  if (!Number.isFinite(actual) || !Number.isFinite(threshold)) return false
  if (integerExact) {
    if (!Number.isInteger(actual) || !Number.isInteger(threshold)) return false
    if (op === '<=') return actual <= threshold
    if (op === '>=') return actual >= threshold
    return actual === threshold
  }
  if (op === '<=') return actual <= threshold + epsilon
  if (op === '>=') return actual >= threshold - epsilon
  return Math.abs(actual - threshold) <= epsilon
}

function verifyDisjointPillBoundsOnSide(
  pairId: string,
  side: SideEvaluation,
  pillIds: readonly string[],
): void {
  const boxes = pillIds.map((id) => {
    const r = side.rois[id]
    if (!r) throw new Error(`${pairId}: missing pill ROI "${id}"`)
    const [x, y, w, h] = r.mapBounds
    return { id, x0: x, y0: y, x1: x + w, y1: y + h }
  })
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
      const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
      if (ox > 0 && oy > 0) {
        throw new Error(`${pairId}: overlapping pill map bounds "${a.id}" vs "${b.id}"`)
      }
    }
  }
}

function evaluatePairForModel(
  pair: ManifestPair,
  imgA: EngineImage,
  chA: PreSmoothingChannels,
  imgB: EngineImage,
  chB: PreSmoothingChannels,
  weights: SaliencyParams,
  floatTolerance: number,
): {
  result: PairModelEvaluation
  checkedFactorRegions: number
  maxFactorSumError: number
} {
  const includeOutsideModal = pair.id === 'TB-10'
  const resA = evaluateSide(
    imgA,
    chA,
    pair.sideA.assetId,
    pair.rois,
    'A',
    includeOutsideModal,
    weights,
    floatTolerance,
  )
  const resB = evaluateSide(
    imgB,
    chB,
    pair.sideB.assetId,
    pair.rois,
    'B',
    includeOutsideModal,
    weights,
    floatTolerance,
  )

  const sideA = resA.evaluation
  const sideB = resB.evaluation

  const deltas: PairModelEvaluation['deltas'] = {}
  for (const roiId of Object.keys(sideA.rois)) {
    const a = sideA.rois[roiId]
    const b = sideB.rois[roiId]
    if (!a || !b) throw new Error(`${pair.id}: mismatched ROI "${roiId}" between A and B`)
    deltas[roiId] = {
      deltaP: b.P - a.P,
      deltaS: b.S - a.S,
      deltaRank: b.r - a.r,
      deltaFL: b.F_L - a.F_L,
    }
  }

  let stabilityDiagnostics: StabilityDiagnostics | null = null
  if (pair.category === 'stability') {
    stabilityDiagnostics = {}
    if (pair.transformSpec?.kind === 'scale-2x') {
      const [wA, hA] = pair.sideA.originalSize
      const diagA = Math.hypot(wA, hA)
      const countMatch =
        sideA.fixations.length > 0 && sideA.fixations.length === sideB.fixations.length
      const drifts: number[] = []
      if (countMatch) {
        for (let k = 0; k < sideA.fixations.length; k++) {
          const dx = (sideB.fixations[k].x - sideA.fixations[k].x) * wA
          const dy = (sideB.fixations[k].y - sideA.fixations[k].y) * hA
          drifts.push(Math.hypot(dx, dy) / diagA)
        }
      }
      stabilityDiagnostics.fixationDriftsDiag = drifts
      stabilityDiagnostics.maxFixationDriftDiag = countMatch ? Math.max(...drifts) : Infinity
    } else if (pair.transformSpec?.kind === 'jpeg-reencode') {
      stabilityDiagnostics.heatmapCosine = computeHeatmapCosine(
        resA.heatmap,
        resB.heatmap,
        pair.id,
      )
    } else if (pair.transformSpec?.kind === 'vertical-crop') {
      const aligned = computeAlignedOverlapCosine(
        resA.heatmap,
        sideA.mapSize,
        pair.sideA.originalSize,
        resB.heatmap,
        sideB.mapSize,
        pair.sideB.originalSize,
        pair.transformSpec.shiftOriginalPx,
        pair.id,
      )
      stabilityDiagnostics.alignedOverlapCosine = aligned.cosine
      stabilityDiagnostics.alignedOverlapMatchedSamples = aligned.matchedSamples
    }
  }

  const getRoiPair = (roiId: string | null) => {
    if (!roiId) throw new Error(`${pair.id}: assertion missing roiId`)
    const a = sideA.rois[roiId]
    const b = sideB.rois[roiId]
    if (!a || !b) throw new Error(`${pair.id}: unknown ROI "${roiId}" in assertion`)
    return { a, b }
  }

  const evaluatedAssertions: AssertionEvaluation[] = []
  for (const spec of pair.assertions) {
    let actual: number
    let pass: boolean

    switch (spec.metric) {
      case 'delta_P': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = b.P - a.P
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'abs_delta_P': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = Math.abs(b.P - a.P)
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'delta_S': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = b.S - a.S
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'abs_delta_S': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = Math.abs(b.S - a.S)
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'delta_F_L': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = b.F_L - a.F_L
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'rank_no_worsen': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = b.r - a.r
        pass = checkOperator(actual, spec.op, spec.threshold, true, 0)
        break
      }
      case 'rank_B_max': {
        const { b } = getRoiPair(spec.roiId)
        actual = b.r
        pass = checkOperator(actual, spec.op, spec.threshold, true, 0)
        break
      }
      case 'abs_delta_rank': {
        const { a, b } = getRoiPair(spec.roiId)
        actual = Math.abs(b.r - a.r)
        pass = checkOperator(actual, spec.op, spec.threshold, true, 0)
        break
      }
      case 'pro_margin_over_outer_B': {
        const { b: proB } = getRoiPair(spec.roiId)
        const outerIds = spec.roiIds ?? []
        if (outerIds.length !== 2) {
          throw new Error(`${pair.id}: pro_margin_over_outer_B requires 2 outer roiIds`)
        }
        const leftB = sideB.rois[outerIds[0]]
        const rightB = sideB.rois[outerIds[1]]
        if (!leftB || !rightB) throw new Error(`${pair.id}: missing outer ROIs`)
        actual = proB.P - Math.max(leftB.P, rightB.P)
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'outer_pair_abs_diff_P_B': {
        const outerIds = spec.roiIds ?? []
        if (outerIds.length !== 2) {
          throw new Error(`${pair.id}: outer_pair_abs_diff_P_B requires 2 outer roiIds`)
        }
        const leftB = sideB.rois[outerIds[0]]
        const rightB = sideB.rois[outerIds[1]]
        if (!leftB || !rightB) throw new Error(`${pair.id}: missing outer ROIs`)
        actual = Math.abs(leftB.P - rightB.P)
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'delta_disjoint_pill_sum_P': {
        const pillIds = spec.roiIds ?? []
        if (pillIds.length === 0) {
          throw new Error(`${pair.id}: delta_disjoint_pill_sum_P requires non-empty roiIds`)
        }
        verifyDisjointPillBoundsOnSide(pair.id, sideA, pillIds)
        verifyDisjointPillBoundsOnSide(pair.id, sideB, pillIds)
        let sumA = 0
        let sumB = 0
        for (const id of pillIds) {
          sumA += sideA.rois[id].P
          sumB += sideB.rois[id].P
        }
        actual = sumB - sumA
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'equal_fixation_count': {
        if (sideA.fixationCount <= 0 || sideB.fixationCount <= 0) {
          actual = -1
          pass = false
        } else {
          actual = Math.abs(sideB.fixationCount - sideA.fixationCount)
          pass = checkOperator(actual, '===', 0, true, 0)
        }
        break
      }
      case 'max_fixation_drift_diag': {
        const maxDrift = stabilityDiagnostics?.maxFixationDriftDiag
        if (maxDrift === undefined || !Number.isFinite(maxDrift)) {
          actual = 1e9
          pass = false
        } else {
          actual = maxDrift
          pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        }
        break
      }
      case 'heatmap_cosine': {
        const cos = stabilityDiagnostics?.heatmapCosine
        if (cos === undefined || !Number.isFinite(cos)) {
          throw new Error(`${pair.id}: missing heatmapCosine`)
        }
        actual = cos
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      case 'aligned_overlap_cosine': {
        const cos = stabilityDiagnostics?.alignedOverlapCosine
        if (cos === undefined || !Number.isFinite(cos)) {
          throw new Error(`${pair.id}: missing alignedOverlapCosine`)
        }
        actual = cos
        pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, floatTolerance)
        break
      }
      default: {
        const exhaustive: never = spec.metric
        throw new Error(`Unsupported assertion metric: ${String(exhaustive)}`)
      }
    }

    evaluatedAssertions.push({
      id: spec.id,
      clause: spec.clause,
      metric: spec.metric,
      roiId: spec.roiId,
      op: spec.op,
      threshold: spec.threshold,
      unit: spec.unit,
      integerExact: spec.integerExact,
      actual,
      pass,
    })
  }

  const failedAssertionIds = evaluatedAssertions.filter((a) => !a.pass).map((a) => a.id)
  const passedAssertions = evaluatedAssertions.length - failedAssertionIds.length
  const pairPass = evaluatedAssertions.length > 0 && failedAssertionIds.length === 0

  return {
    result: {
      pass: pairPass,
      passedAssertions,
      totalAssertions: evaluatedAssertions.length,
      failedAssertionIds,
      sideA,
      sideB,
      deltas,
      stabilityDiagnostics:
        stabilityDiagnostics && Number.isFinite(stabilityDiagnostics.maxFixationDriftDiag ?? 0)
          ? stabilityDiagnostics
          : stabilityDiagnostics
            ? {
                ...stabilityDiagnostics,
                maxFixationDriftDiag: Number.isFinite(
                  stabilityDiagnostics.maxFixationDriftDiag ?? 0,
                )
                  ? stabilityDiagnostics.maxFixationDriftDiag
                  : -1,
              }
            : null,
      assertions: evaluatedAssertions,
    },
    checkedFactorRegions: resA.checkedFactorRegions + resB.checkedFactorRegions,
    maxFactorSumError: Math.max(resA.maxFactorSumError, resB.maxFactorSumError),
  }
}

function summarizeSubset(
  rows: readonly { id: string; pass: boolean }[],
  expectedTotal: number,
  label: string,
): SubsetCountSummary {
  if (rows.length !== expectedTotal) {
    throw new Error(`Expected ${expectedTotal} ${label} pairs, got ${rows.length}`)
  }
  const passedIds = rows.filter((r) => r.pass).map((r) => r.id)
  const failedIds = rows.filter((r) => !r.pass).map((r) => r.id)
  return {
    passed: passedIds.length,
    total: rows.length,
    rate: passedIds.length / rows.length,
    passedIds,
    failedIds,
  }
}

function cloneWeights(w: SaliencyParams): SaliencyParams {
  const out: SaliencyParams = {
    contrast: w.contrast,
    color: w.color,
    edge: w.edge,
    text: w.text,
    center: w.center,
    smooth: w.smooth,
    iorRadius: w.iorRadius,
  }
  for (const [k, v] of Object.entries(out)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`Non-finite model weight "${k}"`)
    }
  }
  return out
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

export async function buildTrackBBenchmark(
  options: { manifestPath?: string } = {},
): Promise<TrackBBenchmarkDocument> {
  const manifestPath = options.manifestPath ?? fileURLToPath(DEFAULT_MANIFEST_URL)
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing Track B manifest at ${manifestPath}`)
  }
  const manifestRaw = readFileSync(manifestPath, 'utf8')
  const manifestSha256 = sha256Hex(manifestRaw)
  const manifest = JSON.parse(manifestRaw) as TrackBManifest
  const baseDir = dirname(manifestPath)

  if (!Array.isArray(manifest.pairs) || manifest.pairs.length !== 14) {
    throw new Error(`Expected 14 Track B pairs in manifest, got ${String(manifest.pairs?.length)}`)
  }
  const seenPairIds = new Set<string>()
  for (const p of manifest.pairs) {
    if (seenPairIds.has(p.id)) throw new Error(`Duplicate pair id "${p.id}" in manifest`)
    seenPairIds.add(p.id)
    if (p.isolationCheck?.outOfMaskDiffPixels !== 0) {
      throw new Error(`${p.id}: manifest isolationCheck.outOfMaskDiffPixels !== 0`)
    }
  }

  const v1Weights = cloneWeights(V1_SNAPSHOT_PARAMS)
  const v2Weights = cloneWeights(V2_SNAPSHOT_PARAMS)
  const floatTolerance = manifest.floatTolerance ?? 1e-6

  let v1CheckedRegions = 0
  let v1MaxFactorErr = 0
  let v2CheckedRegions = 0
  let v2MaxFactorErr = 0

  const pairRows: TrackBBenchmarkDocument['pairs'] = []

  // Process sequentially one pair at a time
  for (const pair of manifest.pairs) {
    const imgA = await loadWorkingPng(
      join(baseDir, pair.sideA.analysisPath),
      pair.sideA.analysisSha256,
      pair.sideA.analysisSize,
      `${pair.id}:sideA`,
    )
    const imgB = await loadWorkingPng(
      join(baseDir, pair.sideB.analysisPath),
      pair.sideB.analysisSha256,
      pair.sideB.analysisSize,
      `${pair.id}:sideB`,
    )

    const chA = extractPreSmoothingChannels(imgA, manifest.analysisBoxPx)
    const chB = extractPreSmoothingChannels(imgB, manifest.analysisBoxPx)

    const v1Eval = evaluatePairForModel(
      pair,
      imgA,
      chA,
      imgB,
      chB,
      v1Weights,
      floatTolerance,
    )
    const v2Eval = evaluatePairForModel(
      pair,
      imgA,
      chA,
      imgB,
      chB,
      v2Weights,
      floatTolerance,
    )

    v1CheckedRegions += v1Eval.checkedFactorRegions
    v1MaxFactorErr = Math.max(v1MaxFactorErr, v1Eval.maxFactorSumError)
    v2CheckedRegions += v2Eval.checkedFactorRegions
    v2MaxFactorErr = Math.max(v2MaxFactorErr, v2Eval.maxFactorSumError)

    pairRows.push({
      id: pair.id,
      slug: pair.slug,
      category: pair.category,
      isVerificationPreset: pair.isVerificationPreset,
      presetName: pair.presetName,
      theme: pair.theme,
      archetype: pair.archetype,
      edit: pair.edit,
      ...(pair.thresholdNote !== undefined ? { thresholdNote: pair.thresholdNote } : {}),
      v1: v1Eval.result,
      v2: v2Eval.result,
    })
  }

  const summarizeModel = (
    pick: (r: TrackBBenchmarkDocument['pairs'][number]) => PairModelEvaluation,
    checkedRegions: number,
    maxAbsError: number,
  ): ModelTrackBSummary => {
    const all = summarizeSubset(
      pairRows.map((r) => ({ id: r.id, pass: pick(r).pass })),
      14,
      'all',
    )
    const directional = summarizeSubset(
      pairRows
        .filter((r) => r.category === 'directional')
        .map((r) => ({ id: r.id, pass: pick(r).pass })),
      11,
      'directional',
    )
    const stability = summarizeSubset(
      pairRows
        .filter((r) => r.category === 'stability')
        .map((r) => ({ id: r.id, pass: pick(r).pass })),
      3,
      'stability',
    )
    const verificationPresets = summarizeSubset(
      pairRows
        .filter((r) => r.isVerificationPreset)
        .map((r) => ({ id: r.id, pass: pick(r).pass })),
      4,
      'verificationPreset',
    )
    return {
      all,
      directional,
      stability,
      verificationPresets,
      factorSumCheck: {
        checkedRegions,
        maxAbsError,
        tolerance: floatTolerance,
        pass: maxAbsError <= floatTolerance,
      },
    }
  }

  const v1Summary = summarizeModel((r) => r.v1, v1CheckedRegions, v1MaxFactorErr)
  const v2Summary = summarizeModel((r) => r.v2, v2CheckedRegions, v2MaxFactorErr)

  const directionalRows = pairRows.filter((r) => r.category === 'directional')
  const directionalGainedIds = directionalRows
    .filter((r) => !r.v1.pass && r.v2.pass)
    .map((r) => r.id)
  const directionalLostIds = directionalRows
    .filter((r) => r.v1.pass && !r.v2.pass)
    .map((r) => r.id)
  const directionalTiedPassIds = directionalRows
    .filter((r) => r.v1.pass && r.v2.pass)
    .map((r) => r.id)
  const directionalTiedFailIds = directionalRows
    .filter((r) => !r.v1.pass && !r.v2.pass)
    .map((r) => r.id)

  const v2CeilingTriggered = v2Summary.directional.passed >= 10
  const ceilingNote = v2CeilingTriggered
    ? `v2 passed ${v2Summary.directional.passed}/11 directional pairs (>= 10/11); under NEON-20261222-CHECKPOINT-04 Q3 Option A, retain v2 because +2 directional lift over v2 is unreachable.`
    : `v2 passed ${v2Summary.directional.passed}/11 directional pairs (< 10/11); under NEON-20261222-CHECKPOINT-04 Q3 Option A, a v3 Track A finalist requires 3/3 stability, 4/4 verification presets, >= ${Math.max(9, v2Summary.directional.passed + 2)}/11 directional passes (+2 over v2), and 0 v2 directional pass-to-fail losses.`

  const doc: TrackBBenchmarkDocument = {
    schemaVersion: TRACK_B_RESULTS_SCHEMA_VERSION,
    decisionPacketId: 'NEON-20261222-CHECKPOINT-04',
    decisionRuleOption: 'A',
    dataset: {
      track: 'B',
      manifestSha256,
      pairCount: manifest.pairCount,
      directionalCount: manifest.directionalCount,
      stabilityCount: manifest.stabilityCount,
      verificationPresetCount: manifest.verificationPresetCount,
      humanLabels: 0,
    },
    scoring: {
      analysisBoxPx: manifest.analysisBoxPx,
      floatTolerance,
      unrankedFixationRank: 4,
      signedDeltaConvention: 'B_minus_A',
    },
    models: {
      v1: v1Weights,
      v2: v2Weights,
    },
    summary: {
      v1: v1Summary,
      v2: v2Summary,
      comparisonV1ToV2: {
        directionalPassDelta: v2Summary.directional.passed - v1Summary.directional.passed,
        stabilityPassDelta: v2Summary.stability.passed - v1Summary.stability.passed,
        presetPassDelta:
          v2Summary.verificationPresets.passed - v1Summary.verificationPresets.passed,
        directionalGainedIds,
        directionalLostIds,
        directionalTiedPassIds,
        directionalTiedFailIds,
        v2DirectionalAtLeast10Of11: v2CeilingTriggered,
        neonQ3OptionACeilingImplication: ceilingNote,
      },
    },
    pairs: pairRows,
  }

  assertAllNumbersFinite(doc)
  return doc
}

function parseCliArgs(argv: readonly string[]): { outPath: string; manifestPath: string } {
  let outArg: string | null = null
  let manifestArg: string | null = null

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out') {
      if (outArg !== null) throw new Error('Duplicate --out option')
      const next = argv[i + 1]
      if (next === undefined || next.trim().length === 0) {
        throw new Error('Missing output file path after --out')
      }
      outArg = next
      i++
    } else if (arg.startsWith('--out=')) {
      if (outArg !== null) throw new Error('Duplicate --out option')
      const val = arg.slice('--out='.length)
      if (val.trim().length === 0) throw new Error('Empty output file path in --out=<path>')
      outArg = val
    } else if (arg === '--manifest') {
      if (manifestArg !== null) throw new Error('Duplicate --manifest option')
      const next = argv[i + 1]
      if (next === undefined || next.trim().length === 0) {
        throw new Error('Missing manifest path after --manifest')
      }
      manifestArg = next
      i++
    } else if (arg.startsWith('--manifest=')) {
      if (manifestArg !== null) throw new Error('Duplicate --manifest option')
      const val = arg.slice('--manifest='.length)
      if (val.trim().length === 0) throw new Error('Empty manifest path in --manifest=<path>')
      manifestArg = val
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  const outPath =
    outArg !== null ? resolve(process.cwd(), outArg) : fileURLToPath(DEFAULT_OUT_URL)
  const manifestPath =
    manifestArg !== null ? resolve(process.cwd(), manifestArg) : fileURLToPath(DEFAULT_MANIFEST_URL)
  return { outPath, manifestPath }
}

function writeJsonAtomic(outPath: string, payload: TrackBBenchmarkDocument): void {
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
      // Best-effort temp cleanup
    }
    throw err
  }
}

async function main(): Promise<void> {
  const { outPath, manifestPath } = parseCliArgs(process.argv.slice(2))
  const doc = await buildTrackBBenchmark({ manifestPath })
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
    console.error(`track-b error: ${message}`)
    process.exit(1)
  })
}
