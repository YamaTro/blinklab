/**
 * Quantitative Before / After and v1-vs-v2 model comparison helpers.
 *
 * Pure TypeScript with zero DOM dependencies so the exact same metric,
 * framing-guard, difference-map, and revision-guard logic runs in the Web
 * Worker, React UI, and Node parity checks.
 */

import type { Fixation, NormRect, Peak, SaliencyResult, ThiefInfo } from './saliency'

export type ComparisonMode = 'patches' | 'pair' | 'models'
export type ComparisonViewMode = 'side-by-side' | 'curtain' | 'difference'
export type FixationRank = 1 | 2 | 3 | 4

export interface ParsedThiefLabel {
  kind: string
  position: string
}

export interface FixedThiefCellSummary {
  cellIndex: number
  col: number
  row: number
  gridCoord: string
  position: string
  rect: NormRect
  beforeLabel: string
  beforeKind: string
  beforeShare: number
  afterShare: number
  deltaPp: number
  switched: boolean
  cleared: boolean
  afterWinnerLabel: string | null
  afterWinnerKind: string | null
  afterWinnerPosition: string | null
  afterWinnerShare: number | null
  afterWinnerGridCoord: string | null
}

export interface FixationShiftItem {
  rank: 1 | 2 | 3
  before: Fixation | null
  after: Fixation | null
  dxPct: number | null
  dyPct: number | null
  shiftDiagPct: number | null
  beforeInCta: boolean
  afterInCta: boolean
}

export interface DifferenceStats {
  minDelta: number
  maxDelta: number
  maxAbsDelta: number
}

export interface ComparisonMetrics {
  beforeShare: number | null
  afterShare: number | null
  sharePp: number | null
  beforePixelShare: number | null
  afterPixelShare: number | null
  pixelSharePp: number | null
  beforeRank: FixationRank | null
  afterRank: FixationRank | null
  rankSteps: number | null
  beforeThief: ThiefInfo | null
  afterThief: ThiefInfo | null
  activeThiefDeltaPp: number | null
  fixedThiefCell: FixedThiefCellSummary | null
  fixationShifts: FixationShiftItem[]
  canComputeDifference: boolean
  differenceStats: DifferenceStats | null
}

export interface FramingCheckInput {
  mode: ComparisonMode
  beforeDisplaySize: [number, number]
  afterDisplaySize: [number, number]
  beforeMapSize?: [number, number] | null
  afterMapSize?: [number, number] | null
  sameFramingConfirmed: boolean
  autoAlignedPair?: boolean
  analysisBox?: number
}

export interface FramingCheckResult {
  expectedBeforeMapSize: [number, number]
  expectedAfterMapSize: [number, number]
  aspectMatches: boolean
  mapSizeMatches: boolean
  dimensionsCompatible: boolean
  requiresConfirmation: boolean
  aligned: boolean
}

const GRID_COLS = 4
const GRID_ROWS = 4
const DEFAULT_ANALYSIS_BOX = 256
const ASPECT_TOLERANCE = 0.015

function expectedMapDimensions(width: number, height: number, box = DEFAULT_ANALYSIS_BOX): [number, number] {
  const scale = Math.min(1, box / Math.max(1, width), box / Math.max(1, height))
  return [
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  ]
}

/**
 * Exact mirror of saliency.ts peak extraction on the final sharp heatmap so
 * 4x4 thief-grid cell shares stay bit-identical without mutating engine defaults.
 */
export function extractSaliencyPeaks(heatmap: Float32Array, w: number, h: number): Peak[] {
  const n = w * h
  if (w <= 0 || h <= 0 || heatmap.length !== n) return []
  const sep = Math.max(3, Math.round(w * 0.035))
  const masked = new Float32Array(n)
  masked.set(heatmap)
  const out: Peak[] = []
  const maxPeaks = 24
  const cand: number[] = []
  for (let i = 0; i < n; i++) {
    if (heatmap[i] > 0.12) cand.push(i)
  }
  cand.sort((a, b) => heatmap[b] - heatmap[a])
  for (let k = 0; k < maxPeaks; k++) {
    let best = -1
    let bestVal = 0
    for (let ci = 0; ci < cand.length; ci++) {
      const i = cand[ci]
      if (masked[i] > bestVal) {
        bestVal = masked[i]
        best = i
      }
    }
    if (best < 0 || bestVal <= 0.05) break
    const bx = best % w
    const by = Math.floor(best / w)
    let sw = 0
    let sx = 0
    let sy = 0
    const r = sep
    const r2 = r * r
    for (let y = Math.max(0, by - r); y <= Math.min(h - 1, by + r); y++) {
      for (let x = Math.max(0, bx - r); x <= Math.min(w - 1, bx + r); x++) {
        const dx = x - bx
        const dy = y - by
        if (dx * dx + dy * dy > r2) continue
        const v = heatmap[y * w + x]
        if (v <= 0) continue
        sw += v
        sx += v * x
        sy += v * y
      }
    }
    const fx = sw > 0 ? sx / sw : bx
    const fy = sw > 0 ? sy / sw : by
    out.push({ x: fx / Math.max(1, w - 1), y: fy / Math.max(1, h - 1), value: bestVal })
    const mr = Math.ceil(r)
    const mr2 = mr * mr
    for (let y = Math.max(0, by - mr); y <= Math.min(h - 1, by + mr); y++) {
      for (let x = Math.max(0, bx - mr); x <= Math.min(w - 1, bx + mr); x++) {
        const dx = x - bx
        const dy = y - by
        if (dx * dx + dy * dy <= mr2) masked[y * w + x] = 0
      }
    }
  }
  return out
}

