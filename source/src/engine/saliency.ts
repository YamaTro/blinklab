/**
 * BlinkLab saliency engine.
 *
 * Pure TypeScript, zero DOM dependencies, so the exact same code runs inside the
 * Web Worker (browser) and inside the Node measurement script (scripts/measure.ts).
 *
 * Theory: an Itti-Koch style centre-surround model. We build four separable
 * feature channels per pixel:
 *   1. multi-scale luminance contrast (local std-dev at several scales plus a
 *      centre-surround difference across scales),
 *   2. colour opponency (R-G and B-Y), both raw and centre-surround,
 *   3. Sobel edge density,
 *   4. text-block density (broad, block-level density of fine edges),
 * plus a mild centre bias prior. The channel weights live in SaliencyParams so
 * that v2 can retune them without touching the pixel code.
 *
 * The scanpath (1 -> 2 -> 3) is extracted with Inhibition of Return: take the
 * global maximum, take its local weighted centroid, mask a neighbourhood around
 * it, repeat.
 */

export interface EngineImage {
  width: number
  height: number
  data: Uint8ClampedArray // RGBA, row major
}

/** Rectangle in normalised (0..1) image space. */
export interface NormRect {
  x: number
  y: number
  w: number
  h: number
}

export type PatchKind = 'dim' | 'boost'

export interface Patch {
  id: string
  kind: PatchKind
  rect: NormRect
}

export interface SaliencyParams {
  /** weight of the multi-scale luminance contrast channel */
  contrast: number
  /** weight of the colour opponency channel */
  color: number
  /** weight of the Sobel edge density channel */
  edge: number
  /** weight of the text-block density channel */
  text: number
  /** weight of the centre bias prior */
  center: number
  /** final smoothing radius in map pixels */
  smooth: number
  /** radius (fraction of the diagonal) of the Inhibition-of-Return mask */
  iorRadius: number
}

export const DEFAULT_PARAMS: SaliencyParams = {
  contrast: 1.0,
  color: 0.75,
  edge: 0.8,
  text: 0.7,
  center: 0.32,
  smooth: 2,
  iorRadius: 0.22,
}

export interface Fixation {
  /** normalised position inside the image */
  x: number
  y: number
  /** saliency value at the fixation point (0..1) */
  value: number
}

export interface ThiefInfo {
  /** plain english name of the region, e.g. "decorative banner in the top-right" */
  label: string
  /** share of the total saliency mass captured by that region, in percent */
  share: number
  rect: NormRect
}

/**
 * The five real engine factor contributions of one region.
 *
 * Each entry is the mean over the region of channel x effective weight,
 * computed from the exact channels the engine sums before smoothing. The five
 * values therefore add up to the region mean of the pre-smoothing weighted
 * sum (within Float32 rounding). There is no OCR, clutter penalty, calibrated
 * contrast-ratio score or semantic term involved.
 */
export interface FactorVector {
  contrast: number
  color: number
  edge: number
  text: number
  center: number
}

/** One region with its five factor contributions and the sum-parity check. */
export interface FactorRegion {
  /** normalised region rectangle */
  rect: NormRect
  factors: FactorVector
  /** mean of the pre-smoothing weighted sum over the same pixels */
  rawMean: number
  /** |sum(factors) - rawMean| */
  sumAbsError: number
  /** number of map pixels covered by the region */
  pixelCount: number
}

/**
 * Optional diagnostics for one analysed side.
 *
 * grid holds the sixteen 4x4 thief-grid cells (row-major, index =
 * row * 4 + col) using the same cell bounds as the attention-thief grid, so
 * the fixed Before thief cell can be compared on both sides. cta holds the
 * goal-CTA region when a CTA rectangle was supplied.
 */
export interface SaliencyDiagnostics {
  grid: FactorRegion[]
  gridShares: number[]
  cta: FactorRegion | null
  rois: Record<string, RoiSummary>
}

type MapBounds = [x0: number, y0: number, x1: number, y1: number]

