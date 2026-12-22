export type RoiAssertionMetric = 'delta_P' | 'abs_delta_P' | 'delta_S' | 'abs_delta_S' |
  'delta_F_L' | 'rank_no_worsen' | 'rank_B_max' | 'abs_delta_rank'

export type AssertionOperator = '<=' | '>=' | '='

export interface RoiAssertion {
  id: string
  metric: RoiAssertionMetric
  roiId: string
  op: AssertionOperator
  threshold: number
  unit: 'pp' | 'rank' | 'weighted_score'
  integerExact: boolean
}

interface RoiValues {
  P: number
  S: number
  r: number
  F_L: number
}

export function checkOperator(
  actual: number, op: AssertionOperator, threshold: number, integerExact: boolean, epsilon: number,
): boolean {
  if (!Number.isFinite(actual) || !Number.isFinite(threshold)) return false
  if (integerExact && (!Number.isInteger(actual) || !Number.isInteger(threshold))) return false
  const tolerance = integerExact ? 0 : epsilon
  if (op === '<=') return actual <= threshold + tolerance
  if (op === '>=') return actual >= threshold - tolerance
  return Math.abs(actual - threshold) <= tolerance
}

export function roiAssertionActual(metric: RoiAssertionMetric, before: RoiValues, after: RoiValues): number {
  switch (metric) {
    case 'delta_P': return after.P - before.P
    case 'abs_delta_P': return Math.abs(after.P - before.P)
    case 'delta_S': return after.S - before.S
    case 'abs_delta_S': return Math.abs(after.S - before.S)
    case 'delta_F_L': return after.F_L - before.F_L
    case 'rank_no_worsen': return after.r - before.r
    case 'rank_B_max': return after.r
    case 'abs_delta_rank': return Math.abs(after.r - before.r)
  }
}