/**
 * Compute all 16 4x4 grid-cell peak-mass shares (in percent, 0..100) using
 * every extracted peak regardless of CTA overlap or the 2% winner cutoff.
 */
export function computeThiefGridShares(heatmap: Float32Array, w: number, h: number): number[] {
  const peaks = extractSaliencyPeaks(heatmap, w, h)
  let peakMass = 0
  for (const p of peaks) peakMass += p.value
  if (peakMass <= 0 || peaks.length === 0) {
    return new Array<number>(GRID_COLS * GRID_ROWS).fill(0)
  }
  const cellMass = new Float64Array(GRID_COLS * GRID_ROWS)
  for (const p of peaks) {
    const cx = Math.min(GRID_COLS - 1, Math.max(0, Math.floor(p.x * GRID_COLS)))
    const cy = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor(p.y * GRID_ROWS)))
    cellMass[cy * GRID_COLS + cx] += p.value
  }
  return Array.from(cellMass, (mass) => (mass / peakMass) * 100)
}

export function thiefCellPosition(col: number, row: number): string {
  const vPos = row < GRID_ROWS / 3 ? 'top' : row < (2 * GRID_ROWS) / 3 ? 'middle' : 'bottom'
  const hPos = col < GRID_COLS / 3 ? 'left' : col < (2 * GRID_COLS) / 3 ? 'centre' : 'right'
  return vPos === 'middle' ? hPos : vPos + '-' + hPos
}

export function thiefGridCoord(col: number, row: number): string {
  return `R${row + 1}C${col + 1}`
}

export function parseThiefLabel(label: string): ParsedThiefLabel {
  const marker = ' in the '
  const idx = label.lastIndexOf(marker)
  if (idx < 0) return { kind: label, position: '' }
  return {
    kind: label.slice(0, idx),
    position: label.slice(idx + marker.length),
  }
}

export function thiefRectToCell(rect: NormRect): { col: number; row: number; cellIndex: number } {
  const col = Math.min(GRID_COLS - 1, Math.max(0, Math.round(rect.x * GRID_COLS)))
  const row = Math.min(GRID_ROWS - 1, Math.max(0, Math.round(rect.y * GRID_ROWS)))
  return { col, row, cellIndex: row * GRID_COLS + col }
}

export function isPointInRect(x: number, y: number, rect: NormRect | null): boolean {
  if (!rect) return false
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
}

/**
 * First fixation index 1..3 whose normalized centroid falls inside the
 * half-open CTA rectangle [x, x+w) x [y, y+h), or 4 when unranked.
 */
export function computeFixationRank(
  fixations: readonly Fixation[],
  cta: NormRect | null,
): FixationRank | null {
  if (!cta) return null
  const maxRank = Math.min(3, fixations.length)
  for (let k = 0; k < maxRank; k++) {
    const f = fixations[k]
    if (isPointInRect(f.x, f.y, cta)) {
      return (k + 1) as 1 | 2 | 3
    }
  }
  return 4
}

/**
 * Cellwise difference heatmap (After - Before) on a shared grid, clamped to [-1, 1].
 * Returns null when map dimensions do not match.
 */
export function computeDifferenceMap(
  before: Pick<SaliencyResult, 'mapWidth' | 'mapHeight' | 'heatmap'>,
  after: Pick<SaliencyResult, 'mapWidth' | 'mapHeight' | 'heatmap'>,
): Float32Array | null {
  if (
    before.mapWidth <= 0 ||
    before.mapHeight <= 0 ||
    before.mapWidth !== after.mapWidth ||
    before.mapHeight !== after.mapHeight ||
    before.heatmap.length !== after.heatmap.length
  ) {
    return null
  }
  const n = after.heatmap.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const raw = after.heatmap[i] - before.heatmap[i]
    out[i] = raw < -1 ? -1 : raw > 1 ? 1 : raw
  }
  return out
}

