/**
 * Deterministic v3 candidate scoring and locked-gate decision runner for BlinkLab.
 *
 * Reuses shared Track A (record-eval.ts, benchmark.ts) and Track B (track-b.ts)
 * evaluation primitives to score the locked 9-point v3 candidate registry
 * (V2 incumbent + 8 single-parameter neighbors: R20, R24, C24, C28, O65, E70,
 * L110, S1) plus the V1 historical control under NEON-20261222-CHECKPOINT-04
 * (all Option A) and CODEX_PASS3_NEON_PACKET.md §§2-5:
 *   1. Track A fixed-parameter replay (all / historical tuning / historical holdout,
 *      8-screen equal-weight macro with exact rational fractions, paired shifts vs v2).
 *   2. Track A full-data finalist selector (8 screens, strictly blind to Track B) and
 *      8-screen grouped outer LOOCV (excluding every record sharing testScreenId).
 *   3. Track B 14-pair evaluation (11 directional, 3 stability, 4 verification presets,
 *      5-factor pre-smoothing sum parity, and per-pair gains/losses vs v2).
 *   4. Sequential locked adoption gates (G0-G4, single Track A finalist, zero post-score
 *      threshold tuning) plus a complete per-candidate gate audit table.
 *
 * Run from blinklab/source:
 *   node scripts/score-v3.ts
 *   node scripts/score-v3.ts --out <path>
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_PARAMS,
  type Fixation,
  type SaliencyParams,
} from '../src/engine/saliency.ts'
import {
  BASELINE_COMMIT,
  computeWilsonRate,
  CONFIDENCE_LEVEL,
  type Rate,
  V1_SNAPSHOT_PARAMS,
  V2_SNAPSHOT_PARAMS,
} from './benchmark.ts'
import type { ManifestAssertion, TrackBManifest } from './generate-track-b.ts'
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
import {
  DEFAULT_MANIFEST_URL,
  evaluatePairForModel,
  extractPreSmoothingChannels,
  loadWorkingPng,
  type ModelTrackBSummary,
  type PairModelEvaluation,
  type StabilityDiagnostics,
  summarizeSubset,
} from './track-b.ts'

export const V3_CANDIDATES_SCHEMA_VERSION = 1
export const DECISION_PACKET_ID = 'NEON-20261222-CHECKPOINT-04'
export const DECISION_OPTION = 'A'

const DEFAULT_OUT_URL = new URL('../benchmark/v3-candidates.json', import.meta.url)

export type SelectableCandidateId =
  | 'V2'
  | 'R20'
  | 'R24'
  | 'C24'
  | 'C28'
  | 'O65'
  | 'E70'
  | 'L110'
  | 'S1'

export type RegisteredModelId = SelectableCandidateId | 'V1'

export type CandidateRole = 'incumbent' | 'selectable' | 'historical-control'

export interface SingleParameterOverride {
  parameter: keyof SaliencyParams
  fromValue: number
  toValue: number
}

export interface RegisteredCandidateSpec {
  id: RegisteredModelId
  registryOrder: number
  role: CandidateRole
  selectable: boolean
  override: SingleParameterOverride | null
  weights: SaliencyParams
  hypothesis: string
}

export interface ExactFraction {
  numerator: number
  denominator: number
  label: string
  rate: number
}

export interface SplitReplayMetrics {
  records: number
  screens: number
  top3Hit: Rate
  capture: Rate
  meanNearestTop3WidthFraction: number
}

export interface PerScreenReplayRow {
  screenId: string
  split: SplitKind
  records: number
  hits: number
  captures: number
  hitRate: number
  captureRate: number
  meanNearestTop3WidthFraction: number
  top3Fixations: Fixation[]
}

export interface TrackAPairedVsV2 {
  netHitDelta: number
  netCaptureDelta: number
  hitGainedRecordIds: string[]
  hitLostRecordIds: string[]
  hitTiedPassRecordIds: string[]
  hitTiedFailRecordIds: string[]
  captureGainedRecordIds: string[]
  captureLostRecordIds: string[]
  captureTiedPassRecordIds: string[]
  captureTiedFailRecordIds: string[]
  holdoutHitGainedRecordIds: string[]
  holdoutHitLostRecordIds: string[]
  holdoutCaptureLostRecordIds: string[]
  screensHitImprovedIds: string[]
  screensHitRegressedIds: string[]
  screensCaptureImprovedIds: string[]
  screensCaptureRegressedIds: string[]
}

export interface SanitizedRecordOutcomeRow {
  recordId: string
  screenId: string
  split: SplitKind
  top3Hit: boolean
  capture: boolean
  nearestTop3WidthFraction: number
}

export interface CandidateTrackAFixedEvaluation {
  modelId: RegisteredModelId
  all: SplitReplayMetrics
  historical: {
    tuning: SplitReplayMetrics
    holdout: SplitReplayMetrics
  }
  screenMacro: {
    screens: number
    top3Hit: ExactFraction
    capture: ExactFraction
    meanNearestTop3WidthFraction: number
    perScreen: PerScreenReplayRow[]
  }
  pairedVsV2: TrackAPairedVsV2
  records: SanitizedRecordOutcomeRow[]
}

export interface SelectionRankingEntry {
  candidateId: SelectableCandidateId
  registryOrder: number
  eligible: boolean
  ineligibleReasons: string[]
  rankAmongEligible: number | null
  pooledHits: number
  pooledCaptures: number
  recordCount: number
  screenCount: number
  captureLossesVsV2: number
  hitLossesVsV2: number
  screenMacroTop3Hit: ExactFraction
  screenMacroCapture: ExactFraction
  screenMacroMeanNearestTop3WidthFraction: number
}

export interface ScreenSetSelectionResult {
  trainScreenIds: string[]
  trainRecordIds: string[]
  selectedCandidateId: SelectableCandidateId
  selectionTieBreakStage:
    | 'unique-macro-hit-leader'
    | 'macro-capture-tiebreak'
    | 'incumbent-v2-tie-preference'
    | 'macro-distance-tiebreak'
    | 'registry-order-tiebreak'
  selectionReason: string
  eligibleCount: number
  rankings: SelectionRankingEntry[]
}

export interface OuterFoldTestScreenSummary {
  modelId: RegisteredModelId
  hits: number
  captures: number
  records: number
  hitRate: number
  captureRate: number
  meanNearestTop3WidthFraction: number
  recordOutcomes: SanitizedRecordOutcomeRow[]
}

export interface GroupedLoocvFoldRow {
  foldIndex: number
  testScreenId: string
  testSplit: SplitKind
  testRecordIds: string[]
  trainScreenIds: string[]
  trainRecordIds: string[]
  selectedCandidateId: SelectableCandidateId
  selectionTieBreakStage: ScreenSetSelectionResult['selectionTieBreakStage']
  selectionReason: string
  trainRankings: SelectionRankingEntry[]
  testEvaluation: {
    selected: OuterFoldTestScreenSummary
    v2Fixed: OuterFoldTestScreenSummary
    v1Fixed: OuterFoldTestScreenSummary
  }
}

export interface GroupedOutOfFoldAggregate {
  label: string
  records: number
  screens: number
  pooledTop3Hit: Rate
  pooledCapture: Rate
  pooledMeanNearestTop3WidthFraction: number
  screenMacroTop3Hit: ExactFraction
  screenMacroCapture: ExactFraction
  screenMacroMeanNearestTop3WidthFraction: number
}

export interface OutOfFoldSelectedRecordRow extends SanitizedRecordOutcomeRow {
  selectedCandidateId: SelectableCandidateId
}

export interface CompactAssertionOutcome {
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

export interface CompactPairEvaluation {
  pairId: string
  category: 'directional' | 'stability'
  isVerificationPreset: boolean
  pass: boolean
  passedAssertions: number
  totalAssertions: number
  failedAssertionIds: string[]
  ranks: Record<string, { rankA: 1 | 2 | 3 | 4; rankB: 1 | 2 | 3 | 4 }>
  deltas: PairModelEvaluation['deltas']
  stabilityDiagnostics: StabilityDiagnostics | null
  assertions: CompactAssertionOutcome[]
}

export interface TrackBPairedVsV2 {
  directionalPassDelta: number
  stabilityPassDelta: number
  presetPassDelta: number
  allPassDelta: number
  directionalGainedIds: string[]
  directionalLostIds: string[]
  directionalTiedPassIds: string[]
  directionalTiedFailIds: string[]
  presetGainedIds: string[]
  presetLostIds: string[]
  stabilityGainedIds: string[]
  stabilityLostIds: string[]
  allGainedIds: string[]
  allLostIds: string[]
}

export interface CandidateTrackBEvaluation {
  modelId: RegisteredModelId
  summary: ModelTrackBSummary
  pairedVsV2: TrackBPairedVsV2
  pairs: CompactPairEvaluation[]
}

export interface CandidateGateTableRow {
  candidateId: RegisteredModelId
  registryOrder: number
  role: CandidateRole
  selectable: boolean
  override: SingleParameterOverride | null
  trackAFixed: {
    eligibleOnFullData: boolean
    fullDataEligibleRank: number | null
    winsG1FullDataSelection: boolean
    pooledHit: string
    passPooledHitMin9Of16: boolean
    pooledCapture: string
    passPooledCaptureMin14Of16: boolean
    screenMacroHit: ExactFraction
    passScreenMacroHitMin67Of120: boolean
    strictlyBeatsV2ScreenMacroHit: boolean
    screenMacroCapture: ExactFraction
    passScreenMacroCaptureMin14Of15: boolean
    strictlyBeatsV2ScreenMacroCapture: boolean
    captureLossesVsV2: number
    captureLostRecordIds: string[]
    passZeroCaptureLosses: boolean
    historicalHoldoutHit: string
    passHistoricalHoldoutHitMin2Of3: boolean
    historicalHoldoutCapture: string
    passHistoricalHoldoutCaptureExact3Of3: boolean
    passesAllG2FixedConditions: boolean
  }
  trackAGrouped: {
    selectedInOuterFoldsCount: number
    selectedInOuterFoldScreenIds: string[]
    groupedProcedurePassesG3: boolean
  }
  trackB: {
    directional: string
    directionalPassed: number
    passDirectionalMin9Of11: boolean
    directionalLiftVsV2: number
    passDirectionalPlus2VsV2: boolean
    v2DirectionalPassLosses: number
    directionalLostVsV2Ids: string[]
    passZeroV2DirectionalLosses: boolean
    directionalGainedVsV2Ids: string[]
    verificationPresets: string
    presetPassedIds: string[]
    presetFailedIds: string[]
    passVerificationPresetsExact4Of4: boolean
    stability: string
    stabilityPassedIds: string[]
    stabilityFailedIds: string[]
    passStabilityExact3Of3: boolean
    factorSumMaxAbsError: number
    passFactorSumCheck: boolean
    passesAllG4TrackBConditions: boolean
  }
  overallAdoptionPass: boolean
  disposition:
    | 'adopted-v3'
    | 'retained-incumbent-v2'
    | 'rejected-candidate'
    | 'historical-control'
  failedGateClauses: string[]
}

export interface V3CandidatesDocument {
  schemaVersion: number
  baselineCommit: string
  decisionPacketId: typeof DECISION_PACKET_ID
  decisionRuleOption: typeof DECISION_OPTION
  candidates: {
    selectableCount: number
    selectable: RegisteredCandidateSpec[]
    historicalControl: RegisteredCandidateSpec
  }
  datasets: {
    trackA: {
      records: number
      screens: number
      holdoutScreenIds: string[]
      analysisBoxPx: number
      topK: number
      hitWidthFraction: number
      capturePercentile: number
      ciMethod: 'wilson'
      confidenceLevel: number
    }
    trackB: {
      manifestSha256: string
      pairCount: number
      directionalCount: number
      stabilityCount: number
      verificationPresetCount: number
      humanLabels: 0
      analysisBoxPx: number
      floatTolerance: number
      unrankedFixationRank: 4
      signedDeltaConvention: 'B_minus_A'
    }
  }
  trackA: {
    selectionBlindToTrackB: true
    fullDataSelection: ScreenSetSelectionResult
    fixedReplay: Record<RegisteredModelId, CandidateTrackAFixedEvaluation>
  }
  groupedLoocv: {
    method: '8-screen-grouped-loocv'
    outerFolds: 8
    innerFitsPerCandidate: 0
    caveat: string
    foldSelections: {
      testScreenId: string
      selectedCandidateId: SelectableCandidateId
    }[]
    selectedCandidateFoldCounts: Record<SelectableCandidateId, number>
    outOfFold: {
      selectedProcedure: GroupedOutOfFoldAggregate & {
        pairedVsV2: Omit<
          TrackAPairedVsV2,
          | 'holdoutHitGainedRecordIds'
          | 'holdoutHitLostRecordIds'
          | 'holdoutCaptureLostRecordIds'
        >
        records: OutOfFoldSelectedRecordRow[]
      }
      v2FixedMatched: GroupedOutOfFoldAggregate
      v1FixedMatched: GroupedOutOfFoldAggregate
    }
    folds: GroupedLoocvFoldRow[]
  }
  trackB: {
    v2DirectionalAtLeast10Of11: boolean
    neonQ3OptionACeilingNote: string
    evaluations: Record<RegisteredModelId, CandidateTrackBEvaluation>
  }
  gates: {
    noSecondFinalistShopping: true
    thresholds: {
      trackA: {
        pooledHitMin: ExactFraction
        pooledCaptureMin: ExactFraction
        screenMacroHitMin: ExactFraction
        screenMacroCaptureMin: ExactFraction
        maxCaptureLossesVsV2: 0
        historicalHoldoutHitMin: ExactFraction
        historicalHoldoutCaptureExact: ExactFraction
      }
      trackB: {
        directionalMin: ExactFraction
        directionalMinLiftOverV2: 2
        v2DirectionalCeilingAutoRetainAtLeast: 10
        v2DirectionalActual: number
        v2DirectionalCeilingTriggered: boolean
        verificationPresetsExact: ExactFraction
        stabilityExact: ExactFraction
        maxV2DirectionalPassLosses: 0
        factorSumTolerance: number
      }
    }
    protocolPipeline: {
      g0PreRunLock: {
        pass: boolean
        selectableCandidatesLockedTo9: boolean
        singleOverridePerNeighborVerified: boolean
        outerScreenGroupingDisjoint: boolean
        trackBPixelIsolationZeroOutOfMaskLeaks: boolean
        engineDefaultsUnmodified: boolean
      }
      g1FullDataWinner: {
        finalistCandidateId: SelectableCandidateId
        pass: boolean
        detail: string
      }
      g2FixedFinalistNonInferiority: {
        evaluatedCandidateId: SelectableCandidateId
        pass: boolean
        checks: {
          pooledHitAtLeast9Of16: boolean
          pooledCaptureAtLeast14Of16: boolean
          screenMacroHitAtLeast67Of120: boolean
          screenMacroCaptureAtLeast14Of15: boolean
          zeroCaptureLossesVsV2: boolean
          historicalHoldoutHitAtLeast2Of3: boolean
          historicalHoldoutCaptureExact3Of3: boolean
        }
      }
      g3GroupedLoocvAudit: {
        pass: boolean
        checks: {
          outerPooledHitAtLeast9Of16: boolean
          outerPooledCaptureAtLeast14Of16: boolean
          outerScreenMacroHitAtLeast67Of120: boolean
          outerScreenMacroCaptureAtLeast14Of15: boolean
          zeroOuterCaptureLossesVsV2: boolean
        }
      }
      g4TrackBMonotonicityAndStability: {
        evaluatedOnFinalist: boolean
        finalistCandidateId: SelectableCandidateId
        skippedBecauseG1SelectedIncumbentV2: boolean
        finalistTrackBConditionsPass: boolean
        pass: boolean
        checks: {
          stabilityExact3Of3: boolean
          verificationPresetsExact4Of4: boolean
          directionalAtLeast9Of11: boolean
          directionalLiftAtLeastPlus2VsV2: boolean
          zeroV2DirectionalPassLosses: boolean
          factorSumWithinTolerance: boolean
        }
      }
    }
    perCandidateTable: CandidateGateTableRow[]
    historicalControlRow: CandidateGateTableRow
  }
  decision: {
    action: 'adopt-v3' | 'retain-v2'
    adoptedModelId: 'v2' | 'v3'
    adoptedCandidateId: SelectableCandidateId
    trackAFinalistCandidateId: SelectableCandidateId
    adoptedWeights: SaliencyParams
    engineDefaultChangedInThisPass: false
    summary: string
  }
}

/* ------------------------------------------------------------------ *
 * Locked Candidate Registry (CODEX_PASS3_NEON_PACKET.md §2, Neon Q2=A)
 * ------------------------------------------------------------------ */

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
      throw new Error(`Invalid non-finite weight "${k}"`)
    }
  }
  return out
}