export interface RoiSummary {
  bounds: MapBounds
  pixelMass: number
  pixelShare: number
  peakMass: number
  peakShare: number
  factors: FactorRegion | null
}
export interface SaliencyResult {
  mapWidth: number
  mapHeight: number
  /** saliency per pixel, 0..1, row major */
  heatmap: Float32Array
  fixations: Fixation[]
  /**
   * CTA attention share, in percent: the share of the attention mass (the
   * saliency peaks, i.e. the places the eye lands) that falls inside the goal
   * CTA rectangle.
   */
  ctaShare: number
  /** raw share of per pixel saliency mass inside the CTA rectangle, in percent */
  ctaPixelShare: number
  /** attention mass that falls inside the CTA rectangle, in absolute units */
  ctaMass: number
  thief: ThiefInfo | null
  /** measured wall clock time of this computation, in milliseconds */
  ms: number
  /**
   * Optional five-factor diagnostics. Present only when the analysis was
   * requested with diagnostics enabled; the heatmap and every other metric
   * are identical with diagnostics on or off.
   */
  diagnostics?: SaliencyDiagnostics
}

export interface AnalyzeOptions {
  cta?: NormRect | null
  patches?: Patch[]
  params?: Partial<SaliencyParams>
  /** width in pixels of the saliency map (the height follows the aspect ratio) */
  mapWidth?: number
  /**
   * Request the five-factor diagnostics (16 thief-grid cells plus the goal
   * CTA region). Purely additive: the map, peaks, fixations and shares are
   * bit-identical with diagnostics on or off.
   */
  diagnostics?: boolean
  namedRois?: Readonly<Record<string, NormRect>>
}

const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()

/* ------------------------------------------------------------------ *
 * Image helpers
 * ------------------------------------------------------------------ */

/** Area-average downscale. Used to put every image onto a fixed working width. */
export function downscaleToWidth(img: EngineImage, targetWidth: number): EngineImage {
  if (img.width <= targetWidth) return img
  const tw = Math.max(1, Math.round(targetWidth))
  const th = Math.max(1, Math.round((img.height * tw) / img.width))
  const out = new Uint8ClampedArray(tw * th * 4)
  const xRatio = img.width / tw
  const yRatio = img.height / th
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor(y * yRatio)
    const y1 = Math.min(img.height, Math.max(y0 + 1, Math.floor((y + 1) * yRatio)))
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor(x * xRatio)
      const x1 = Math.min(img.width, Math.max(x0 + 1, Math.floor((x + 1) * xRatio)))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let n = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * img.width + sx) * 4
          r += img.data[i]
          g += img.data[i + 1]
          b += img.data[i + 2]
          a += img.data[i + 3]
          n++
        }
      }
      const o = (y * tw + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = a / n
    }
  }
  return { width: tw, height: th, data: out }
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
const lum = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b

/**
 * Non destructive visual patch, applied on a copy of the pixels.
 *  - dim  : lower the local contrast and the saturation inside the rectangle
 *  - boost: raise the local contrast and paint a high contrast outline around it
 */
export function applyPatches(img: EngineImage, patches: Patch[]): EngineImage {
  if (!patches.length) return img
  const data = new Uint8ClampedArray(img.data)
  const out: EngineImage = { width: img.width, height: img.height, data }
  const W = img.width
  const H = img.height
  for (const p of patches) {
    const x0 = Math.max(0, Math.round(p.rect.x * W))
    const x1 = Math.min(W, Math.round((p.rect.x + p.rect.w) * W))
    const y0 = Math.max(0, Math.round(p.rect.y * H))
    const y1 = Math.min(H, Math.round((p.rect.y + p.rect.h) * H))
    if (x1 <= x0 || y1 <= y0) continue
    if (p.kind === 'dim') dimRegion(out, x0, y0, x1, y1)
    else boostRegion(out, x0, y0, x1, y1, W)
  }
  return out
}

function dimRegion(img: EngineImage, x0: number, y0: number, x1: number, y1: number): void {
  const data = img.data
  let sum = 0
  let n = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4
      sum += lum(data[i], data[i + 1], data[i + 2])
      n++
    }
  }
  if (!n) return
  const mean = sum / n
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const l = lum(r, g, b)
      // desaturate towards luminance (saturation down)
      let nr = r + (l - r) * 0.8
      let ng = g + (l - g) * 0.8
      let nb = b + (l - b) * 0.8
      // pull contrast towards the region mean (contrast down) and dim a little
      nr = mean + (nr - mean) * 0.45
      ng = mean + (ng - mean) * 0.45
      nb = mean + (nb - mean) * 0.45
      data[i] = nr * 0.9
      data[i + 1] = ng * 0.9
      data[i + 2] = nb * 0.9
    }
  }
}