export function measureDifferenceStats(diffMap: Float32Array | null): DifferenceStats | null {
  if (!diffMap || diffMap.length === 0) return null
  let minDelta = Infinity
  let maxDelta = -Infinity
  let maxAbsDelta = 0
  for (let i = 0; i < diffMap.length; i++) {
    const v = diffMap[i]
    if (v < minDelta) minDelta = v
    if (v > maxDelta) maxDelta = v
    const av = Math.abs(v)
    if (av > maxAbsDelta) maxAbsDelta = av
  }
  return { minDelta, maxDelta, maxAbsDelta }
}

/**
 * Framing guard: Curtain and Difference require matching aspect ratio,
 * identical saliency map dimensions, and (for arbitrary two-screenshot pairs)
 * explicit same-framing confirmation.
 */
export function checkFramingAlignment(input: FramingCheckInput): FramingCheckResult {
  const box = input.analysisBox ?? DEFAULT_ANALYSIS_BOX
  const [bw, bh] = input.beforeDisplaySize
  const [aw, ah] = input.afterDisplaySize
  const expectedBeforeMapSize = expectedMapDimensions(bw, bh, box)
  const expectedAfterMapSize = expectedMapDimensions(aw, ah, box)

  const beforeAspect = bw / Math.max(1, bh)
  const afterAspect = aw / Math.max(1, ah)
  const aspectMatches = Math.abs(beforeAspect - afterAspect) <= ASPECT_TOLERANCE

  const effBeforeMap = input.beforeMapSize ?? expectedBeforeMapSize
  const effAfterMap = input.afterMapSize ?? expectedAfterMapSize
  const mapSizeMatches =
    effBeforeMap[0] === effAfterMap[0] &&
    effBeforeMap[1] === effAfterMap[1] &&
    expectedBeforeMapSize[0] === expectedAfterMapSize[0] &&
    expectedBeforeMapSize[1] === expectedAfterMapSize[1]

  const dimensionsCompatible = aspectMatches && mapSizeMatches
  const requiresConfirmation = input.mode === 'pair' && !input.autoAlignedPair
  const aligned = dimensionsCompatible && (!requiresConfirmation || input.sameFramingConfirmed)

  return {
    expectedBeforeMapSize,
    expectedAfterMapSize,
    aspectMatches,
    mapSizeMatches,
    dimensionsCompatible,
    requiresConfirmation,
    aligned,
  }
}

export interface BuildComparisonInput {
  before: SaliencyResult
  after: SaliencyResult
  beforeCta: NormRect | null
  afterCta: NormRect | null
  beforeThiefGrid?: readonly number[]
  afterThiefGrid?: readonly number[]
  aligned: boolean
}