function withSingleOverride(
  key: keyof SaliencyParams,
  toValue: number,
): { weights: SaliencyParams; override: SingleParameterOverride } {
  const base = cloneWeights(V2_SNAPSHOT_PARAMS)
  const fromValue = base[key]
  base[key] = toValue
  return {
    weights: base,
    override: {
      parameter: key,
      fromValue,
      toValue,
    },
  }
}

export const SELECTABLE_CANDIDATES: readonly RegisteredCandidateSpec[] = (() => {
  const r20 = withSingleOverride('iorRadius', 0.2)
  const r24 = withSingleOverride('iorRadius', 0.24)
  const c24 = withSingleOverride('center', 0.24)
  const c28 = withSingleOverride('center', 0.28)
  const o65 = withSingleOverride('color', 0.65)
  const e70 = withSingleOverride('edge', 0.7)
  const l110 = withSingleOverride('contrast', 1.1)
  const s1 = withSingleOverride('smooth', 1)

  return [
    {
      id: 'V2',
      registryOrder: 1,
      role: 'incumbent',
      selectable: true,
      override: null,
      weights: cloneWeights(V2_SNAPSHOT_PARAMS),
      hypothesis:
        'Incumbent v2 baseline configuration and tie-break winner on equal screen-macro rates.',
    },
    {
      id: 'R20',
      registryOrder: 2,
      role: 'selectable',
      selectable: true,
      override: r20.override,
      weights: r20.weights,
      hypothesis:
        'Slightly narrower inhibition-of-return radius (0.20) testing portrait mask and centroid relaxation.',
    },
    {
      id: 'R24',
      registryOrder: 3,
      role: 'selectable',
      selectable: true,
      override: r24.override,
      weights: r24.weights,
      hypothesis:
        'Slightly wider inhibition-of-return radius (0.24) testing vertical separation below historical 0.26 retreat.',
    },
    {
      id: 'C24',
      registryOrder: 4,
      role: 'selectable',
      selectable: true,
      override: c24.override,
      weights: c24.weights,
      hypothesis:
        'Reduced Gaussian center-prior weight (0.24) testing peripheral CTA and corner target lift.',
    },
    {
      id: 'C28',
      registryOrder: 5,
      role: 'selectable',
      selectable: true,
      override: c28.override,
      weights: c28.weights,
      hypothesis:
        'Mild Gaussian center-prior reduction (0.28) balancing central anchors against left-column CTAs.',
    },
    {
      id: 'O65',
      registryOrder: 6,
      role: 'selectable',
      selectable: true,
      override: o65.override,
      weights: o65.weights,
      hypothesis:
        'Lower color-opponency weight (0.65) discounting decorative chromatic cards and radial blobs.',
    },
    {
      id: 'E70',
      registryOrder: 7,
      role: 'selectable',
      selectable: true,
      override: e70.override,
      weights: e70.weights,
      hypothesis:
        'Lower Sobel edge-density weight (0.70) testing dense glyph and layout border moderation.',
    },
    {
      id: 'L110',
      registryOrder: 8,
      role: 'selectable',
      selectable: true,
      override: l110.override,
      weights: l110.weights,
      hypothesis:
        'Higher multi-scale luminance contrast weight (1.10) favoring solid and outlined button structure.',
    },
    {
      id: 'S1',
      registryOrder: 9,
      role: 'selectable',
      selectable: true,
      override: s1.override,
      weights: s1.weights,
      hypothesis:
        'Narrower post-sum box-blur radius (1) preserving compact high-contrast features subject to compression stability.',
    },
  ]
})()

export const V1_HISTORICAL_CONTROL: RegisteredCandidateSpec = {
  id: 'V1',
  registryOrder: 10,
  role: 'historical-control',
  selectable: false,
  override: {
    parameter: 'iorRadius',
    fromValue: V2_SNAPSHOT_PARAMS.iorRadius,
    toValue: V1_SNAPSHOT_PARAMS.iorRadius,
  },
  weights: cloneWeights(V1_SNAPSHOT_PARAMS),
  hypothesis:
    'Kickoff v1 historical control (iorRadius 0.13); excluded from v3 selection and reported for longitudinal continuity.',
}

export const ALL_REGISTERED_MODELS: readonly RegisteredCandidateSpec[] = [
  ...SELECTABLE_CANDIDATES,
  V1_HISTORICAL_CONTROL,
]

/* ------------------------------------------------------------------ *
 * Exact rational fraction helpers for screen-macro comparisons
 * ------------------------------------------------------------------ */

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) {
    const r = x % y
    x = y
    y = r
  }
  return x === 0n ? 1n : x
}

export function makeExactFraction(numerator: number, denominator: number): ExactFraction {
  if (!Number.isInteger(numerator) || numerator < 0) {
    throw new Error(`Invalid fraction numerator: ${String(numerator)}`)
  }
  if (!Number.isInteger(denominator) || denominator <= 0) {
    throw new Error(`Invalid fraction denominator: ${String(denominator)}`)
  }
  const nBig = BigInt(numerator)
  const dBig = BigInt(denominator)
  const g = gcdBigInt(nBig, dBig)
  const redNum = Number(nBig / g)
  const redDen = Number(dBig / g)
  if (!Number.isSafeInteger(redNum) || !Number.isSafeInteger(redDen) || redDen <= 0) {
    throw new Error(`Unsafe reduced fraction: ${String(redNum)}/${String(redDen)}`)
  }
  return {
    numerator: redNum,
    denominator: redDen,
    label: `${redNum}/${redDen}`,
    rate: redNum / redDen,
  }
}

export function computeScreenMacroFraction(
  screenRows: readonly { successes: number; total: number }[],
): ExactFraction {
  if (screenRows.length === 0) {
    throw new Error('Cannot compute screen-macro fraction over 0 screens')
  }
  let sumNum = 0n
  let sumDen = 1n
  for (const row of screenRows) {
    if (
      !Number.isInteger(row.total) ||
      row.total <= 0 ||
      !Number.isInteger(row.successes) ||
      row.successes < 0 ||
      row.successes > row.total
    ) {
      throw new Error(
        `Invalid screen counts (${String(row.successes)}/${String(row.total)}) in macro fraction`,
      )
    }
    const rNum = BigInt(row.successes)
    const rDen = BigInt(row.total)
    sumNum = sumNum * rDen + rNum * sumDen
    sumDen = sumDen * rDen
    const g = gcdBigInt(sumNum, sumDen)
    sumNum /= g
    sumDen /= g
  }
  sumDen *= BigInt(screenRows.length)
  const g = gcdBigInt(sumNum, sumDen)
  const finalNum = Number(sumNum / g)
  const finalDen = Number(sumDen / g)
  return makeExactFraction(finalNum, finalDen)
}

export function compareExactFractions(a: ExactFraction, b: ExactFraction): number {
  const lhs = BigInt(a.numerator) * BigInt(b.denominator)
  const rhs = BigInt(b.numerator) * BigInt(a.denominator)
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0
}

/* ------------------------------------------------------------------ *
 * Registry & hygiene assertions
 * ------------------------------------------------------------------ */