function boostRegion(
  img: EngineImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  _fullWidth: number,
): void {
  const data = img.data
  let sum = 0
  let n = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4
      sum += lum(data[i], data[i + 1], data[i + 2])
      n++
    }
  }
  if (!n) return
  const mean = sum / n
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      let nr = mean + (r - mean) * 1.6
      let ng = mean + (g - mean) * 1.6
      let nb = mean + (b - mean) * 1.6
      // more saturation on top of the contrast lift
      const l = lum(nr, ng, nb)
      nr = l + (nr - l) * 1.35
      ng = l + (ng - l) * 1.35
      nb = l + (nb - l) * 1.35
      data[i] = nr
      data[i + 1] = ng
      data[i + 2] = nb
    }
  }
  // high contrast outline around the rectangle. The thickness is normalised so it
  // survives the downscale to the saliency map.
  const t = Math.max(1, Math.round(Math.min(img.width, img.height) * 0.012))
  const accent = [255, 214, 102]
  const ring = (rx0: number, ry0: number, rx1: number, ry1: number) => {
    for (let y = ry0; y < ry1 && y < img.height; y++) {
      for (let x = rx0; x < rx1 && x < img.width; x++) {
        if (x < 0 || y < 0) continue
        const i = (y * img.width + x) * 4
        data[i] = accent[0]
        data[i + 1] = accent[1]
        data[i + 2] = accent[2]
      }
    }
  }
  // the outline straddles the rectangle border so it reads as an outline
  ring(x0 - t, y0 - t, x1 + t, y0)
  ring(x0 - t, y1, x1 + t, y1 + t)
  ring(x0 - t, y0, x0, y1)
  ring(x1, y0, x1 + t, y1)
}

/**
 * Stress simulation. v1 ships exactly one: outdoor glare (bright veil plus lost
 * contrast), the classic real world failure mode for screens used outside.
 */
export function applyStress(img: EngineImage, mode: 'glare' | null): EngineImage {
  if (!mode) return img
  const data = new Uint8ClampedArray(img.data)
  let sum = 0
  const n = data.length / 4
  for (let i = 0; i < data.length; i += 4) sum += lum(data[i], data[i + 1], data[i + 2])
  const mean = sum / Math.max(1, n)
  for (let i = 0; i < data.length; i += 4) {
    const veil = 0.42
    const r = data[i] + (255 - data[i]) * veil
    const g = data[i + 1] + (255 - data[i + 1]) * veil
    const b = data[i + 2] + (255 - data[i + 2]) * veil
    data[i] = mean + (r - mean) * 0.72
    data[i + 1] = mean + (g - mean) * 0.72
    data[i + 2] = mean + (b - mean) * 0.72
  }
  return { width: img.width, height: img.height, data }
}

/* ------------------------------------------------------------------ *
 * Signal processing helpers
 * ------------------------------------------------------------------ */

/** Separable box blur with a running sum, radius r (in pixels). */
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

/**
 * Normalise a channel so that the given percentile maps to 1.
 * Uses a 1024 bin histogram instead of a sort: O(n) instead of O(n log n), which
 * matters because this runs on every keystroke-sized interaction.
 */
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

/**
 * Normalise the final saliency map against its maximum and sharpen it with a
 * gamma curve, so that attention mass concentrates around the real peaks. The
 * mass share metrics (CTA share, attention thief) are only meaningful on a
 * peaky map: a flat map would spread the mass evenly over every text pixel.
 */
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

/* ------------------------------------------------------------------ *
 * Feature channels
 * ------------------------------------------------------------------ */

interface Channels {
  contrast: Float32Array
  color: Float32Array
  edge: Float32Array
  text: Float32Array
  center: Float32Array
  sat: Float32Array
  lumStd: Float32Array
}

