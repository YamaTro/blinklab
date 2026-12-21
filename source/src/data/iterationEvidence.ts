import type { SaliencyParams } from '../engine/saliency'

export type StudyModel = 'v1' | 'v2'

// Snapshots transcribed from the benchmark files at these commits.
export const evidenceSources = {
  replay: { commit: 'f306d3debcbdf735ba66d41af6f59d5a3cc9e0ea', path: 'source/benchmark/baseline-v1-v2.json' },
  trackB: { commit: '82fc731db548f5e45e9585844345e3155cbe7faf', path: 'source/benchmark/track-b-v1-v2.json' },
  v3: { commit: '6ea3b3c5faeaacf4f728aa110d78ab772ecc00da', path: 'source/benchmark/v3-candidates.json' },
}

export const studyModels: Readonly<Record<StudyModel, Readonly<SaliencyParams>>> = {
  v1: { contrast: 1, color: 0.75, edge: 0.8, text: 0.7, center: 0.32, smooth: 2, iorRadius: 0.13 },
  v2: { contrast: 1, color: 0.75, edge: 0.8, text: 0.7, center: 0.32, smooth: 2, iorRadius: 0.22 },
}

export type ReplayMetric = {
  successes: number
  n: number
  rate: number
  ci95: { low: number; high: number }
}

type ReplayScores = Record<'top3Hit' | 'capture', ReplayMetric>

export const replayDataset = {
  records: 16,
  screens: 8,
  holdoutScreenIds: ['holdout-01-shop', 'holdout-02-delivery-mobile', 'holdout-03-news'],
  topK: 3,
  hitWidthFraction: 0.12,
  capturePercentile: 0.8,
  confidenceLevel: 0.95,
}

export const fixedReplay: Record<'all' | 'tuning' | 'holdout', Record<StudyModel, ReplayScores>> = {
  all: {
    v1: {
      top3Hit: { successes: 6, n: 16, rate: 0.375, ci95: { low: 0.18481232558863633, high: 0.6135895945449727 } },
      capture: { successes: 14, n: 16, rate: 0.875, ci95: { low: 0.639771727342413, high: 0.9650225122567595 } },
    },
    v2: {
      top3Hit: { successes: 9, n: 16, rate: 0.5625, ci95: { low: 0.331785563988119, high: 0.7690134759450765 } },
      capture: { successes: 14, n: 16, rate: 0.875, ci95: { low: 0.639771727342413, high: 0.9650225122567595 } },
    },
  },
  tuning: {
    v1: {
      top3Hit: { successes: 5, n: 13, rate: 0.38461538461538464, ci95: { low: 0.17709707797762575, high: 0.6447710848733431 } },
      capture: { successes: 11, n: 13, rate: 0.8461538461538461, ci95: { low: 0.5776536898051745, high: 0.9567418216419186 } },
    },
    v2: {
      top3Hit: { successes: 7, n: 13, rate: 0.5384615384615384, ci95: { low: 0.29143795714506004, high: 0.7679393219046169 } },
      capture: { successes: 11, n: 13, rate: 0.8461538461538461, ci95: { low: 0.5776536898051745, high: 0.9567418216419186 } },
    },
  },
  holdout: {
    v1: {
      top3Hit: { successes: 1, n: 3, rate: 0.3333333333333333, ci95: { low: 0.06149194472039621, high: 0.7923403991979522 } },
      capture: { successes: 3, n: 3, rate: 1, ci95: { low: 0.4385029682449546, high: 1 } },
    },
    v2: {
      top3Hit: { successes: 2, n: 3, rate: 0.6666666666666666, ci95: { low: 0.2076596008020477, high: 0.9385080552796037 } },
      capture: { successes: 3, n: 3, rate: 1, ci95: { low: 0.4385029682449546, high: 1 } },
    },
  },
}

export const groupedLoocv = {
  screens: 8,
  top3Hit: { successes: 8, n: 16 },
  capture: { successes: 14, n: 16 },
  macroHit: '13/30',
  macroCapture: '14/15',
}

type PairCount = { passed: number; total: number }

export const trackBResults: Record<'directional' | 'stability' | 'verificationPresets', Record<StudyModel, PairCount>> = {
  directional: { v1: { passed: 7, total: 11 }, v2: { passed: 7, total: 11 } },
  stability: { v1: { passed: 3, total: 3 }, v2: { passed: 3, total: 3 } },
  verificationPresets: { v1: { passed: 2, total: 4 }, v2: { passed: 2, total: 4 } },
}

export const trackBHumanLabels = 0

export const calibrationDecision = {
  adoptedModel: 'v2',
  fullDataWinner: 'V2',
  groupedPass: false,
  finalistTrackBEvaluated: false,
  directionalMin: '9/11',
  directionalMinLiftOverV2: 2,
  maxV2DirectionalPassLosses: 0,
}

type CandidateResult = {
  id: string
  parameter: keyof SaliencyParams
  value: number
  hit: string
  macroHit: string
  capture: string
  fixedPass: boolean
  directional: string
  presets: string
  stability: string
  trackBPass: boolean
}

export const rejectedCandidates: readonly CandidateResult[] = [
  {
    id: 'R20', parameter: 'iorRadius', value: 0.2,
    hit: '8/16', macroHit: '13/30', capture: '14/16', fixedPass: false,
    directional: '7/11', presets: '2/4', stability: '3/3', trackBPass: false,
  },
  {
    id: 'R24', parameter: 'iorRadius', value: 0.24,
    hit: '8/16', macroHit: '9/20', capture: '14/16', fixedPass: false,
    directional: '7/11', presets: '2/4', stability: '3/3', trackBPass: false,
  },
  {
    id: 'C24', parameter: 'center', value: 0.24,
    hit: '9/16', macroHit: '67/120', capture: '14/16', fixedPass: true,
    directional: '7/11', presets: '2/4', stability: '2/3', trackBPass: false,
  },
  {
    id: 'C28', parameter: 'center', value: 0.28,
    hit: '9/16', macroHit: '67/120', capture: '14/16', fixedPass: true,
    directional: '7/11', presets: '2/4', stability: '3/3', trackBPass: false,
  },
  {
    id: 'O65', parameter: 'color', value: 0.65,
    hit: '9/16', macroHit: '67/120', capture: '14/16', fixedPass: true,
    directional: '7/11', presets: '2/4', stability: '3/3', trackBPass: false,
  },
  {
    id: 'E70', parameter: 'edge', value: 0.7,
    hit: '9/16', macroHit: '67/120', capture: '14/16', fixedPass: true,
    directional: '7/11', presets: '2/4', stability: '2/3', trackBPass: false,
  },
  {
    id: 'L110', parameter: 'contrast', value: 1.1,
    hit: '9/16', macroHit: '67/120', capture: '14/16', fixedPass: true,
    directional: '7/11', presets: '2/4', stability: '2/3', trackBPass: false,
  },
  {
    id: 'S1', parameter: 'smooth', value: 1,
    hit: '8/16', macroHit: '31/60', capture: '14/16', fixedPass: false,
    directional: '7/11', presets: '2/4', stability: '2/3', trackBPass: false,
  },
]