function weightsEqual(a: SaliencyParams, b: SaliencyParams): boolean {
  return (
    a.contrast === b.contrast &&
    a.color === b.color &&
    a.edge === b.edge &&
    a.text === b.text &&
    a.center === b.center &&
    a.smooth === b.smooth &&
    a.iorRadius === b.iorRadius
  )
}

function verifyCandidateRegistryLock(): {
  selectableCandidatesLockedTo9: boolean
  singleOverridePerNeighborVerified: boolean
  engineDefaultsUnmodified: boolean
} {
  if (SELECTABLE_CANDIDATES.length !== 9) {
    throw new Error(`Expected exactly 9 selectable candidates, got ${SELECTABLE_CANDIDATES.length}`)
  }
  const keys: (keyof SaliencyParams)[] = [
    'contrast',
    'color',
    'edge',
    'text',
    'center',
    'smooth',
    'iorRadius',
  ]
  const seenIds = new Set<string>()
  for (let idx = 0; idx < SELECTABLE_CANDIDATES.length; idx++) {
    const spec = SELECTABLE_CANDIDATES[idx]
    if (spec.registryOrder !== idx + 1) {
      throw new Error(`Registry order mismatch at ${spec.id}`)
    }
    if (seenIds.has(spec.id)) {
      throw new Error(`Duplicate candidate ID ${spec.id}`)
    }
    seenIds.add(spec.id)
    const changedKeys = keys.filter((k) => spec.weights[k] !== V2_SNAPSHOT_PARAMS[k])
    if (spec.id === 'V2') {
      if (changedKeys.length !== 0 || spec.override !== null) {
        throw new Error('Incumbent V2 must have 0 parameter overrides')
      }
    } else {
      if (changedKeys.length !== 1 || spec.override === null) {
        throw new Error(
          `Selectable neighbor ${spec.id} must override exactly 1 weight (got ${changedKeys.length})`,
        )
      }
      const changed = changedKeys[0]
      if (
        spec.override.parameter !== changed ||
        spec.override.fromValue !== V2_SNAPSHOT_PARAMS[changed] ||
        spec.override.toValue !== spec.weights[changed]
      ) {
        throw new Error(`Override metadata mismatch on candidate ${spec.id}`)
      }
    }
  }
  const engineDefaultsUnmodified = weightsEqual(DEFAULT_PARAMS, V2_SNAPSHOT_PARAMS)
  if (!engineDefaultsUnmodified) {
    throw new Error(
      'DEFAULT_PARAMS in saliency.ts diverged from V2_SNAPSHOT_PARAMS during scoring-only pass',
    )
  }
  return {
    selectableCandidatesLockedTo9: true,
    singleOverridePerNeighborVerified: true,
    engineDefaultsUnmodified,
  }
}

/* ------------------------------------------------------------------ *
 * Stage 1: Track A Evaluation & Blind Selection (Zero Track B Access)
 * ------------------------------------------------------------------ */

interface RawIndexedRecord {
  recordId: string
  screenId: string
  split: SplitKind
}

function requireFiniteDistance(outcome: RecordOutcome, contextLabel: string): number {
  const d = outcome.nearestTop3WidthFraction
  if (d === null || !Number.isFinite(d) || d < 0) {
    throw new Error(`Missing or non-finite nearestTop3WidthFraction on ${contextLabel}`)
  }
  return d
}

function computeSplitReplayMetrics(
  rows: readonly SanitizedRecordOutcomeRow[],
): SplitReplayMetrics {
  if (rows.length === 0) {
    throw new Error('Empty split encountered in Track A evaluation')
  }
  let hits = 0
  let caps = 0
  let distSum = 0
  const screens = new Set<string>()
  for (const r of rows) {
    if (r.top3Hit) hits++
    if (r.capture) caps++
    distSum += r.nearestTop3WidthFraction
    screens.add(r.screenId)
  }
  return {
    records: rows.length,
    screens: screens.size,
    top3Hit: computeWilsonRate(hits, rows.length),
    capture: computeWilsonRate(caps, rows.length),
    meanNearestTop3WidthFraction: distSum / rows.length,
  }
}

function selectCandidateOnScreenSet(
  trainScreenIds: readonly string[],
  trainRecordIds: readonly string[],
  fixedByModel: Readonly<Record<RegisteredModelId, CandidateTrackAFixedEvaluation>>,
): ScreenSetSelectionResult {
  if (trainScreenIds.length === 0 || trainRecordIds.length === 0) {
    throw new Error('Selection screen/record set cannot be empty')
  }
  const trainScreenSet = new Set(trainScreenIds)
  const trainRecordSet = new Set(trainRecordIds)
  const v2Eval = fixedByModel.V2
  const v2TrainRecords = v2Eval.records.filter((r) => trainRecordSet.has(r.recordId))
  if (v2TrainRecords.length !== trainRecordIds.length) {
    throw new Error('Mismatched trainRecordIds length during Track A selection')
  }
  const v2RecordMap = new Map(v2TrainRecords.map((r) => [r.recordId, r]))
  const v2TrainScreens = v2Eval.screenMacro.perScreen.filter((s) =>
    trainScreenSet.has(s.screenId),
  )
  if (v2TrainScreens.length !== trainScreenIds.length) {
    throw new Error('Mismatched trainScreenIds length during Track A selection')
  }

  const v2PooledHits = v2TrainRecords.filter((r) => r.top3Hit).length
  const v2PooledCaps = v2TrainRecords.filter((r) => r.capture).length
  const v2MacroHit = computeScreenMacroFraction(
    v2TrainScreens.map((s) => ({ successes: s.hits, total: s.records })),
  )
  const v2MacroCap = computeScreenMacroFraction(
    v2TrainScreens.map((s) => ({ successes: s.captures, total: s.records })),
  )

  const unrankedEntries: Omit<SelectionRankingEntry, 'rankAmongEligible'>[] = []

  for (const spec of SELECTABLE_CANDIDATES) {
    const cid = spec.id as SelectableCandidateId
    const ev = fixedByModel[cid]
    const recs = ev.records.filter((r) => trainRecordSet.has(r.recordId))
    const screens = ev.screenMacro.perScreen.filter((s) => trainScreenSet.has(s.screenId))
    if (recs.length !== trainRecordIds.length || screens.length !== trainScreenIds.length) {
      throw new Error(`Incomplete training slice for candidate ${cid}`)
    }

    let pooledHits = 0
    let pooledCaptures = 0
    let captureLossesVsV2 = 0
    let hitLossesVsV2 = 0
    for (const r of recs) {
      if (!Number.isFinite(r.nearestTop3WidthFraction)) {
        throw new Error(`Non-finite distance in selection slice for ${cid}:${r.recordId}`)
      }
      if (r.top3Hit) pooledHits++
      if (r.capture) pooledCaptures++
      const base = v2RecordMap.get(r.recordId)!
      if (base.capture && !r.capture) captureLossesVsV2++
      if (base.top3Hit && !r.top3Hit) hitLossesVsV2++
    }

    const macroHit = computeScreenMacroFraction(
      screens.map((s) => ({ successes: s.hits, total: s.records })),
    )
    const macroCap = computeScreenMacroFraction(
      screens.map((s) => ({ successes: s.captures, total: s.records })),
    )
    const macroDist =
      screens.reduce((acc, s) => acc + s.meanNearestTop3WidthFraction, 0) / screens.length

    const reasons: string[] = []
    if (pooledHits < v2PooledHits) {
      reasons.push(`pooled_hit_${pooledHits}_below_v2_${v2PooledHits}`)
    }
    if (pooledCaptures < v2PooledCaps) {
      reasons.push(`pooled_capture_${pooledCaptures}_below_v2_${v2PooledCaps}`)
    }
    if (compareExactFractions(macroHit, v2MacroHit) < 0) {
      reasons.push(`macro_hit_${macroHit.label}_below_v2_${v2MacroHit.label}`)
    }
    if (compareExactFractions(macroCap, v2MacroCap) < 0) {
      reasons.push(`macro_capture_${macroCap.label}_below_v2_${v2MacroCap.label}`)
    }
    if (captureLossesVsV2 > 0) {
      reasons.push(`paired_capture_losses_${captureLossesVsV2}`)
    }

    unrankedEntries.push({
      candidateId: cid,
      registryOrder: spec.registryOrder,
      eligible: reasons.length === 0,
      ineligibleReasons: reasons,
      pooledHits,
      pooledCaptures,
      recordCount: recs.length,
      screenCount: screens.length,
      captureLossesVsV2,
      hitLossesVsV2,
      screenMacroTop3Hit: macroHit,
      screenMacroCapture: macroCap,
      screenMacroMeanNearestTop3WidthFraction: macroDist,
    })
  }

  const compareEligible = (
    a: Omit<SelectionRankingEntry, 'rankAmongEligible'>,
    b: Omit<SelectionRankingEntry, 'rankAmongEligible'>,
  ): number => {
    // 1. Higher Screen-Macro Top-3 Hit (exact fraction)
    const hitCmp = compareExactFractions(b.screenMacroTop3Hit, a.screenMacroTop3Hit)
    if (hitCmp !== 0) return hitCmp
    // 2. Higher Screen-Macro Capture (exact fraction)
    const capCmp = compareExactFractions(b.screenMacroCapture, a.screenMacroCapture)
    if (capCmp !== 0) return capCmp
    // 3. Neon Q1 Option A incumbent tie preference: if tied on (MacroHit, MacroCap), V2 wins
    const aIsV2 = a.candidateId === 'V2' ? 0 : 1
    const bIsV2 = b.candidateId === 'V2' ? 0 : 1
    if (aIsV2 !== bIsV2) return aIsV2 - bIsV2
    // 4. Lower Screen-Macro mean nearest Top-3 distance
    if (
      a.screenMacroMeanNearestTop3WidthFraction !== b.screenMacroMeanNearestTop3WidthFraction
    ) {
      return a.screenMacroMeanNearestTop3WidthFraction <
        b.screenMacroMeanNearestTop3WidthFraction
        ? -1
        : 1
    }
    // 5. Fixed registry index (1..9)
    return a.registryOrder - b.registryOrder
  }

  const eligibleSorted = unrankedEntries.filter((e) => e.eligible).sort(compareEligible)
  if (eligibleSorted.length === 0) {
    throw new Error('Empty eligible candidate set (incumbent V2 must always be eligible)')
  }
  const ineligibleSorted = unrankedEntries
    .filter((e) => !e.eligible)
    .sort((a, b) => a.registryOrder - b.registryOrder)

  const rankings: SelectionRankingEntry[] = [
    ...eligibleSorted.map((e, idx) => ({ ...e, rankAmongEligible: idx + 1 })),
    ...ineligibleSorted.map((e) => ({ ...e, rankAmongEligible: null })),
  ]

  const winner = rankings[0]
  const runnerUp = eligibleSorted.length > 1 ? eligibleSorted[1] : null

  let stage: ScreenSetSelectionResult['selectionTieBreakStage']
  let reason: string

  if (!runnerUp) {
    stage =
      winner.candidateId === 'V2'
        ? 'incumbent-v2-tie-preference'
        : 'unique-macro-hit-leader'
    reason = `Only ${winner.candidateId} satisfied all Track A eligibility guards on the ${trainScreenIds.length}-screen selection set.`
  } else if (
    compareExactFractions(winner.screenMacroTop3Hit, runnerUp.screenMacroTop3Hit) > 0
  ) {
    stage = 'unique-macro-hit-leader'
    reason = `${winner.candidateId} led eligible candidates uniquely on screen-macro Top-3 Hit (${winner.screenMacroTop3Hit.label} vs ${runnerUp.candidateId} ${runnerUp.screenMacroTop3Hit.label}).`
  } else if (
    compareExactFractions(winner.screenMacroCapture, runnerUp.screenMacroCapture) > 0
  ) {
    stage = 'macro-capture-tiebreak'
    reason = `${winner.candidateId} tied on screen-macro Top-3 Hit (${winner.screenMacroTop3Hit.label}) and led on screen-macro Capture (${winner.screenMacroCapture.label} vs ${runnerUp.candidateId} ${runnerUp.screenMacroCapture.label}).`
  } else if (winner.candidateId === 'V2') {
    stage = 'incumbent-v2-tie-preference'
    const tiedPeers = eligibleSorted
      .slice(1)
      .filter(
        (e) =>
          compareExactFractions(e.screenMacroTop3Hit, winner.screenMacroTop3Hit) === 0 &&
          compareExactFractions(e.screenMacroCapture, winner.screenMacroCapture) === 0,
      )
      .map((e) => e.candidateId)
    reason = `V2 tied for top screen-macro Top-3 Hit (${winner.screenMacroTop3Hit.label}) and Capture (${winner.screenMacroCapture.label}) against [${tiedPeers.join(', ')}] and won via Neon Q1 Option A incumbent tie preference.`
  } else if (
    winner.screenMacroMeanNearestTop3WidthFraction <
    runnerUp.screenMacroMeanNearestTop3WidthFraction
  ) {
    stage = 'macro-distance-tiebreak'
    reason = `${winner.candidateId} beat V2 on screen-macro Top-3 Hit (${winner.screenMacroTop3Hit.label} vs ${v2MacroHit.label}), tied ${runnerUp.candidateId} on (MacroHit, MacroCap), and won on lower screen-macro mean distance (${winner.screenMacroMeanNearestTop3WidthFraction.toFixed(6)}w vs ${runnerUp.screenMacroMeanNearestTop3WidthFraction.toFixed(6)}w).`
  } else {
    stage = 'registry-order-tiebreak'
    reason = `${winner.candidateId} tied ${runnerUp.candidateId} through screen-macro distance and won by earlier registry index (${winner.registryOrder} < ${runnerUp.registryOrder}).`
  }

  return {
    trainScreenIds: [...trainScreenIds],
    trainRecordIds: [...trainRecordIds],
    selectedCandidateId: winner.candidateId,
    selectionTieBreakStage: stage,
    selectionReason: reason,
    eligibleCount: eligibleSorted.length,
    rankings,
  }
}