function computeChannels(img: EngineImage): Channels {
  const w = img.width
  const h = img.height
  const n = w * h
  const L = new Float32Array(n)
  const L2 = new Float32Array(n)
  const rg = new Float32Array(n)
  const by = new Float32Array(n)
  const sat = new Float32Array(n)
  const data = img.data
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const l = lum(r, g, b)
    L[p] = l
    L2[p] = l * l
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    sat[p] = mx === 0 ? 0 : (mx - mn) / mx
    const o = (r + g) / 2
    rg[p] = (r - g) / 255
    by[p] = (b - o) / 255
  }

  // --- multi-scale luminance contrast -------------------------------
  const radii = [2, 5, 10]
  const weights = [0.45, 0.33, 0.22]
  const contrast = new Float32Array(n)
  let meanSmall = boxBlur(L, w, h, radii[0])
  let meanLarge = boxBlur(L, w, h, radii[2])
  let meanMid = meanSmall
  let meanMid2 = meanSmall
  for (let s = 0; s < radii.length; s++) {
    const r = radii[s]
    const mean = s === 0 ? meanSmall : s === 2 ? meanLarge : boxBlur(L, w, h, r)
    const mean2 = boxBlur(L2, w, h, r)
    if (s === 1) {
      meanMid = mean
      meanMid2 = mean2
    }
    const std = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const v = mean2[i] - mean[i] * mean[i]
      std[i] = v > 0 ? Math.sqrt(v) : 0
    }
    const norm = normalizePercentile(std)
    for (let i = 0; i < n; i++) contrast[i] += weights[s] * norm[i]
  }
  // centre-surround across scales (Itti-Koch style), reusing the blurred means
  const cs = new Float32Array(n)
  for (let i = 0; i < n; i++) cs[i] = Math.abs(meanSmall[i] - meanLarge[i])
  const csNorm = normalizePercentile(cs)
  for (let i = 0; i < n; i++) contrast[i] += 0.35 * csNorm[i]

  // --- colour opponency ---------------------------------------------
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

  // --- Sobel edge density -------------------------------------------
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
  // text blocks: broad, block level density of fine edges
  const textRaw = blurTwice(sobel, w, h, 7)
  const textNorm = normalizePercentile(textRaw)

  // --- centre bias ---------------------------------------------------
  const center = new Float32Array(n)
  const aspect = w / Math.max(1, h)
  for (let y = 0; y < h; y++) {
    const ny = y / Math.max(1, h - 1) - 0.5
    for (let x = 0; x < w; x++) {
      const nx = (x / Math.max(1, w - 1) - 0.5) * aspect
      center[y * w + x] = Math.exp(-(nx * nx + ny * ny) / (2 * 0.22 * 0.22))
    }
  }

  // --- region statistics used for the plain english diagnosis -------
  // (the blurred means at radius 5 are reused here)
  const lumStd = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const v = meanMid2[i] - meanMid[i] * meanMid[i]
    lumStd[i] = v > 0 ? Math.sqrt(v) : 0
  }

  return { contrast, color: colorNorm, edge: edgeNorm, text: textNorm, center, sat, lumStd }
}

/* ------------------------------------------------------------------ *
 * Factor diagnostics
 * ------------------------------------------------------------------ */

/**
 * Mean weighted contribution of each of the five real engine channels over a
 * map region, plus the sum-parity check against the pre-smoothing weighted
 * sum of the very same pixels.
 */
function regionFactorVector(
  ch: Channels,
  raw: Float32Array,
  params: SaliencyParams,
  w: number,
  [x0, y0, x1, y1]: MapBounds,
): Omit<FactorRegion, 'rect'> | null {
  const pixelCount = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
  if (pixelCount <= 0) return null
  let sContrast = 0
  let sColor = 0
  let sEdge = 0
  let sText = 0
  let sCenter = 0
  let sRaw = 0
  for (let y = y0; y < y1; y++) {
    const row = y * w
    for (let x = x0; x < x1; x++) {
      const i = row + x
      sContrast += params.contrast * ch.contrast[i]
      sColor += params.color * ch.color[i]
      sEdge += params.edge * ch.edge[i]
      sText += params.text * ch.text[i]
      sCenter += params.center * ch.center[i]
      sRaw += raw[i]
    }
  }
  const factors: FactorVector = {
    contrast: sContrast / pixelCount,
    color: sColor / pixelCount,
    edge: sEdge / pixelCount,
    text: sText / pixelCount,
    center: sCenter / pixelCount,
  }
  const rawMean = sRaw / pixelCount
  const factorSum =
    factors.contrast + factors.color + factors.edge + factors.text + factors.center
  return { factors, rawMean, sumAbsError: Math.abs(factorSum - rawMean), pixelCount }
}

const GRID_SIZE = 4

