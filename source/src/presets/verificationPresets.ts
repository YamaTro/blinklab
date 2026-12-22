import { computeFixationRank, type ComparisonMode } from '../engine/comparison.ts'
import { checkOperator, roiAssertionActual, type RoiAssertion } from '../engine/roiAssertions.ts'
import type { NormRect, SaliencyResult } from '../engine/saliency.ts'

export const VERIFICATION_TOLERANCE = 1e-6

type VerificationId = 'TB-01' | 'TB-02' | 'TB-03' | 'TB-04'
type PixelRect = [x: number, y: number, width: number, height: number]

interface VerificationSide {
  assetId: string
  cta: NormRect
  rois: Readonly<Record<string, NormRect>>
}

interface VerificationPreset {
  id: VerificationId
  before: VerificationSide
  after: VerificationSide
  assertions: readonly RoiAssertion[]
  expectedV2Pass: boolean
}

function preset(
  id: VerificationId,
  [width, height]: [number, number],
  regions: { cta: PixelRect } & Record<string, PixelRect>,
  assertions: readonly RoiAssertion[],
  expectedV2Pass: boolean,
): VerificationPreset {
  const rois = Object.fromEntries(Object.entries(regions).map(([key, [x, y, w, h]]) => [
    key, { x: x / width, y: y / height, w: w / width, h: h / height },
  ]))
  const asset = id.toLowerCase()
  return {
    id,
    before: { assetId: asset + '-a', cta: rois.cta, rois },
    after: { assetId: asset + '-b', cta: rois.cta, rois },
    assertions,
    expectedV2Pass,
  }
}

function assertion(
  id: string, metric: RoiAssertion['metric'], roiId: string,
  op: RoiAssertion['op'], threshold: number, unit: RoiAssertion['unit'] = 'pp',
): RoiAssertion {
  return { id, metric, roiId, op, threshold, unit, integerExact: unit === 'rank' }
}

// Locked regions and clauses from test-data/track-b/manifest.json.
export const VERIFICATION_PRESETS = [
  preset('TB-01', [1440, 900], { cta: [104, 470, 264, 84], promo: [955, 126, 360, 145] }, [
    assertion('tb01_promo_delta_p', 'delta_P', 'promo', '<=', -0.35),
    assertion('tb01_cta_delta_s', 'delta_S', 'cta', '>=', 0.25),
    assertion('tb01_cta_rank_hold', 'rank_no_worsen', 'cta', '<=', 0, 'rank'),
  ], true),
  preset('TB-02', [1440, 900], { cta: [112, 470, 260, 88], code: [790, 180, 510, 500] }, [
    assertion('tb02_cta_delta_s', 'delta_S', 'cta', '>=', 0.50),
    assertion('tb02_cta_delta_fl', 'delta_F_L', 'cta', '>=', 0.01, 'weighted_score'),
    assertion('tb02_code_abs_delta_p', 'abs_delta_P', 'code', '<=', 4),
  ], false),
  preset('TB-03', [390, 844], { cta: [22, 746, 346, 64], product: [38, 140, 314, 315] }, [
    assertion('tb03_cta_delta_p', 'delta_P', 'cta', '>=', 0.10),
    assertion('tb03_cta_rank_hold', 'rank_no_worsen', 'cta', '<=', 0, 'rank'),
    assertion('tb03_product_abs_delta_p', 'abs_delta_P', 'product', '<=', 2),
  ], false),
  preset('TB-04', [1440, 900], { cta: [1130, 26, 220, 64], chart: [500, 275, 410, 240] }, [
    assertion('tb04_chart_delta_p', 'delta_P', 'chart', '<=', -0.20),
    assertion('tb04_cta_delta_s', 'delta_S', 'cta', '>=', 0.25),
  ], true),
] as const

export function getVerificationPreset(id: string | null | undefined): VerificationPreset | undefined {
  return VERIFICATION_PRESETS.find((entry) => entry.id === id)
}

export function verificationImageSide(assetId: string): VerificationSide | undefined {
  return VERIFICATION_PRESETS.flatMap(({ before, after }) => [before, after])
    .find((side) => side.assetId === assetId)
}

export function verificationRois({ before, after }: VerificationPreset) {
  return { before: before.rois, after: after.rois }
}

export function matchesVerificationPreset(
  preset: VerificationPreset,
  input: {
    mode: ComparisonMode
    stress: 'glare' | null
    before: { assetId: string | null; cta: NormRect | null }
    after: { assetId: string | null; cta: NormRect | null }
  },
): boolean {
  return input.mode === 'pair' && input.stress === null &&
    (['before', 'after'] as const).every((side) => {
      const { assetId, cta } = input[side]
      const expected = preset[side]
      return assetId === expected.assetId && cta !== null &&
        (['x', 'y', 'w', 'h'] as const).every((key) => cta[key] === expected.cta[key])
    })
}

export function evaluateVerificationPreset(
  preset: VerificationPreset, before: SaliencyResult, after: SaliencyResult,
) {
  const roiValues = (result: SaliencyResult, side: VerificationSide, id: string) => {
    const stats = result.diagnostics?.rois[id]
    if (!stats?.factors) return null
    return {
      P: stats.pixelShare,
      S: stats.peakShare,
      r: computeFixationRank(result.fixations, side.rois[id]) ?? 4,
      F_L: stats.factors.factors.contrast,
    }
  }

  const checks = []
  for (const spec of preset.assertions) {
    const a = roiValues(before, preset.before, spec.roiId)
    const b = roiValues(after, preset.after, spec.roiId)
    if (!a || !b) return null
    const actual = roiAssertionActual(spec.metric, a, b)
    const pass = checkOperator(actual, spec.op, spec.threshold, spec.integerExact, VERIFICATION_TOLERANCE)
    checks.push({ ...spec, actual, pass })
  }
  return checks
}