async function evaluateTrackABlind(options: {
  recordsDir: URL
  screensDir: URL
}): Promise<{
  uniqueScreenIds: string[]
  holdoutScreenIds: string[]
  fixedReplay: Record<RegisteredModelId, CandidateTrackAFixedEvaluation>
  fullDataSelection: ScreenSetSelectionResult
  groupedLoocv: V3CandidatesDocument['groupedLoocv']
  outerScreenGroupingDisjoint: boolean
}> {
  const rawRecords = loadRecords(options.recordsDir)
  const uniqueScreenIds = [...new Set(rawRecords.map((r) => r.imageId))].sort(compareCodeUnits)
  if (uniqueScreenIds.length !== 8 || rawRecords.length !== 16) {
    throw new Error(
      `Expected Track A 16 records across 8 screens, got ${rawRecords.length} records across ${uniqueScreenIds.length} screens`,
    )
  }

  const holdoutScreenIds = [...HOLDOUT_SCREEN_IDS].sort(compareCodeUnits)
  const cache = createScreenCache()
  for (const screenId of uniqueScreenIds) {
    await renderScreen(screenId, {
      cache,
      screensDir: options.screensDir,
      analysisBoxPx: ANALYSIS_BOX_PX,
    })
  }
  for (const hId of holdoutScreenIds) {
    if (!cache.has(hId)) {
      throw new Error(`Missing expected historical holdout screen "${hId}"`)
    }
  }
  const orderedScreens = uniqueScreenIds.map((id) => cache.get(id)!)

  const indexedRecords: RawIndexedRecord[] = rawRecords.map((rec, i) => ({
    recordId: `ta-${String(i + 1).padStart(2, '0')}`,
    screenId: rec.imageId,
    split: isHoldoutScreen(rec.imageId) ? 'holdout' : 'tuning',
  }))

  const scoringConfig = {
    topK: TOP_K,
    hitWidthFraction: HIT_WIDTH_FRACTION,
    capturePercentile: CAPTURE_PERCENTILE,
  }

  // Score all registered models sequentially
  const rawOutcomesByModel = new Map<
    RegisteredModelId,
    {
      records: SanitizedRecordOutcomeRow[]
      perScreen: PerScreenReplayRow[]
    }
  >()

  for (const spec of ALL_REGISTERED_MODELS) {
    const screenResults = evaluateScreenSet(orderedScreens, spec.weights)
    const recordRows: SanitizedRecordOutcomeRow[] = []

    for (let i = 0; i < rawRecords.length; i++) {
      const rawRec = rawRecords[i]
      const meta = indexedRecords[i]
      const screen = cache.get(rawRec.imageId)!
      const sal = screenResults.get(rawRec.imageId)!
      const outcome = scoreRecord(rawRec, screen, sal, scoringConfig)
      const dist = requireFiniteDistance(outcome, `${spec.id}:${meta.recordId}`)
      recordRows.push({
        recordId: meta.recordId,
        screenId: meta.screenId,
        split: meta.split,
        top3Hit: outcome.top3Hit,
        capture: outcome.capture,
        nearestTop3WidthFraction: dist,
      })
    }

    const perScreen: PerScreenReplayRow[] = uniqueScreenIds.map((screenId) => {
      const sRecs = recordRows.filter((r) => r.screenId === screenId)
      const sal = screenResults.get(screenId)!
      const hits = sRecs.filter((r) => r.top3Hit).length
      const captures = sRecs.filter((r) => r.capture).length
      const meanDist =
        sRecs.reduce((acc, r) => acc + r.nearestTop3WidthFraction, 0) / sRecs.length
      return {
        screenId,
        split: isHoldoutScreen(screenId) ? 'holdout' : 'tuning',
        records: sRecs.length,
        hits,
        captures,
        hitRate: hits / sRecs.length,
        captureRate: captures / sRecs.length,
        meanNearestTop3WidthFraction: meanDist,
        top3Fixations: sal.fixations
          .slice(0, TOP_K)
          .map((f) => ({ x: f.x, y: f.y, value: f.value })),
      }
    })

    rawOutcomesByModel.set(spec.id, { records: recordRows, perScreen })
  }

  const v2Base = rawOutcomesByModel.get('V2')!
  const v2RecordById = new Map(v2Base.records.map((r) => [r.recordId, r]))
  const v2ScreenById = new Map(v2Base.perScreen.map((s) => [s.screenId, s]))

  const computePairedVsV2 = (
    records: readonly SanitizedRecordOutcomeRow[],
    perScreen: readonly PerScreenReplayRow[],
  ): TrackAPairedVsV2 => {
    const hitGainedRecordIds: string[] = []
    const hitLostRecordIds: string[] = []
    const hitTiedPassRecordIds: string[] = []
    const hitTiedFailRecordIds: string[] = []
    const captureGainedRecordIds: string[] = []
    const captureLostRecordIds: string[] = []
    const captureTiedPassRecordIds: string[] = []
    const captureTiedFailRecordIds: string[] = []
    const holdoutHitGainedRecordIds: string[] = []
    const holdoutHitLostRecordIds: string[] = []
    const holdoutCaptureLostRecordIds: string[] = []

    for (const r of records) {
      const base = v2RecordById.get(r.recordId)!
      if (!base.top3Hit && r.top3Hit) {
        hitGainedRecordIds.push(r.recordId)
        if (r.split === 'holdout') holdoutHitGainedRecordIds.push(r.recordId)
      } else if (base.top3Hit && !r.top3Hit) {
        hitLostRecordIds.push(r.recordId)
        if (r.split === 'holdout') holdoutHitLostRecordIds.push(r.recordId)
      } else if (base.top3Hit && r.top3Hit) {
        hitTiedPassRecordIds.push(r.recordId)
      } else {
        hitTiedFailRecordIds.push(r.recordId)
      }

      if (!base.capture && r.capture) {
        captureGainedRecordIds.push(r.recordId)
      } else if (base.capture && !r.capture) {
        captureLostRecordIds.push(r.recordId)
        if (r.split === 'holdout') holdoutCaptureLostRecordIds.push(r.recordId)
      } else if (base.capture && r.capture) {
        captureTiedPassRecordIds.push(r.recordId)
      } else {
        captureTiedFailRecordIds.push(r.recordId)
      }
    }

    const screensHitImprovedIds: string[] = []
    const screensHitRegressedIds: string[] = []
    const screensCaptureImprovedIds: string[] = []
    const screensCaptureRegressedIds: string[] = []

    for (const s of perScreen) {
      const baseS = v2ScreenById.get(s.screenId)!
      if (s.hits > baseS.hits) screensHitImprovedIds.push(s.screenId)
      else if (s.hits < baseS.hits) screensHitRegressedIds.push(s.screenId)
      if (s.captures > baseS.captures) screensCaptureImprovedIds.push(s.screenId)
      else if (s.captures < baseS.captures) screensCaptureRegressedIds.push(s.screenId)
    }

    return {
      netHitDelta: hitGainedRecordIds.length - hitLostRecordIds.length,
      netCaptureDelta: captureGainedRecordIds.length - captureLostRecordIds.length,
      hitGainedRecordIds,
      hitLostRecordIds,
      hitTiedPassRecordIds,
      hitTiedFailRecordIds,
      captureGainedRecordIds,
      captureLostRecordIds,
      captureTiedPassRecordIds,
      captureTiedFailRecordIds,
      holdoutHitGainedRecordIds,
      holdoutHitLostRecordIds,
      holdoutCaptureLostRecordIds,
      screensHitImprovedIds,
      screensHitRegressedIds,
      screensCaptureImprovedIds,
      screensCaptureRegressedIds,
    }
  }

  const fixedReplay = {} as Record<RegisteredModelId, CandidateTrackAFixedEvaluation>
  for (const spec of ALL_REGISTERED_MODELS) {
    const { records, perScreen } = rawOutcomesByModel.get(spec.id)!
    const tuningRows = records.filter((r) => r.split === 'tuning')
    const holdoutRows = records.filter((r) => r.split === 'holdout')

    const macroHit = computeScreenMacroFraction(
      perScreen.map((s) => ({ successes: s.hits, total: s.records })),
    )
    const macroCap = computeScreenMacroFraction(
      perScreen.map((s) => ({ successes: s.captures, total: s.records })),
    )
    const macroMeanDist =
      perScreen.reduce((acc, s) => acc + s.meanNearestTop3WidthFraction, 0) / perScreen.length

    fixedReplay[spec.id] = {
      modelId: spec.id,
      all: computeSplitReplayMetrics(records),
      historical: {
        tuning: computeSplitReplayMetrics(tuningRows),
        holdout: computeSplitReplayMetrics(holdoutRows),
      },
      screenMacro: {
        screens: perScreen.length,
        top3Hit: macroHit,
        capture: macroCap,
        meanNearestTop3WidthFraction: macroMeanDist,
        perScreen,
      },
      pairedVsV2: computePairedVsV2(records, perScreen),
      records,
    }
  }

  // Verify exact Day 0 parity on V1 and V2 before running selection
  const baselineChecks: [number | string, number | string, string][] = [
    [fixedReplay.V1.historical.tuning.top3Hit.successes, 5, 'V1 tuning hit'],
    [fixedReplay.V1.historical.holdout.top3Hit.successes, 1, 'V1 holdout hit'],
    [fixedReplay.V1.all.top3Hit.successes, 6, 'V1 all hit'],
    [fixedReplay.V1.all.capture.successes, 14, 'V1 all capture'],
    [fixedReplay.V1.screenMacro.top3Hit.label, '3/10', 'V1 macro hit'],
    [fixedReplay.V1.screenMacro.capture.label, '14/15', 'V1 macro capture'],
    [fixedReplay.V2.historical.tuning.top3Hit.successes, 7, 'V2 tuning hit'],
    [fixedReplay.V2.historical.holdout.top3Hit.successes, 2, 'V2 holdout hit'],
    [fixedReplay.V2.all.top3Hit.successes, 9, 'V2 all hit'],
    [fixedReplay.V2.all.capture.successes, 14, 'V2 all capture'],
    [fixedReplay.V2.screenMacro.top3Hit.label, '67/120', 'V2 macro hit'],
    [fixedReplay.V2.screenMacro.capture.label, '14/15', 'V2 macro capture'],
  ]
  for (const [got, want, label] of baselineChecks) {
    if (got !== want) {
      throw new Error(`Day 0 baseline parity check failed on ${label}: got ${got}, expected ${want}`)
    }
  }

  // Full-data finalist selection (8 screens, 16 records, blind to Track B)
  const allRecordIds = indexedRecords.map((r) => r.recordId)
  const fullDataSelection = selectCandidateOnScreenSet(
    uniqueScreenIds,
    allRecordIds,
    fixedReplay,
  )

  // 8-screen grouped outer LOOCV (exclude every record sharing testScreenId)
  const folds: GroupedLoocvFoldRow[] = []
  const seenOuterTestRecords = new Set<string>()
  const selectedCounts: Record<SelectableCandidateId, number> = {
    V2: 0,
    R20: 0,
    R24: 0,
    C24: 0,
    C28: 0,
    O65: 0,
    E70: 0,
    L110: 0,
    S1: 0,
  }

  const outOfFoldRecordMap = new Map<string, OutOfFoldSelectedRecordRow>()

  const buildFoldTestSummary = (
    modelId: RegisteredModelId,
    testScreenId: string,
  ): OuterFoldTestScreenSummary => {
    const ev = fixedReplay[modelId]
    const recs = ev.records.filter((r) => r.screenId === testScreenId)
    const screenRow = ev.screenMacro.perScreen.find((s) => s.screenId === testScreenId)
    if (!screenRow || recs.length === 0) {
      throw new Error(`Missing test screen slice ${testScreenId} for ${modelId}`)
    }
    return {
      modelId,
      hits: screenRow.hits,
      captures: screenRow.captures,
      records: screenRow.records,
      hitRate: screenRow.hitRate,
      captureRate: screenRow.captureRate,
      meanNearestTop3WidthFraction: screenRow.meanNearestTop3WidthFraction,
      recordOutcomes: recs,
    }
  }

  for (let idx = 0; idx < uniqueScreenIds.length; idx++) {
    const testScreenId = uniqueScreenIds[idx]
    const testRecordIds = indexedRecords
      .filter((r) => r.screenId === testScreenId)
      .map((r) => r.recordId)
    const trainScreenIds = uniqueScreenIds.filter((s) => s !== testScreenId)
    const trainRecordIds = indexedRecords
      .filter((r) => r.screenId !== testScreenId)
      .map((r) => r.recordId)

    // Strict zero-leakage assertions
    if (trainScreenIds.length !== 7 || trainScreenIds.includes(testScreenId)) {
      throw new Error(`Outer fold ${testScreenId} violated 7-screen exclusion`)
    }
    if (testRecordIds.length + trainRecordIds.length !== 16) {
      throw new Error(`Outer fold ${testScreenId} record partition did not sum to 16`)
    }
    for (const tid of testRecordIds) {
      if (trainRecordIds.includes(tid)) {
        throw new Error(`Outer fold ${testScreenId} leaked test record ${tid} into training`)
      }
      if (seenOuterTestRecords.has(tid)) {
        throw new Error(`Duplicate outer test evaluation for record ${tid}`)
      }
      seenOuterTestRecords.add(tid)
    }

    const foldSelection = selectCandidateOnScreenSet(
      trainScreenIds,
      trainRecordIds,
      fixedReplay,
    )
    const chosenId = foldSelection.selectedCandidateId
    selectedCounts[chosenId]++

    const selectedTest = buildFoldTestSummary(chosenId, testScreenId)
    const v2Test = buildFoldTestSummary('V2', testScreenId)
    const v1Test = buildFoldTestSummary('V1', testScreenId)

    for (const r of selectedTest.recordOutcomes) {
      outOfFoldRecordMap.set(r.recordId, {
        ...r,
        selectedCandidateId: chosenId,
      })
    }

    folds.push({
      foldIndex: idx + 1,
      testScreenId,
      testSplit: isHoldoutScreen(testScreenId) ? 'holdout' : 'tuning',
      testRecordIds,
      trainScreenIds,
      trainRecordIds,
      selectedCandidateId: chosenId,
      selectionTieBreakStage: foldSelection.selectionTieBreakStage,
      selectionReason: foldSelection.selectionReason,
      trainRankings: foldSelection.rankings,
      testEvaluation: {
        selected: selectedTest,
        v2Fixed: v2Test,
        v1Fixed: v1Test,
      },
    })
  }

  if (folds.length !== 8 || seenOuterTestRecords.size !== 16) {
    throw new Error('Grouped LOOCV failed 8-screen / 16-record disjoint coverage check')
  }

  // Order out-of-fold records in canonical ta-01..ta-16 sequence
  const orderedOutOfFoldRecords: OutOfFoldSelectedRecordRow[] = indexedRecords.map((meta) => {
    const row = outOfFoldRecordMap.get(meta.recordId)
    if (!row) throw new Error(`Missing out-of-fold record outcome for ${meta.recordId}`)
    return row
  })

  const summarizeOuterProcedure = (
    label: string,
    pickScreen: (f: GroupedLoocvFoldRow) => OuterFoldTestScreenSummary,
  ): GroupedOutOfFoldAggregate => {
    let totalHits = 0
    let totalCaps = 0
    let totalRecs = 0
    let weightedDistSum = 0
    let screenDistSum = 0
    const hitPairs: { successes: number; total: number }[] = []
    const capPairs: { successes: number; total: number }[] = []

    for (const f of folds) {
      const s = pickScreen(f)
      totalHits += s.hits
      totalCaps += s.captures
      totalRecs += s.records
      weightedDistSum += s.meanNearestTop3WidthFraction * s.records
      screenDistSum += s.meanNearestTop3WidthFraction
      hitPairs.push({ successes: s.hits, total: s.records })
      capPairs.push({ successes: s.captures, total: s.records })
    }

    if (totalRecs !== 16) {
      throw new Error(`Expected 16 outer records in ${label}, got ${totalRecs}`)
    }

    return {
      label,
      records: totalRecs,
      screens: folds.length,
      pooledTop3Hit: computeWilsonRate(totalHits, totalRecs),
      pooledCapture: computeWilsonRate(totalCaps, totalRecs),
      pooledMeanNearestTop3WidthFraction: weightedDistSum / totalRecs,
      screenMacroTop3Hit: computeScreenMacroFraction(hitPairs),
      screenMacroCapture: computeScreenMacroFraction(capPairs),
      screenMacroMeanNearestTop3WidthFraction: screenDistSum / folds.length,
    }
  }

  const selectedOuterSummary = summarizeOuterProcedure(
    '8-screen grouped LOOCV selected-per-fold out-of-fold evaluation',
    (f) => f.testEvaluation.selected,
  )
  const v2OuterSummary = summarizeOuterProcedure(
    'Fixed v2 evaluated on identical 8-screen outer partitions (0 fits)',
    (f) => f.testEvaluation.v2Fixed,
  )
  const v1OuterSummary = summarizeOuterProcedure(
    'Fixed v1 evaluated on identical 8-screen outer partitions (0 fits)',
    (f) => f.testEvaluation.v1Fixed,
  )

  const outerPerScreenRows: PerScreenReplayRow[] = folds.map((f) => ({
    screenId: f.testScreenId,
    split: f.testSplit,
    records: f.testEvaluation.selected.records,
    hits: f.testEvaluation.selected.hits,
    captures: f.testEvaluation.selected.captures,
    hitRate: f.testEvaluation.selected.hitRate,
    captureRate: f.testEvaluation.selected.captureRate,
    meanNearestTop3WidthFraction: f.testEvaluation.selected.meanNearestTop3WidthFraction,
    top3Fixations: [],
  }))
  const fullOuterPaired = computePairedVsV2(orderedOutOfFoldRecords, outerPerScreenRows)

  return {
    uniqueScreenIds,
    holdoutScreenIds,
    fixedReplay,
    fullDataSelection,
    outerScreenGroupingDisjoint: true,
    groupedLoocv: {
      method: '8-screen-grouped-loocv',
      outerFolds: 8,
      innerFitsPerCandidate: 0,
      caveat:
        'Each outer fold excludes every record sharing testScreenId during 7-screen selection. Because all 8 screens were inspected when designing the bounded registry, this audits within-dataset screen-leakage sensitivity and selection stability rather than unseen-population generalization.',
      foldSelections: folds.map((f) => ({
        testScreenId: f.testScreenId,
        selectedCandidateId: f.selectedCandidateId,
      })),
      selectedCandidateFoldCounts: selectedCounts,
      outOfFold: {
        selectedProcedure: {
          ...selectedOuterSummary,
          pairedVsV2: {
            netHitDelta: fullOuterPaired.netHitDelta,
            netCaptureDelta: fullOuterPaired.netCaptureDelta,
            hitGainedRecordIds: fullOuterPaired.hitGainedRecordIds,
            hitLostRecordIds: fullOuterPaired.hitLostRecordIds,
            hitTiedPassRecordIds: fullOuterPaired.hitTiedPassRecordIds,
            hitTiedFailRecordIds: fullOuterPaired.hitTiedFailRecordIds,
            captureGainedRecordIds: fullOuterPaired.captureGainedRecordIds,
            captureLostRecordIds: fullOuterPaired.captureLostRecordIds,
            captureTiedPassRecordIds: fullOuterPaired.captureTiedPassRecordIds,
            captureTiedFailRecordIds: fullOuterPaired.captureTiedFailRecordIds,
            screensHitImprovedIds: fullOuterPaired.screensHitImprovedIds,
            screensHitRegressedIds: fullOuterPaired.screensHitRegressedIds,
            screensCaptureImprovedIds: fullOuterPaired.screensCaptureImprovedIds,
            screensCaptureRegressedIds: fullOuterPaired.screensCaptureRegressedIds,
          },
          records: orderedOutOfFoldRecords,
        },
        v2FixedMatched: v2OuterSummary,
        v1FixedMatched: v1OuterSummary,
      },
      folds,
    },
  }
}