function gridCellRect(col: number, row: number): NormRect {
  return { x: col / GRID_SIZE, y: row / GRID_SIZE, w: 1 / GRID_SIZE, h: 1 / GRID_SIZE }
}

function gridCellBounds(col: number, row: number, w: number, h: number): MapBounds {
  return [
    Math.floor((col * w) / GRID_SIZE),
    Math.floor((row * h) / GRID_SIZE),
    Math.floor(((col + 1) * w) / GRID_SIZE),
    Math.floor(((row + 1) * h) / GRID_SIZE),
  ]
}

function roiBounds(rect: NormRect, w: number, h: number): MapBounds {
  return [
    Math.max(0, Math.floor(rect.x * w)),
    Math.max(0, Math.floor(rect.y * h)),
    Math.min(w, Math.ceil((rect.x + rect.w) * w)),
    Math.min(h, Math.ceil((rect.y + rect.h) * h)),
  ]
}

function scoreRoi(
  heatmap: Float32Array,
  peaks: readonly Peak[],
  total: number,
  totalPeakMass: number,
  w: number,
  h: number,
  [x0, y0, x1, y1]: MapBounds,
): Omit<RoiSummary, 'bounds' | 'factors'> {
  let pixelMass = 0
  let peakMass = 0
  if (total > 0) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) pixelMass += heatmap[y * w + x]
    }
    for (const peak of peaks) {
      const x = peak.x * (w - 1)
      const y = peak.y * (h - 1)
      if (x >= x0 && x < x1 && y >= y0 && y < y1) peakMass += peak.value
    }
  }
  return {
    pixelMass,
    pixelShare: total > 0 ? (pixelMass / total) * 100 : 0,
    peakMass,
    peakShare: totalPeakMass > 0 ? (peakMass / totalPeakMass) * 100 : 0,
  }
}

function buildFactorGrid(
  ch: Channels, raw: Float32Array, params: SaliencyParams, w: number, h: number,
): FactorRegion[] {
  return Array.from({ length: GRID_SIZE ** 2 }, (_, index) => {
    const col = index % GRID_SIZE
    const row = Math.floor(index / GRID_SIZE)
    const region = regionFactorVector(ch, raw, params, w, gridCellBounds(col, row, w, h))
    return {
      rect: gridCellRect(col, row),
      ...(region ?? {
        factors: { contrast: 0, color: 0, edge: 0, text: 0, center: 0 },
        rawMean: 0,
        sumAbsError: 0,
        pixelCount: 0,
      }),
    }
  })
}

/* ------------------------------------------------------------------ *
 * Main entry point
 * ------------------------------------------------------------------ */

export function computeSaliency(img: EngineImage, options: AnalyzeOptions = {}): SaliencyResult {
  const t0 = now()
  const params: SaliencyParams = { ...DEFAULT_PARAMS, ...(options.params ?? {}) }
  const mapWidth = options.mapWidth ?? 256
  const base = downscaleToWidth(img, mapWidth)
  const patches = options.patches ?? []
  const patched = applyPatches(base, patches)
  const w = patched.width
  const h = patched.height
  const n = w * h
  const ch = computeChannels(patched)

  const raw = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    raw[i] =
      params.contrast * ch.contrast[i] +
      params.color * ch.color[i] +
      params.edge * ch.edge[i] +
      params.text * ch.text[i] +
      params.center * ch.center[i]
  }
  const smoothed = blurTwice(raw, w, h, Math.max(1, Math.round(params.smooth)))
  const heatmap = normalizeSharp(smoothed, 1.7)

  // --- total mass ----------------------------------------------------
  let total = 0
  for (let i = 0; i < n; i++) total += heatmap[i]

  // --- attention events (saliency peaks) ----------------------------
  // The eye does not spread over every edge pixel, it lands on a small number
  // of peaks. The attention mass is therefore the sum of the peak strengths,
  // which is the standard proxy for where attention goes. Raw pixel mass is
  // kept as a secondary number because it is dominated by the area of large
  // text blocks.
  const peaks = extractSaliencyPeaks(heatmap, w, h)
  let peakMass = 0
  for (const p of peaks) peakMass += p.value

  const cta = options.cta ?? null
  const ctaBounds = cta && roiBounds(cta, w, h)
  const ctaScore = ctaBounds && scoreRoi(heatmap, peaks, total, peakMass, w, h, ctaBounds)

  const cellMass = peakGridMass(peaks)
  const thief = findThief(cellMass, w, h, ch, peakMass, cta)

  let diagnostics: SaliencyDiagnostics | undefined
  if (options.diagnostics) {
    const measureFactors = (rect: NormRect, bounds: MapBounds): FactorRegion | null => {
      const region = regionFactorVector(ch, raw, params, w, bounds)
      return region && { rect, ...region }
    }
    const rois = Object.fromEntries(
      Object.entries(options.namedRois ?? {}).map(([id, rect]) => {
        const bounds = roiBounds(rect, w, h)
        const score = scoreRoi(heatmap, peaks, total, peakMass, w, h, bounds)
        return [id, { bounds, ...score, factors: measureFactors(rect, bounds) }]
      }),
    )
    diagnostics = {
      grid: buildFactorGrid(ch, raw, params, w, h),
      gridShares: gridShares(cellMass, peakMass),
      cta: cta && ctaBounds && measureFactors(cta, ctaBounds),
      rois,
    }
  }

  // --- scanpath via Inhibition of Return ------------------------------
  const fixations = findFixations(heatmap, w, h, params.iorRadius)

  return {
    mapWidth: w,
    mapHeight: h,
    heatmap,
    fixations,
    ctaShare: ctaScore?.peakShare ?? 0,
    ctaPixelShare: ctaScore?.pixelShare ?? 0,
    ctaMass: ctaScore?.peakMass ?? 0,
    thief,
    ms: now() - t0,
    ...(diagnostics && { diagnostics }),
  }
}

