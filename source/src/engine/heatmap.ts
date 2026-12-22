/**
 * Heatmap colour mapping helpers (shared by the canvas renderer).
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

type Stop = { t: number; c: Rgb }

/**
 * UI palette keys.
 *
 * - `cividis` is the default for Predict: a perceptually uniform ramp whose
 *   lightness increases monotonically, so the map stays readable with
 *   colour-vision deficiency and in greyscale.
 * - `original` is the historic blue -> purple -> pink -> yellow ramp and is
 *   kept for existing callers and for direct A/B comparison.
 */
export type HeatPalette = 'cividis' | 'original'

const ORIGINAL_STOPS: Stop[] = [
  { t: 0.0, c: { r: 18, g: 24, b: 48 } },
  { t: 0.25, c: { r: 37, g: 99, b: 235 } },
  { t: 0.5, c: { r: 139, g: 92, b: 246 } },
  { t: 0.75, c: { r: 244, g: 114, b: 182 } },
  { t: 1.0, c: { r: 253, g: 224, b: 71 } },
]

/** Sampled Cividis ramp at 0 / .25 / .50 / .75 / 1. */
const CIVIDIS_STOPS: Stop[] = [
  { t: 0.0, c: { r: 0x00, g: 0x22, b: 0x4e } }, // #00224E
  { t: 0.25, c: { r: 0x43, g: 0x4e, b: 0x6c } }, // #434E6C
  { t: 0.5, c: { r: 0x7c, g: 0x7b, b: 0x78 } }, // #7C7B78
  { t: 0.75, c: { r: 0xbc, g: 0xae, b: 0x6c } }, // #BCAE6C
  { t: 1.0, c: { r: 0xfe, g: 0xe8, b: 0x38 } }, // #FEE838
]

function ramp(stops: Stop[], t: number): Rgb {
  const v = t < 0 ? 0 : t > 1 ? 1 : t
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]
    const b = stops[i + 1]
    if (v >= a.t && v <= b.t) {
      const k = (v - a.t) / (b.t - a.t || 1)
      return {
        r: Math.round(a.c.r + (b.c.r - a.c.r) * k),
        g: Math.round(a.c.g + (b.c.g - a.c.g) * k),
        b: Math.round(a.c.b + (b.c.b - a.c.b) * k),
      }
    }
  }
  return stops[stops.length - 1].c
}

/**
 * Map a 0..1 saliency value to a colour ramp.
 *
 * The default preserves the original ramp for callers without a UI palette.
 */
export function heatColor(t: number, palette: HeatPalette = 'original'): Rgb {
  return ramp(palette === 'original' ? ORIGINAL_STOPS : CIVIDIS_STOPS, t)
}

const DIFF_NEGATIVE: Rgb = { r: 33, g: 102, b: 172 } // #2166AC (-1.0)
const DIFF_ZERO: Rgb = { r: 241, g: 245, b: 249 } // #F1F5F9 (0.0)
const DIFF_POSITIVE: Rgb = { r: 180, g: 83, b: 9 } // #B45309 (+1.0)

/**
 * Map a signed cellwise difference (After - Before) in [-1, +1] to a diverging
 * blue -> neutral slate -> amber ramp (#2166AC -> #F1F5F9 -> #B45309).
 */
export function differenceColor(delta: number): Rgb {
  const v = delta < -1 ? -1 : delta > 1 ? 1 : delta
  if (v < 0) {
    const k = -v
    return {
      r: Math.round(DIFF_ZERO.r + (DIFF_NEGATIVE.r - DIFF_ZERO.r) * k),
      g: Math.round(DIFF_ZERO.g + (DIFF_NEGATIVE.g - DIFF_ZERO.g) * k),
      b: Math.round(DIFF_ZERO.b + (DIFF_NEGATIVE.b - DIFF_ZERO.b) * k),
    }
  }
  const k = v
  return {
    r: Math.round(DIFF_ZERO.r + (DIFF_POSITIVE.r - DIFF_ZERO.r) * k),
    g: Math.round(DIFF_ZERO.g + (DIFF_POSITIVE.g - DIFF_ZERO.g) * k),
    b: Math.round(DIFF_ZERO.b + (DIFF_POSITIVE.b - DIFF_ZERO.b) * k),
  }
}