/* ------------------------------------------------------------------ *
 * Stage 2: Track B Evaluation Across All Registered Models
 * ------------------------------------------------------------------ */

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

async function evaluateTrackBAllModels(options: {
  manifestPath: string
}): Promise<{
  manifest: TrackBManifest
  manifestSha256: string
  floatTolerance: number
  trackBPixelIsolationZeroOutOfMaskLeaks: boolean
  v2DirectionalAtLeast10Of11: boolean
  neonQ3OptionACeilingNote: string
  evaluations: Record<RegisteredModelId, CandidateTrackBEvaluation>
}> {
  if (!existsSync(options.manifestPath)) {
    throw new Error(`Missing Track B manifest at ${options.manifestPath}`)
  }
  const manifestRaw = readFileSync(options.manifestPath, 'utf8')
  const manifestSha256 = sha256Hex(manifestRaw)
  const manifest = JSON.parse(manifestRaw) as TrackBManifest
  const baseDir = dirname(options.manifestPath)

  if (!Array.isArray(manifest.pairs) || manifest.pairs.length !== 14) {
    throw new Error(
      `Expected 14 Track B pairs in manifest, got ${String(manifest.pairs?.length)}`,
    )
  }

  const seenPairIds = new Set<string>()
  for (const p of manifest.pairs) {
    if (seenPairIds.has(p.id)) {
      throw new Error(`Duplicate Track B pair ID "${p.id}"`)
    }
    seenPairIds.add(p.id)
    if (p.isolationCheck?.outOfMaskDiffPixels !== 0) {
      throw new Error(`${p.id}: outOfMaskDiffPixels !== 0`)
    }
  }

  const floatTolerance = manifest.floatTolerance ?? 1e-6

  const compactPairsByModel = new Map<RegisteredModelId, CompactPairEvaluation[]>()
  const checkedRegionsByModel = new Map<RegisteredModelId, number>()
  const maxFactorErrByModel = new Map<RegisteredModelId, number>()

  for (const spec of ALL_REGISTERED_MODELS) {
    compactPairsByModel.set(spec.id, [])
    checkedRegionsByModel.set(spec.id, 0)
    maxFactorErrByModel.set(spec.id, 0)
  }

  // Sequentially decode one pair at a time to keep peak RAM minimal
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

    for (const spec of ALL_REGISTERED_MODELS) {
      const ev = evaluatePairForModel(
        pair,
        imgA,
        chA,
        imgB,
        chB,
        spec.weights,
        floatTolerance,
      )

      checkedRegionsByModel.set(
        spec.id,
        (checkedRegionsByModel.get(spec.id) ?? 0) + ev.checkedFactorRegions,
      )
      maxFactorErrByModel.set(
        spec.id,
        Math.max(maxFactorErrByModel.get(spec.id) ?? 0, ev.maxFactorSumError),
      )

      const ranks: Record<string, { rankA: 1 | 2 | 3 | 4; rankB: 1 | 2 | 3 | 4 }> = {}
      for (const roiId of Object.keys(ev.result.sideA.rois)) {
        ranks[roiId] = {
          rankA: ev.result.sideA.rois[roiId].r,
          rankB: ev.result.sideB.rois[roiId].r,
        }
      }

      compactPairsByModel.get(spec.id)!.push({
        pairId: pair.id,
        category: pair.category,
        isVerificationPreset: pair.isVerificationPreset,
        pass: ev.result.pass,
        passedAssertions: ev.result.passedAssertions,
        totalAssertions: ev.result.totalAssertions,
        failedAssertionIds: ev.result.failedAssertionIds,
        ranks,
        deltas: ev.result.deltas,
        stabilityDiagnostics: ev.result.stabilityDiagnostics,
        assertions: ev.result.assertions,
      })
    }
  }

  const summaryByModel = new Map<RegisteredModelId, ModelTrackBSummary>()
  for (const spec of ALL_REGISTERED_MODELS) {
    const pairs = compactPairsByModel.get(spec.id)!
    const checkedRegions = checkedRegionsByModel.get(spec.id)!
    const maxAbsError = maxFactorErrByModel.get(spec.id)!

    const all = summarizeSubset(
      pairs.map((p) => ({ id: p.pairId, pass: p.pass })),
      14,
      `${spec.id}:all`,
    )
    const directional = summarizeSubset(
      pairs
        .filter((p) => p.category === 'directional')
        .map((p) => ({ id: p.pairId, pass: p.pass })),
      11,
      `${spec.id}:directional`,
    )
    const stability = summarizeSubset(
      pairs
        .filter((p) => p.category === 'stability')
        .map((p) => ({ id: p.pairId, pass: p.pass })),
      3,
      `${spec.id}:stability`,
    )
    const verificationPresets = summarizeSubset(
      pairs
        .filter((p) => p.isVerificationPreset)
        .map((p) => ({ id: p.pairId, pass: p.pass })),
      4,
      `${spec.id}:verificationPresets`,
    )

    summaryByModel.set(spec.id, {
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
    })
  }

  // Verify V1 and V2 parity against locked Track B report counts
  const v2Summary = summaryByModel.get('V2')!
  const v1Summary = summaryByModel.get('V1')!
  if (
    v2Summary.directional.passed !== 7 ||
    v2Summary.stability.passed !== 3 ||
    v2Summary.verificationPresets.passed !== 2 ||
    v1Summary.directional.passed !== 7 ||
    v1Summary.stability.passed !== 3 ||
    v1Summary.verificationPresets.passed !== 2
  ) {
    throw new Error('Track B V1/V2 baseline counts diverged from locked 82fc731 snapshot')
  }

  const v2Pairs = compactPairsByModel.get('V2')!
  const v2PassByPair = new Map(v2Pairs.map((p) => [p.pairId, p.pass]))

  const evaluations = {} as Record<RegisteredModelId, CandidateTrackBEvaluation>
  for (const spec of ALL_REGISTERED_MODELS) {
    const summary = summaryByModel.get(spec.id)!
    const pairs = compactPairsByModel.get(spec.id)!

    const dirPairs = pairs.filter((p) => p.category === 'directional')
    const stabPairs = pairs.filter((p) => p.category === 'stability')
    const presetPairs = pairs.filter((p) => p.isVerificationPreset)

    const directionalGainedIds = dirPairs
      .filter((p) => !v2PassByPair.get(p.pairId) && p.pass)
      .map((p) => p.pairId)
    const directionalLostIds = dirPairs
      .filter((p) => v2PassByPair.get(p.pairId) && !p.pass)
      .map((p) => p.pairId)
    const directionalTiedPassIds = dirPairs
      .filter((p) => v2PassByPair.get(p.pairId) && p.pass)
      .map((p) => p.pairId)
    const directionalTiedFailIds = dirPairs
      .filter((p) => !v2PassByPair.get(p.pairId) && !p.pass)
      .map((p) => p.pairId)

    const presetGainedIds = presetPairs
      .filter((p) => !v2PassByPair.get(p.pairId) && p.pass)
      .map((p) => p.pairId)
    const presetLostIds = presetPairs
      .filter((p) => v2PassByPair.get(p.pairId) && !p.pass)
      .map((p) => p.pairId)

    const stabilityGainedIds = stabPairs
      .filter((p) => !v2PassByPair.get(p.pairId) && p.pass)
      .map((p) => p.pairId)
    const stabilityLostIds = stabPairs
      .filter((p) => v2PassByPair.get(p.pairId) && !p.pass)
      .map((p) => p.pairId)

    const allGainedIds = pairs
      .filter((p) => !v2PassByPair.get(p.pairId) && p.pass)
      .map((p) => p.pairId)
    const allLostIds = pairs
      .filter((p) => v2PassByPair.get(p.pairId) && !p.pass)
      .map((p) => p.pairId)

    evaluations[spec.id] = {
      modelId: spec.id,
      summary,
      pairedVsV2: {
        directionalPassDelta:
          summary.directional.passed - v2Summary.directional.passed,
        stabilityPassDelta: summary.stability.passed - v2Summary.stability.passed,
        presetPassDelta:
          summary.verificationPresets.passed -
          v2Summary.verificationPresets.passed,
        allPassDelta: summary.all.passed - v2Summary.all.passed,
        directionalGainedIds,
        directionalLostIds,
        directionalTiedPassIds,
        directionalTiedFailIds,
        presetGainedIds,
        presetLostIds,
        stabilityGainedIds,
        stabilityLostIds,
        allGainedIds,
        allLostIds,
      },
      pairs,
    }
  }

  const v2CeilingTriggered = v2Summary.directional.passed >= 10
  const ceilingNote = v2CeilingTriggered
    ? `Incumbent v2 passed ${v2Summary.directional.passed}/11 directional pairs (>= 10/11); under Neon Q3 Option A, retain v2.`
    : `Incumbent v2 passed ${v2Summary.directional.passed}/11 directional pairs (< 10/11); under Neon Q3 Option A, adoption requires 3/3 stability, 4/4 verification presets, >= ${Math.max(9, v2Summary.directional.passed + 2)}/11 directional passes (+2 over v2), and 0 v2 directional pass-to-fail losses.`

  return {
    manifest,
    manifestSha256,
    floatTolerance,
    trackBPixelIsolationZeroOutOfMaskLeaks: true,
    v2DirectionalAtLeast10Of11: v2CeilingTriggered,
    neonQ3OptionACeilingNote: ceilingNote,
    evaluations,
  }
}