export interface Peak {
  /** normalised position */
  x: number
  y: number
  /** saliency strength of the peak (0..1) */
  value: number
}

/**
 * Extract the attention events: the local maxima of the saliency map, found with
 * non maximum suppression so that one blob counts once.
 */
export function extractSaliencyPeaks(sharp: Float32Array, w: number, h: number): Peak[] {
  if (w <= 0 || h <= 0 || sharp.length !== w * h) return []
  const sep = Math.max(3, Math.round(w * 0.035))
  const n = w * h
  const masked = new Float32Array(n)
  masked.set(sharp)
  const out: Peak[] = []
  const maxPeaks = 24
  // Candidate list: only pixels that are strong enough to be an attention
  // event. Sorting them once keeps the peak search linear instead of scanning
  // the whole map for every peak.
  const cand: number[] = []
  for (let i = 0; i < n; i++) if (sharp[i] > 0.12) cand.push(i)
  cand.sort((a, b) => sharp[b] - sharp[a])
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
    // local centroid, so the peak sits on the object rather than on one pixel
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
        const v = sharp[y * w + x]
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

function findFixations(
  heatmap: Float32Array,
  w: number,
  h: number,
  iorRadius: number,
): Fixation[] {
  const n = w * h
  const mask = new Float32Array(n).fill(1)
  const diag = Math.hypot(w, h)
  const r = Math.max(4, iorRadius * diag)
  const out: Fixation[] = []
  for (let k = 0; k < 3; k++) {
    let best = -1
    let bestVal = 0
    for (let i = 0; i < n; i++) {
      const v = heatmap[i] * mask[i]
      if (v > bestVal) {
        bestVal = v
        best = i
      }
    }
    if (best < 0 || bestVal <= 0) break
    const bx = best % w
    const by = Math.floor(best / w)
    // weighted centroid of the local neighbourhood -> a stable fixation point
    let sw = 0
    let sx = 0
    let sy = 0
    const r2 = r * r
    const x0 = Math.max(0, Math.floor(bx - r))
    const x1 = Math.min(w - 1, Math.ceil(bx + r))
    const y0 = Math.max(0, Math.floor(by - r))
    const y1 = Math.min(h - 1, Math.ceil(by + r))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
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
    // inhibition of return: mask the neighbourhood so the next peak is elsewhere
    const mx = Math.round(fx)
    const my = Math.round(fy)
    const mr = Math.ceil(r * 1.15)
    const mr2 = mr * mr
    for (let y = Math.max(0, my - mr); y <= Math.min(h - 1, my + mr); y++) {
      for (let x = Math.max(0, mx - mr); x <= Math.min(w - 1, mx + mr); x++) {
        const dx = x - fx
        const dy = y - fy
        if (dx * dx + dy * dy <= mr2) mask[y * w + x] = 0
      }
    }
  }
  return out
}

function peakGridMass(peaks: readonly Peak[]): Float64Array {
  const cellMass = new Float64Array(GRID_SIZE ** 2)
  for (const peak of peaks) {
    const col = Math.min(GRID_SIZE - 1, Math.floor(peak.x * GRID_SIZE))
    const row = Math.min(GRID_SIZE - 1, Math.floor(peak.y * GRID_SIZE))
    cellMass[row * GRID_SIZE + col] += peak.value
  }
  return cellMass
}

function gridShares(cellMass: Float64Array, total: number): number[] {
  return Array.from(cellMass, (mass) => total > 0 ? (mass / total) * 100 : 0)
}

/** Peak share in all 16 cells, before CTA eligibility and the winner cutoff. */
export function computeThiefGridShares(heatmap: Float32Array, w: number, h: number): number[] {
  const peaks = extractSaliencyPeaks(heatmap, w, h)
  return gridShares(peakGridMass(peaks), peaks.reduce((sum, peak) => sum + peak.value, 0))
}

function findThief(
  cellMass: Float64Array,
  w: number,
  h: number,
  ch: Channels,
  total: number,
  cta: NormRect | null,
): ThiefInfo | null {
  if (total <= 0) return null
  const cols = GRID_SIZE
  const rows = GRID_SIZE
  const ctaOverlap = (cx: number, cy: number): boolean => {
    if (!cta) return false
    const r = gridCellRect(cx, cy)
    const ox = Math.max(0, Math.min(r.x + r.w, cta.x + cta.w) - Math.max(r.x, cta.x))
    const oy = Math.max(0, Math.min(r.y + r.h, cta.y + cta.h) - Math.max(r.y, cta.y))
    const overlap = ox * oy
    return overlap > 0.5 * r.w * r.h
  }

  let bestCell = -1
  let bestMass = 0
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const mass = cellMass[cy * cols + cx]
      if (ctaOverlap(cx, cy)) continue
      if (mass > bestMass) {
        bestMass = mass
        bestCell = cy * cols + cx
      }
    }
  }
  if (bestCell < 0) return null
  const share = (bestMass / total) * 100
  if (share < 2) return null

  const cx = bestCell % cols
  const cy = Math.floor(bestCell / cols)
  const [x0, y0, x1, y1] = gridCellBounds(cx, cy, w, h)

  // Characterise the region so the diagnosis can name it in plain english.
  // The statistics are taken over the whole cell of the grid.
  let satSum = 0
  let edgeSum = 0
  let lumStdSum = 0
  let count = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * w + x
      satSum += ch.sat[i]
      edgeSum += ch.edge[i]
      lumStdSum += ch.lumStd[i]
      count++
    }
  }
  const meanSat = count ? satSum / count : 0
  const meanEdge = count ? edgeSum / count : 0
  const meanLumStd = count ? lumStdSum / count : 0
  const dbg = (globalThis as { __BLINKLAB_DEBUG__?: boolean }).__BLINKLAB_DEBUG__
  if (dbg) {
    console.log('    [diagnosis stats]', JSON.stringify({
      meanSat: Number(meanSat.toFixed(3)),
      meanEdge: Number(meanEdge.toFixed(3)),
      meanLumStd: Number(meanLumStd.toFixed(2)),
      window: count,
    }))
  }

  let kind: string
  if (meanSat > 0.28 && meanEdge < 0.4) kind = 'decorative banner'
  else if (meanEdge > 0.55 && meanLumStd > 22) kind = 'image or illustration'
  else if (meanEdge > 0.55) kind = 'busy graphic panel'
  else if (meanLumStd > 18 && meanEdge > 0.25) kind = 'large headline'
  else if (meanEdge > 0.35) kind = 'text block'
  else if (meanLumStd > 18) kind = 'headline text'
  else kind = 'content block'

  const vPos = cy < rows / 3 ? 'top' : cy < (2 * rows) / 3 ? 'middle' : 'bottom'
  const hPos = cx < cols / 3 ? 'left' : cx < (2 * cols) / 3 ? 'centre' : 'right'
  const position = vPos === 'middle' ? hPos : vPos + '-' + hPos

  return {
    label: kind + ' in the ' + position,
    share,
    rect: gridCellRect(cx, cy),
  }
}