export function buildComparisonMetrics(input: BuildComparisonInput): ComparisonMetrics {
  const { before, after, beforeCta, afterCta, aligned } = input
  const beforeGrid =
    input.beforeThiefGrid && input.beforeThiefGrid.length === GRID_COLS * GRID_ROWS
      ? input.beforeThiefGrid
      : computeThiefGridShares(before.heatmap, before.mapWidth, before.mapHeight)
  const afterGrid =
    input.afterThiefGrid && input.afterThiefGrid.length === GRID_COLS * GRID_ROWS
      ? input.afterThiefGrid
      : computeThiefGridShares(after.heatmap, after.mapWidth, after.mapHeight)

  const beforeShare = beforeCta ? before.ctaShare : null
  const afterShare = afterCta ? after.ctaShare : null
  const sharePp = beforeShare !== null && afterShare !== null ? afterShare - beforeShare : null

  const beforePixelShare = beforeCta ? before.ctaPixelShare : null
  const afterPixelShare = afterCta ? after.ctaPixelShare : null
  const pixelSharePp =
    beforePixelShare !== null && afterPixelShare !== null
      ? afterPixelShare - beforePixelShare
      : null

  const beforeRank = computeFixationRank(before.fixations, beforeCta)
  const afterRank = computeFixationRank(after.fixations, afterCta)
  const rankSteps =
    beforeRank !== null && afterRank !== null ? afterRank - beforeRank : null

  const activeThiefDeltaPp =
    before.thief === null && after.thief === null
      ? null
      : (after.thief?.share ?? 0) - (before.thief?.share ?? 0)

  let fixedThiefCell: FixedThiefCellSummary | null = null
  if (before.thief) {
    const { col, row, cellIndex } = thiefRectToCell(before.thief.rect)
    const parsedBefore = parseThiefLabel(before.thief.label)
    const beforeCellShare = beforeGrid[cellIndex] ?? before.thief.share
    const afterCellShare = afterGrid[cellIndex] ?? 0

    let switched = false
    let cleared = false
    let afterWinnerLabel: string | null = null
    let afterWinnerKind: string | null = null
    let afterWinnerPosition: string | null = null
    let afterWinnerShare: number | null = null
    let afterWinnerGridCoord: string | null = null

    if (!after.thief) {
      cleared = true
    } else {
      const afterCell = thiefRectToCell(after.thief.rect)
      switched = afterCell.cellIndex !== cellIndex
      const parsedAfter = parseThiefLabel(after.thief.label)
      afterWinnerLabel = after.thief.label
      afterWinnerKind = parsedAfter.kind
      afterWinnerPosition = parsedAfter.position || thiefCellPosition(afterCell.col, afterCell.row)
      afterWinnerShare = after.thief.share
      afterWinnerGridCoord = thiefGridCoord(afterCell.col, afterCell.row)
    }

    fixedThiefCell = {
      cellIndex,
      col,
      row,
      gridCoord: thiefGridCoord(col, row),
      position: parsedBefore.position || thiefCellPosition(col, row),
      rect: {
        x: col / GRID_COLS,
        y: row / GRID_ROWS,
        w: 1 / GRID_COLS,
        h: 1 / GRID_ROWS,
      },
      beforeLabel: before.thief.label,
      beforeKind: parsedBefore.kind,
      beforeShare: beforeCellShare,
      afterShare: afterCellShare,
      deltaPp: afterCellShare - beforeCellShare,
      switched,
      cleared,
      afterWinnerLabel,
      afterWinnerKind,
      afterWinnerPosition,
      afterWinnerShare,
      afterWinnerGridCoord,
    }
  }

  const fixationShifts: FixationShiftItem[] = ([1, 2, 3] as const).map((rank, idx) => {
    const b = before.fixations[idx] ?? null
    const a = after.fixations[idx] ?? null
    let dxPct: number | null = null
    let dyPct: number | null = null
    let shiftDiagPct: number | null = null
    if (b && a) {
      dxPct = (a.x - b.x) * 100
      dyPct = (a.y - b.y) * 100
      const refW = Math.max(1, before.mapWidth)
      const refH = Math.max(1, before.mapHeight)
      const diag = Math.hypot(refW, refH)
      shiftDiagPct = (Math.hypot((a.x - b.x) * refW, (a.y - b.y) * refH) / diag) * 100
    }
    return {
      rank,
      before: b,
      after: a,
      dxPct,
      dyPct,
      shiftDiagPct,
      beforeInCta: b ? isPointInRect(b.x, b.y, beforeCta) : false,
      afterInCta: a ? isPointInRect(a.x, a.y, afterCta) : false,
    }
  })

  const canComputeDifference =
    aligned &&
    before.mapWidth === after.mapWidth &&
    before.mapHeight === after.mapHeight &&
    before.heatmap.length === after.heatmap.length

  const diffMap = canComputeDifference ? computeDifferenceMap(before, after) : null
  const differenceStats = measureDifferenceStats(diffMap)

  return {
    beforeShare,
    afterShare,
    sharePp,
    beforePixelShare,
    afterPixelShare,
    pixelSharePp,
    beforeRank,
    afterRank,
    rankSteps,
    beforeThief: before.thief,
    afterThief: after.thief,
    activeThiefDeltaPp,
    fixedThiefCell,
    fixationShifts,
    canComputeDifference,
    differenceStats,
  }
}

export interface RevisionTicket {
  id: number
  revision: number
  inputKey: string
}

export interface RevisionTracker {
  issue(inputKey: string): RevisionTicket
  accept(id: number, revision: number | undefined, currentInputKey: string): boolean
  current(): RevisionTicket | null
}

/**
 * Deterministic stale-response guard combining monotonic request ID, monotonic
 * input revision, and synchronous input-key verification.
 */
export function createRevisionTracker(): RevisionTracker {
  let latestId = 0
  let latestRevision = 0
  let latestKey = ''
  let hasIssued = false

  return {
    issue(inputKey: string): RevisionTicket {
      const id = ++latestId
      if (!hasIssued || inputKey !== latestKey) {
        latestRevision++
        latestKey = inputKey
        hasIssued = true
      }
      return { id, revision: latestRevision, inputKey: latestKey }
    },
    accept(id: number, revision: number | undefined, currentInputKey: string): boolean {
      if (!hasIssued) return false
      if (id !== latestId) return false
      if (revision !== undefined && revision !== latestRevision) return false
      if (currentInputKey !== latestKey) return false
      return true
    },
    current(): RevisionTicket | null {
      if (!hasIssued) return null
      return { id: latestId, revision: latestRevision, inputKey: latestKey }
    },
  }
}