/* ------------------------------------------------------------------ *
 * Stage 3: Locked Gate Application (G0-G4) & Per-Candidate Gate Table
 * ------------------------------------------------------------------ */

export async function buildV3CandidatesBenchmark(
  options: {
    recordsDir?: URL
    screensDir?: URL
    manifestPath?: string
  } = {},
): Promise<V3CandidatesDocument> {
  const recordsDir = options.recordsDir ?? DEFAULT_RECORDS_DIR
  const screensDir = options.screensDir ?? DEFAULT_SCREENS_DIR
  const manifestPath = options.manifestPath ?? fileURLToPath(DEFAULT_MANIFEST_URL)

  const lockVerification = verifyCandidateRegistryLock()

  // Stage 1: Track A evaluation & blind selection
  const trackAResult = await evaluateTrackABlind({ recordsDir, screensDir })

  // Stage 2: Track B evaluation
  const trackBResult = await evaluateTrackBAllModels({ manifestPath })

  // Locked thresholds (CODEX_PASS3_NEON_PACKET.md §5 & NEON-20261222-CHECKPOINT-04 all A)
  const minPooledHit = makeExactFraction(9, 16)
  const minPooledCapture = makeExactFraction(14, 16)
  const minMacroHit = makeExactFraction(67, 120)
  const minMacroCapture = makeExactFraction(14, 15)
  const minHoldoutHit = makeExactFraction(2, 3)
  const exactHoldoutCapture = makeExactFraction(3, 3)

  const minDirectional = makeExactFraction(9, 11)
  const exactPresets = makeExactFraction(4, 4)
  const exactStability = makeExactFraction(3, 3)

  const v2TrackB = trackBResult.evaluations.V2
  const v2DirectionalPassed = v2TrackB.summary.directional.passed
  const v2CeilingTriggered = v2DirectionalPassed >= 10

  // Gate G0
  const g0Pass =
    lockVerification.selectableCandidatesLockedTo9 &&
    lockVerification.singleOverridePerNeighborVerified &&
    lockVerification.engineDefaultsUnmodified &&
    trackAResult.outerScreenGroupingDisjoint &&
    trackBResult.trackBPixelIsolationZeroOutOfMaskLeaks

  // Gate G1: full-data Track A winner !== V2
  const finalistId = trackAResult.fullDataSelection.selectedCandidateId
  const g1Pass = finalistId !== 'V2'
  const g1Detail = g1Pass
    ? `Full-data 8-screen Track A selector chose non-incumbent finalist ${finalistId}: ${trackAResult.fullDataSelection.selectionReason}`
    : `Full-data 8-screen Track A selector chose incumbent V2: ${trackAResult.fullDataSelection.selectionReason}`

  // Gate G2: Track A fixed-finalist non-inferiority on c*
  const finalistFixed = trackAResult.fixedReplay[finalistId]
  const g2Checks = {
    pooledHitAtLeast9Of16: finalistFixed.all.top3Hit.successes >= 9,
    pooledCaptureAtLeast14Of16: finalistFixed.all.capture.successes >= 14,
    screenMacroHitAtLeast67Of120:
      compareExactFractions(finalistFixed.screenMacro.top3Hit, minMacroHit) >= 0,
    screenMacroCaptureAtLeast14Of15:
      compareExactFractions(finalistFixed.screenMacro.capture, minMacroCapture) >= 0,
    zeroCaptureLossesVsV2: finalistFixed.pairedVsV2.captureLostRecordIds.length === 0,
    historicalHoldoutHitAtLeast2Of3:
      finalistFixed.historical.holdout.top3Hit.successes >= 2,
    historicalHoldoutCaptureExact3Of3:
      finalistFixed.historical.holdout.capture.successes === 3,
  }
  const g2Pass = Object.values(g2Checks).every(Boolean)

  // Gate G3: Track A 8-screen grouped LOOCV selection-procedure audit
  const groupedOut = trackAResult.groupedLoocv.outOfFold.selectedProcedure
  const g3Checks = {
    outerPooledHitAtLeast9Of16: groupedOut.pooledTop3Hit.successes >= 9,
    outerPooledCaptureAtLeast14Of16: groupedOut.pooledCapture.successes >= 14,
    outerScreenMacroHitAtLeast67Of120:
      compareExactFractions(groupedOut.screenMacroTop3Hit, minMacroHit) >= 0,
    outerScreenMacroCaptureAtLeast14Of15:
      compareExactFractions(groupedOut.screenMacroCapture, minMacroCapture) >= 0,
    zeroOuterCaptureLossesVsV2:
      groupedOut.pairedVsV2.captureLostRecordIds.length === 0,
  }
  const g3Pass = Object.values(g3Checks).every(Boolean)

  // Gate G4: Track B monotonicity and stability on c* (no second-finalist shopping)
  const finalistTrackB = trackBResult.evaluations[finalistId]
  const g4Checks = {
    stabilityExact3Of3: finalistTrackB.summary.stability.passed === 3,
    verificationPresetsExact4Of4:
      finalistTrackB.summary.verificationPresets.passed === 4,
    directionalAtLeast9Of11: finalistTrackB.summary.directional.passed >= 9,
    directionalLiftAtLeastPlus2VsV2:
      !v2CeilingTriggered &&
      finalistTrackB.summary.directional.passed >= v2DirectionalPassed + 2,
    zeroV2DirectionalPassLosses:
      finalistTrackB.pairedVsV2.directionalLostIds.length === 0,
    factorSumWithinTolerance: finalistTrackB.summary.factorSumCheck.pass,
  }
  const finalistTrackBConditionsPass = Object.values(g4Checks).every(Boolean)
  const g4EvaluatedOnFinalist = g1Pass
  const g4Pass = g4EvaluatedOnFinalist && finalistTrackBConditionsPass

  const adoptFinalist = g0Pass && g1Pass && g2Pass && g3Pass && g4Pass

  // Build per-candidate gate table for all 9 selectable points + V1 control
  const fullDataRankById = new Map(
    trackAResult.fullDataSelection.rankings.map((r) => [r.candidateId, r]),
  )

  const buildCandidateGateRow = (spec: RegisteredCandidateSpec): CandidateGateTableRow => {
    const fixed = trackAResult.fixedReplay[spec.id]
    const tb = trackBResult.evaluations[spec.id]
    const rankInfo = spec.selectable
      ? fullDataRankById.get(spec.id as SelectableCandidateId) ?? null
      : null

    const winsG1 =
      spec.selectable && spec.id !== 'V2' && finalistId === spec.id
    const passPooledHit = fixed.all.top3Hit.successes >= 9
    const passPooledCap = fixed.all.capture.successes >= 14
    const passMacroHit =
      compareExactFractions(fixed.screenMacro.top3Hit, minMacroHit) >= 0
    const strictlyBeatsV2MacroHit =
      compareExactFractions(fixed.screenMacro.top3Hit, minMacroHit) > 0
    const passMacroCap =
      compareExactFractions(fixed.screenMacro.capture, minMacroCapture) >= 0
    const strictlyBeatsV2MacroCap =
      compareExactFractions(fixed.screenMacro.capture, minMacroCapture) > 0
    const passZeroCapLoss = fixed.pairedVsV2.captureLostRecordIds.length === 0
    const passHoldoutHit = fixed.historical.holdout.top3Hit.successes >= 2
    const passHoldoutCap = fixed.historical.holdout.capture.successes === 3

    const passesAllG2 =
      passPooledHit &&
      passPooledCap &&
      passMacroHit &&
      passMacroCap &&
      passZeroCapLoss &&
      passHoldoutHit &&
      passHoldoutCap

    const selectedFolds = spec.selectable
      ? trackAResult.groupedLoocv.foldSelections
          .filter((f) => f.selectedCandidateId === spec.id)
          .map((f) => f.testScreenId)
      : []

    const dirPassed = tb.summary.directional.passed
    const passDir9 = dirPassed >= 9
    const dirLift = tb.pairedVsV2.directionalPassDelta
    const passDirPlus2 = !v2CeilingTriggered && dirPassed >= v2DirectionalPassed + 2
    const passZeroDirLoss = tb.pairedVsV2.directionalLostIds.length === 0
    const passPresets4 = tb.summary.verificationPresets.passed === 4
    const passStab3 = tb.summary.stability.passed === 3
    const passFactorSum = tb.summary.factorSumCheck.pass

    const passesAllG4 =
      passStab3 &&
      passPresets4 &&
      passDir9 &&
      passDirPlus2 &&
      passZeroDirLoss &&
      passFactorSum

    const failedClauses: string[] = []
    if (!spec.selectable) {
      failedClauses.push('excluded_historical_control')
    } else if (spec.id === 'V2') {
      failedClauses.push('incumbent_baseline_not_v3_challenger')
    } else if (!winsG1) {
      failedClauses.push(
        `G1_not_selected_on_full_Track_A_(selected_${finalistId})`,
      )
    }

    if (!passPooledHit) {
      failedClauses.push(
        `G2_TrackA_pooled_hit_${fixed.all.top3Hit.successes}/16_below_9/16`,
      )
    }
    if (!passPooledCap) {
      failedClauses.push(
        `G2_TrackA_pooled_capture_${fixed.all.capture.successes}/16_below_14/16`,
      )
    }
    if (!passMacroHit) {
      failedClauses.push(
        `G2_TrackA_macro_hit_${fixed.screenMacro.top3Hit.label}_below_67/120`,
      )
    }
    if (!passMacroCap) {
      failedClauses.push(
        `G2_TrackA_macro_capture_${fixed.screenMacro.capture.label}_below_14/15`,
      )
    }
    if (!passZeroCapLoss) {
      failedClauses.push(
        `G2_TrackA_paired_capture_losses_${fixed.pairedVsV2.captureLostRecordIds.join(',')}`,
      )
    }
    if (!passHoldoutHit) {
      failedClauses.push(
        `G2_TrackA_historical_holdout_hit_${fixed.historical.holdout.top3Hit.successes}/3_below_2/3`,
      )
    }
    if (!passHoldoutCap) {
      failedClauses.push(
        `G2_TrackA_historical_holdout_capture_${fixed.historical.holdout.capture.successes}/3_below_3/3`,
      )
    }
    if (spec.selectable && spec.id !== 'V2' && !g3Pass) {
      failedClauses.push('G3_TrackA_grouped_LOOCV_below_v2_floor')
    }
    if (!passStab3) {
      failedClauses.push(
        `G4_TrackB_stability_${tb.summary.stability.passed}/3_below_3/3_(failed_${tb.summary.stability.failedIds.join(',')})`,
      )
    }
    if (!passPresets4) {
      failedClauses.push(
        `G4_TrackB_presets_${tb.summary.verificationPresets.passed}/4_below_4/4_(failed_${tb.summary.verificationPresets.failedIds.join(',')})`,
      )
    }
    if (!passDir9) {
      failedClauses.push(
        `G4_TrackB_directional_${dirPassed}/11_below_9/11`,
      )
    }
    if (!passDirPlus2) {
      failedClauses.push(
        `G4_TrackB_directional_lift_${dirLift >= 0 ? `+${dirLift}` : String(dirLift)}_below_+2_vs_v2`,
      )
    }
    if (!passZeroDirLoss) {
      failedClauses.push(
        `G4_TrackB_v2_directional_losses_${tb.pairedVsV2.directionalLostIds.join(',')}`,
      )
    }
    if (!passFactorSum) {
      failedClauses.push('G4_TrackB_factor_sum_parity_exceeded_tolerance')
    }

    const overallAdoptionPass =
      spec.selectable &&
      spec.id !== 'V2' &&
      g0Pass &&
      winsG1 &&
      passesAllG2 &&
      g3Pass &&
      passesAllG4

    let disposition: CandidateGateTableRow['disposition']
    if (!spec.selectable) {
      disposition = 'historical-control'
    } else if (overallAdoptionPass && adoptFinalist && finalistId === spec.id) {
      disposition = 'adopted-v3'
    } else if (spec.id === 'V2') {
      disposition = 'retained-incumbent-v2'
    } else {
      disposition = 'rejected-candidate'
    }

    return {
      candidateId: spec.id,
      registryOrder: spec.registryOrder,
      role: spec.role,
      selectable: spec.selectable,
      override: spec.override,
      trackAFixed: {
        eligibleOnFullData: rankInfo ? rankInfo.eligible : false,
        fullDataEligibleRank: rankInfo ? rankInfo.rankAmongEligible : null,
        winsG1FullDataSelection: winsG1,
        pooledHit: `${fixed.all.top3Hit.successes}/${fixed.all.top3Hit.n}`,
        passPooledHitMin9Of16: passPooledHit,
        pooledCapture: `${fixed.all.capture.successes}/${fixed.all.capture.n}`,
        passPooledCaptureMin14Of16: passPooledCap,
        screenMacroHit: fixed.screenMacro.top3Hit,
        passScreenMacroHitMin67Of120: passMacroHit,
        strictlyBeatsV2ScreenMacroHit: strictlyBeatsV2MacroHit,
        screenMacroCapture: fixed.screenMacro.capture,
        passScreenMacroCaptureMin14Of15: passMacroCap,
        strictlyBeatsV2ScreenMacroCapture: strictlyBeatsV2MacroCap,
        captureLossesVsV2: fixed.pairedVsV2.captureLostRecordIds.length,
        captureLostRecordIds: fixed.pairedVsV2.captureLostRecordIds,
        passZeroCaptureLosses: passZeroCapLoss,
        historicalHoldoutHit: `${fixed.historical.holdout.top3Hit.successes}/${fixed.historical.holdout.top3Hit.n}`,
        passHistoricalHoldoutHitMin2Of3: passHoldoutHit,
        historicalHoldoutCapture: `${fixed.historical.holdout.capture.successes}/${fixed.historical.holdout.capture.n}`,
        passHistoricalHoldoutCaptureExact3Of3: passHoldoutCap,
        passesAllG2FixedConditions: passesAllG2,
      },
      trackAGrouped: {
        selectedInOuterFoldsCount: selectedFolds.length,
        selectedInOuterFoldScreenIds: selectedFolds,
        groupedProcedurePassesG3: g3Pass,
      },
      trackB: {
        directional: `${dirPassed}/${tb.summary.directional.total}`,
        directionalPassed: dirPassed,
        passDirectionalMin9Of11: passDir9,
        directionalLiftVsV2: dirLift,
        passDirectionalPlus2VsV2: passDirPlus2,
        v2DirectionalPassLosses: tb.pairedVsV2.directionalLostIds.length,
        directionalLostVsV2Ids: tb.pairedVsV2.directionalLostIds,
        passZeroV2DirectionalLosses: passZeroDirLoss,
        directionalGainedVsV2Ids: tb.pairedVsV2.directionalGainedIds,
        verificationPresets: `${tb.summary.verificationPresets.passed}/${tb.summary.verificationPresets.total}`,
        presetPassedIds: tb.summary.verificationPresets.passedIds,
        presetFailedIds: tb.summary.verificationPresets.failedIds,
        passVerificationPresetsExact4Of4: passPresets4,
        stability: `${tb.summary.stability.passed}/${tb.summary.stability.total}`,
        stabilityPassedIds: tb.summary.stability.passedIds,
        stabilityFailedIds: tb.summary.stability.failedIds,
        passStabilityExact3Of3: passStab3,
        factorSumMaxAbsError: tb.summary.factorSumCheck.maxAbsError,
        passFactorSumCheck: passFactorSum,
        passesAllG4TrackBConditions: passesAllG4,
      },
      overallAdoptionPass,
      disposition,
      failedGateClauses: failedClauses,
    }
  }

  const perCandidateTable = SELECTABLE_CANDIDATES.map((spec) =>
    buildCandidateGateRow(spec),
  )
  const historicalControlRow = buildCandidateGateRow(V1_HISTORICAL_CONTROL)

  const adoptedSpec = adoptFinalist
    ? SELECTABLE_CANDIDATES.find((c) => c.id === finalistId)!
    : SELECTABLE_CANDIDATES[0]

  const decisionSummary = adoptFinalist
    ? `Adopt ${finalistId} as v3: won full-data Track A selection (${finalistFixed.screenMacro.top3Hit.label} macro Hit, ${finalistFixed.screenMacro.capture.label} macro Capture) and passed G2 fixed replay, G3 8-screen grouped LOOCV (${groupedOut.screenMacroTop3Hit.label} macro Hit), and G4 Track B (${finalistTrackB.summary.directional.passed}/11 directional, 4/4 presets, 3/3 stability, 0 v2 losses).`
    : !g1Pass
      ? `Retain v2: incumbent V2 won full-data Track A selection (G1 not triggered); 8-screen grouped LOOCV scored ${groupedOut.pooledTop3Hit.successes}/16 pooled Hit (${groupedOut.screenMacroTop3Hit.label} macro Hit) and ${groupedOut.pooledCapture.successes}/16 Capture (${groupedOut.screenMacroCapture.label} macro Capture), and no registered single-parameter neighbor met the locked Track A + Track B (directional >= 9/11, presets 4/4, stability 3/3, 0 v2 losses) adoption bar.`
      : `Retain v2: Track A finalist ${finalistId} did not clear all locked G2-G4 gates (G2=${String(g2Pass)}, G3=${String(g3Pass)}, G4=${String(g4Pass)}: Track B directional ${finalistTrackB.summary.directional.passed}/11, presets ${finalistTrackB.summary.verificationPresets.passed}/4, stability ${finalistTrackB.summary.stability.passed}/3, v2 directional losses ${finalistTrackB.pairedVsV2.directionalLostIds.length}); per single-finalist lock, retain incumbent v2 without threshold relaxation.`

  const doc: V3CandidatesDocument = {
    schemaVersion: V3_CANDIDATES_SCHEMA_VERSION,
    baselineCommit: BASELINE_COMMIT,
    decisionPacketId: DECISION_PACKET_ID,
    decisionRuleOption: DECISION_OPTION,
    candidates: {
      selectableCount: SELECTABLE_CANDIDATES.length,
      selectable: SELECTABLE_CANDIDATES.map((c) => ({
        ...c,
        weights: cloneWeights(c.weights),
        override: c.override ? { ...c.override } : null,
      })),
      historicalControl: {
        ...V1_HISTORICAL_CONTROL,
        weights: cloneWeights(V1_HISTORICAL_CONTROL.weights),
        override: V1_HISTORICAL_CONTROL.override
          ? { ...V1_HISTORICAL_CONTROL.override }
          : null,
      },
    },
    datasets: {
      trackA: {
        records: 16,
        screens: trackAResult.uniqueScreenIds.length,
        holdoutScreenIds: trackAResult.holdoutScreenIds,
        analysisBoxPx: ANALYSIS_BOX_PX,
        topK: TOP_K,
        hitWidthFraction: HIT_WIDTH_FRACTION,
        capturePercentile: CAPTURE_PERCENTILE,
        ciMethod: 'wilson',
        confidenceLevel: CONFIDENCE_LEVEL,
      },
      trackB: {
        manifestSha256: trackBResult.manifestSha256,
        pairCount: trackBResult.manifest.pairCount,
        directionalCount: trackBResult.manifest.directionalCount,
        stabilityCount: trackBResult.manifest.stabilityCount,
        verificationPresetCount: trackBResult.manifest.verificationPresetCount,
        humanLabels: 0,
        analysisBoxPx: trackBResult.manifest.analysisBoxPx,
        floatTolerance: trackBResult.floatTolerance,
        unrankedFixationRank: 4,
        signedDeltaConvention: 'B_minus_A',
      },
    },
    trackA: {
      selectionBlindToTrackB: true,
      fullDataSelection: trackAResult.fullDataSelection,
      fixedReplay: trackAResult.fixedReplay,
    },
    groupedLoocv: trackAResult.groupedLoocv,
    trackB: {
      v2DirectionalAtLeast10Of11: trackBResult.v2DirectionalAtLeast10Of11,
      neonQ3OptionACeilingNote: trackBResult.neonQ3OptionACeilingNote,
      evaluations: trackBResult.evaluations,
    },
    gates: {
      noSecondFinalistShopping: true,
      thresholds: {
        trackA: {
          pooledHitMin: minPooledHit,
          pooledCaptureMin: minPooledCapture,
          screenMacroHitMin: minMacroHit,
          screenMacroCaptureMin: minMacroCapture,
          maxCaptureLossesVsV2: 0,
          historicalHoldoutHitMin: minHoldoutHit,
          historicalHoldoutCaptureExact: exactHoldoutCapture,
        },
        trackB: {
          directionalMin: minDirectional,
          directionalMinLiftOverV2: 2,
          v2DirectionalCeilingAutoRetainAtLeast: 10,
          v2DirectionalActual: v2DirectionalPassed,
          v2DirectionalCeilingTriggered: v2CeilingTriggered,
          verificationPresetsExact: exactPresets,
          stabilityExact: exactStability,
          maxV2DirectionalPassLosses: 0,
          factorSumTolerance: trackBResult.floatTolerance,
        },
      },
      protocolPipeline: {
        g0PreRunLock: {
          pass: g0Pass,
          selectableCandidatesLockedTo9:
            lockVerification.selectableCandidatesLockedTo9,
          singleOverridePerNeighborVerified:
            lockVerification.singleOverridePerNeighborVerified,
          outerScreenGroupingDisjoint: trackAResult.outerScreenGroupingDisjoint,
          trackBPixelIsolationZeroOutOfMaskLeaks:
            trackBResult.trackBPixelIsolationZeroOutOfMaskLeaks,
          engineDefaultsUnmodified: lockVerification.engineDefaultsUnmodified,
        },
        g1FullDataWinner: {
          finalistCandidateId: finalistId,
          pass: g1Pass,
          detail: g1Detail,
        },
        g2FixedFinalistNonInferiority: {
          evaluatedCandidateId: finalistId,
          pass: g2Pass,
          checks: g2Checks,
        },
        g3GroupedLoocvAudit: {
          pass: g3Pass,
          checks: g3Checks,
        },
        g4TrackBMonotonicityAndStability: {
          evaluatedOnFinalist: g4EvaluatedOnFinalist,
          finalistCandidateId: finalistId,
          skippedBecauseG1SelectedIncumbentV2: !g1Pass,
          finalistTrackBConditionsPass,
          pass: g4Pass,
          checks: g4Checks,
        },
      },
      perCandidateTable,
      historicalControlRow,
    },
    decision: {
      action: adoptFinalist ? 'adopt-v3' : 'retain-v2',
      adoptedModelId: adoptFinalist ? 'v3' : 'v2',
      adoptedCandidateId: adoptedSpec.id as SelectableCandidateId,
      trackAFinalistCandidateId: finalistId,
      adoptedWeights: cloneWeights(adoptedSpec.weights),
      engineDefaultChangedInThisPass: false,
      summary: decisionSummary,
    },
  }

  validateV3CandidatesDocument(doc)
  return doc
}

/* ------------------------------------------------------------------ *
 * Mechanical Document & Hygiene Validation (MG-01, MG-02, MG-09)
 * ------------------------------------------------------------------ */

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

function validateSerializedHygiene(serialized: string): void {
  if (!serialized.endsWith('\n') || serialized.endsWith('\n\n')) {
    throw new Error('Serialized JSON violated single-trailing-LF rule')
  }
  const mg01Match = serialized.match(/\/home\/|\/Users\/|\/tmp\/|timestamp|ms\b/i)
  if (mg01Match) {
    throw new Error(
      `Serialized JSON triggered MG-01 forbidden metadata pattern: "${mg01Match[0]}"`,
    )
  }
  const rawRecordFileMatch = serialized.match(/\bt1-0[01][0-9]-[a-z0-9-]+\.json\b/i)
  if (rawRecordFileMatch) {
    throw new Error(
      `Serialized JSON leaked raw Track A record filename: "${rawRecordFileMatch[0]}"`,
    )
  }
}

function validateV3CandidatesDocument(doc: V3CandidatesDocument): void {
  assertAllNumbersFinite(doc)
  if (doc.candidates.selectable.length !== 9) {
    throw new Error('Selectable candidate count must equal 9')
  }
  if (doc.groupedLoocv.folds.length !== 8) {
    throw new Error('Grouped LOOCV must contain exactly 8 screen folds')
  }
  if (doc.gates.perCandidateTable.length !== 9) {
    throw new Error('Per-candidate gate table must cover all 9 selectable candidates')
  }
  validateSerializedHygiene(JSON.stringify(doc, null, 2) + '\n')
}

/* ------------------------------------------------------------------ *
 * CLI Entrypoint
 * ------------------------------------------------------------------ */

function parseCliArgs(argv: readonly string[]): {
  outPath: string
  recordsDir?: URL
  screensDir?: URL
  manifestPath?: string
} {
  let outArg: string | null = null
  let recordsArg: string | null = null
  let screensArg: string | null = null
  let manifestArg: string | null = null

  const readFlagValue = (flag: string, next: string | undefined): string => {
    if (next === undefined || next.trim().length === 0) {
      throw new Error(`Missing path value after ${flag}`)
    }
    return next
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out') {
      if (outArg !== null) throw new Error('Duplicate --out option')
      outArg = readFlagValue('--out', argv[++i])
    } else if (arg.startsWith('--out=')) {
      if (outArg !== null) throw new Error('Duplicate --out option')
      const val = arg.slice('--out='.length)
      if (val.trim().length === 0) throw new Error('Empty path in --out=<path>')
      outArg = val
    } else if (arg === '--records-dir') {
      if (recordsArg !== null) throw new Error('Duplicate --records-dir option')
      recordsArg = readFlagValue('--records-dir', argv[++i])
    } else if (arg.startsWith('--records-dir=')) {
      if (recordsArg !== null) throw new Error('Duplicate --records-dir option')
      const val = arg.slice('--records-dir='.length)
      if (val.trim().length === 0) throw new Error('Empty path in --records-dir=<path>')
      recordsArg = val
    } else if (arg === '--screens-dir') {
      if (screensArg !== null) throw new Error('Duplicate --screens-dir option')
      screensArg = readFlagValue('--screens-dir', argv[++i])
    } else if (arg.startsWith('--screens-dir=')) {
      if (screensArg !== null) throw new Error('Duplicate --screens-dir option')
      const val = arg.slice('--screens-dir='.length)
      if (val.trim().length === 0) throw new Error('Empty path in --screens-dir=<path>')
      screensArg = val
    } else if (arg === '--manifest') {
      if (manifestArg !== null) throw new Error('Duplicate --manifest option')
      manifestArg = readFlagValue('--manifest', argv[++i])
    } else if (arg.startsWith('--manifest=')) {
      if (manifestArg !== null) throw new Error('Duplicate --manifest option')
      const val = arg.slice('--manifest='.length)
      if (val.trim().length === 0) throw new Error('Empty path in --manifest=<path>')
      manifestArg = val
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  const toDirUrl = (p: string): URL => {
    const abs = resolve(process.cwd(), p)
    return new URL(`file://${abs.endsWith('/') ? abs : `${abs}/`}`)
  }

  return {
    outPath:
      outArg !== null ? resolve(process.cwd(), outArg) : fileURLToPath(DEFAULT_OUT_URL),
    ...(recordsArg !== null ? { recordsDir: toDirUrl(recordsArg) } : {}),
    ...(screensArg !== null ? { screensDir: toDirUrl(screensArg) } : {}),
    ...(manifestArg !== null
      ? { manifestPath: resolve(process.cwd(), manifestArg) }
      : {}),
  }
}

function writeJsonAtomic(outPath: string, payload: V3CandidatesDocument): void {
  const dir = dirname(outPath)
  mkdirSync(dir, { recursive: true })
  const serialized = JSON.stringify(payload, null, 2) + '\n'
  validateSerializedHygiene(serialized)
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
  const { outPath, recordsDir, screensDir, manifestPath } = parseCliArgs(
    process.argv.slice(2),
  )
  const doc = await buildV3CandidatesBenchmark({
    recordsDir,
    screensDir,
    manifestPath,
  })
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
    console.error(`score-v3 error: ${message}`)
    process.exit(1)
  })
}
