/**
 * Deterministic procedural generator and pixel-isolation verifier for Track B
 * (14 paired synthetic UI fixtures: 11 directional single-variable edits,
 * 3 benign transform stability controls).
 *
 * Usage (from blinklab/source):
 *   node scripts/generate-track-b.ts
 *   node scripts/generate-track-b.ts --verify-only
 *   node scripts/generate-track-b.ts --out-dir <dir> [--verify-only]
 */
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ANALYSIS_BOX, analysisSize } from '../src/engine/analysis.ts'
import type { NormRect } from '../src/engine/saliency.ts'
import type { Ctx2D } from '../src/presets/presets.ts'

export const TRACK_B_SCHEMA_VERSION = 1
export const ASSERTION_FLOAT_EPSILON = 1e-6

const DEFAULT_OUT_DIR_URL = new URL('../../test-data/track-b/', import.meta.url)

const FONT =
  "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"

export type PixelRect = [number, number, number, number]

export type PairCategory = 'directional' | 'stability'
export type PairTheme = 'light' | 'dark' | 'image-heavy' | 'mixed'

export interface ManifestRoi {
  id: string
  label: string
  role: 'primary-cta' | 'secondary-cta' | 'distractor' | 'anchor' | 'container' | 'pill'
  rectA: PixelRect
  rectB: PixelRect
  normA: NormRect
  normB: NormRect
}

export interface ManifestSupportMask {
  kind:
    | 'rect-fill'
    | 'inset-stroke-ring'
    | 'translated-strip-union'
    | 'multi-rect-union'
    | 'exterior-complement'
    | 'transform-scale-2x'
    | 'transform-jpeg-80'
    | 'transform-crop-12px'
  rects: PixelRect[]
  excludedInnerRects: PixelRect[]
  frozenRoiIds: string[]
  description: string
}

export type TransformSpec =
  | {
      kind: 'scale-2x'
      scaleFactor: 2
      drawStreamSha256: string
    }
  | {
      kind: 'jpeg-reencode'
      quality: 80
      diagnosticPsnrDb: number
      decodedDiffPixels: number
    }
  | {
      kind: 'vertical-crop'
      masterSize: [number, number]
      cropOriginA: [number, number]
      cropOriginB: [number, number]
      shiftOriginalPx: [number, number]
      overlapSize: [number, number]
    }

export type AssertionMetricKind =
  | 'delta_P'
  | 'abs_delta_P'
  | 'delta_S'
  | 'abs_delta_S'
  | 'delta_F_L'
  | 'rank_no_worsen'
  | 'rank_B_max'
  | 'abs_delta_rank'
  | 'pro_margin_over_outer_B'
  | 'outer_pair_abs_diff_P_B'
  | 'delta_disjoint_pill_sum_P'
  | 'equal_fixation_count'
  | 'max_fixation_drift_diag'
  | 'heatmap_cosine'
  | 'aligned_overlap_cosine'

export interface ManifestAssertion {
  id: string
  clause: string
  metric: AssertionMetricKind
  roiId: string | null
  roiIds?: string[]
  op: '<=' | '>=' | '==='
  threshold: number
  unit: 'pp' | 'rank' | 'weighted_score' | 'count' | 'diag_fraction' | 'cosine'
  integerExact: boolean
}

export interface ManifestSideAsset {
  assetId: string
  screenPath: string
  screenFormat: 'png' | 'jpeg'
  jpegQuality?: number
  screenSha256: string
  analysisPath: string
  analysisSha256: string
  originalSize: [number, number]
  analysisSize: [number, number]
  primaryCtaRoiId: string
}

export interface IsolationCheckSummary {
  verified: boolean
  inMaskDiffPixels: number
  outOfMaskDiffPixels: number
  chromaOnly: boolean
  neutralGrayChangedPixels: boolean
  maxLuminanceDrift: number
  invariantChecks: string[]
}

export interface ManifestPair {
  id: string
  slug: string
  category: PairCategory
  isVerificationPreset: boolean
  presetName: string | null
  theme: PairTheme
  archetype: string
  edit: {
    kind:
      | 'chroma'
      | 'neutral-luminance'
      | 'vertical-spacing'
      | 'scrim-opacity'
      | 'hatch-opacity'
      | 'scale'
      | 'compression'
      | 'crop'
    variable: string
    beforeValue: string
    afterValue: string
    description: string
  }
  sideA: ManifestSideAsset
  sideB: ManifestSideAsset
  rois: ManifestRoi[]
  supportMask: ManifestSupportMask
  transformSpec: TransformSpec | null
  isolationCheck: IsolationCheckSummary
  assertions: ManifestAssertion[]
  thresholdNote?: string
}

export interface TrackBManifest {
  schemaVersion: number
  track: 'B'
  decisionPacketId: 'NEON-20261222-CHECKPOINT-04'
  decisionRuleOption: 'A'
  analysisBoxPx: number
  floatTolerance: number
  pairCount: number
  directionalCount: number
  stabilityCount: number
  verificationPresetCount: number
  notes: string[]
  pairs: ManifestPair[]
}

/* ------------------------------------------------------------------ *
 * Color & geometry utilities
 * ------------------------------------------------------------------ */

export function engineLum(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

function parseHexRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!m) throw new Error(`Invalid 6-digit hex color: ${hex}`)
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function toHexRgb(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  const hex2 = (v: number) => clampByte(v).toString(16).padStart(2, '0')
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`
}

/**
 * Scale RGB chroma toward its exact engine-luminance neutral gray (`scale` in 0..1),
 * searching a +-1 byte neighborhood on G/R/B if needed to minimize |Delta L| <= 0.15.
 */
function scaleHexChroma(hex: string, scale: number): string {
  const [r, g, b] = parseHexRgb(hex)
  const l = engineLum(r, g, b)
  const tr = l + (r - l) * scale
  const tg = l + (g - l) * scale
  const tb = l + (b - l) * scale
  const br0 = Math.max(0, Math.min(255, Math.round(tr)))
  const bg0 = Math.max(0, Math.min(255, Math.round(tg)))
  const bb0 = Math.max(0, Math.min(255, Math.round(tb)))

  if (scale === 0) {
    const gray = Math.max(0, Math.min(255, Math.round(l)))
    return toHexRgb(gray, gray, gray)
  }

  let best: [number, number, number] = [br0, bg0, bb0]
  let bestScore = Infinity
  for (let dr = -1; dr <= 1; dr++) {
    for (let dg = -1; dg <= 1; dg++) {
      for (let db = -1; db <= 1; db++) {
        const cr = Math.max(0, Math.min(255, br0 + dr))
        const cg = Math.max(0, Math.min(255, bg0 + dg))
        const cb = Math.max(0, Math.min(255, bb0 + db))
        const lumErr = Math.abs(engineLum(cr, cg, cb) - l)
        const dist = Math.hypot(cr - tr, cg - tg, cb - tb)
        const score = lumErr * 10 + dist * 0.2
        if (score < bestScore) {
          bestScore = score
          best = [cr, cg, cb]
        }
      }
    }
  }
  return toHexRgb(best[0], best[1], best[2])
}

function toNormRect(rect: PixelRect, width: number, height: number): NormRect {
  const [x, y, w, h] = rect
  if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) {
    throw new Error(`Out-of-bounds ROI [${rect.join(', ')}] on ${width}x${height}`)
  }
  return {
    x: x / width,
    y: y / height,
    w: w / width,
    h: h / height,
  }
}

function buildRoi(
  id: string,
  label: string,
  role: ManifestRoi['role'],
  rectA: PixelRect,
  sizeA: [number, number],
  rectB: PixelRect = rectA,
  sizeB: [number, number] = sizeA,
): ManifestRoi {
  return {
    id,
    label,
    role,
    rectA,
    rectB,
    normA: toNormRect(rectA, sizeA[0], sizeA[1]),
    normB: toNormRect(rectB, sizeB[0], sizeB[1]),
  }
}

function pointInRect(px: number, py: number, r: PixelRect): boolean {
  return px >= r[0] && px < r[0] + r[2] && py >= r[1] && py < r[1] + r[3]
}

function pointInSupportMask(px: number, py: number, mask: ManifestSupportMask): boolean {
  if (mask.kind === 'exterior-complement') {
    for (const ex of mask.excludedInnerRects) {
      if (pointInRect(px, py, ex)) return false
    }
    return true
  }
  let inOuter = false
  for (const r of mask.rects) {
    if (pointInRect(px, py, r)) {
      inOuter = true
      break
    }
  }
  if (!inOuter) return false
  for (const ex of mask.excludedInnerRects) {
    if (pointInRect(px, py, ex)) return false
  }
  return true
}

function sha256Hex(buf: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

/* ------------------------------------------------------------------ *
 * Canvas 2D drawing primitives (reusing presets.ts / draw-test-screens style)
 * ------------------------------------------------------------------ */

function font(size: number, weight = 400): string {
  return `${weight} ${size}px ${FONT}`
}

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

function fillRound(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string,
): void {
  roundRect(ctx, x, y, w, h, r)
  ctx.fillStyle = color
  ctx.fill()
}

function strokeRound(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string,
  lineWidth = 1,
): void {
  roundRect(ctx, x, y, w, h, r)
  ctx.strokeStyle = color
  ctx.lineWidth = lineWidth
  ctx.stroke()
}

function pillButton(
  ctx: Ctx2D,
  rect: PixelRect,
  label: string,
  bg: string,
  fg: string,
  fontSize = 18,
  radius?: number,
): void {
  const [x, y, w, h] = rect
  fillRound(ctx, x, y, w, h, radius ?? Math.min(16, h / 2), bg)
  ctx.fillStyle = fg
  ctx.font = font(fontSize, 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + w / 2, y + h / 2 + 1)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

function insetRectRing(
  ctx: Ctx2D,
  rect: PixelRect,
  insetPx: number,
  ringColor: string,
  innerFill: string,
): PixelRect {
  const [x, y, w, h] = rect
  ctx.fillStyle = ringColor
  ctx.fillRect(x, y, w, h)
  const inner: PixelRect = [x + insetPx, y + insetPx, w - 2 * insetPx, h - 2 * insetPx]
  ctx.fillStyle = innerFill
  ctx.fillRect(inner[0], inner[1], inner[2], inner[3])
  return inner
}

function textLines(
  ctx: Ctx2D,
  x: number,
  y: number,
  widths: readonly number[],
  color: string,
  barH = 10,
  gap = 20,
): void {
  for (let i = 0; i < widths.length; i++) {
    fillRound(ctx, x, y + i * gap, widths[i], barH, barH / 2, color)
  }
}

/* ------------------------------------------------------------------ *
 * Scene renderers (TB-01 .. TB-14)
 * ------------------------------------------------------------------ */

/** TB-01: 1440x900 Light SaaS marketing hero. Single variable: promo fill #a853a4 -> #767676. */
function drawTb01(promoFillHex: string): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(0, 0, W, H)

  // Top navigation
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, 72)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 71, W, 1)

  fillRound(ctx, 104, 21, 30, 30, 8, '#2563eb')
  ctx.fillStyle = '#ffffff'
  ctx.font = font(16, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('N', 119, 37)
  ctx.textAlign = 'left'
  ctx.fillStyle = '#0f172a'
  ctx.font = font(20, 700)
  ctx.fillText('NimbusCloud', 146, 37)

  ctx.fillStyle = '#475569'
  ctx.font = font(15, 500)
  const navItems = ['Product', 'Solutions', 'Customers', 'Pricing', 'Docs']
  for (let i = 0; i < navItems.length; i++) {
    ctx.fillText(navItems[i], 320 + i * 112, 37)
  }
  ctx.fillStyle = '#334155'
  ctx.fillText('Sign in', 1190, 37)
  pillButton(ctx, [1262, 19, 114, 34], 'Contact', '#e2e8f0', '#0f172a', 14, 17)

  // Left hero copy & primary CTA [104, 470, 264, 84]
  fillRound(ctx, 104, 142, 196, 30, 15, '#e2e8f0')
  ctx.fillStyle = '#334155'
  ctx.font = font(13, 600)
  ctx.textBaseline = 'middle'
  ctx.fillText('WAREHOUSE-NATIVE BI', 122, 157)

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#0f172a'
  ctx.font = font(54, 800)
  ctx.fillText('Ship dashboards in', 104, 240)
  ctx.fillText('minutes, not sprints.', 104, 306)

  ctx.fillStyle = '#475569'
  ctx.font = font(20, 400)
  ctx.fillText('Connect product tables, model retention cohorts, and', 104, 366)
  ctx.fillText('publish live operational views for every team.', 104, 398)

  pillButton(ctx, [104, 470, 264, 84], 'Start Free Trial', '#2563eb', '#ffffff', 20, 16)
  pillButton(ctx, [388, 470, 196, 84], 'Book a Demo', '#e2e8f0', '#0f172a', 18, 16)

  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 500)
  ctx.fillText('No credit card required  ·  SOC2 Type II  ·  14-day trial', 104, 594)

  // Lower feature cards
  const cards = [
    ['Live Sync', 'Direct query execution with zero batch lag.'],
    ['Cohort Models', 'Prebuilt retention and funnel templates.'],
    ['Team Alerts', 'Instant alerts when key metrics shift.'],
  ]
  for (let i = 0; i < 3; i++) {
    const cx = 104 + i * 416
    const cy = 690
    fillRound(ctx, cx, cy, 380, 148, 14, '#ffffff')
    strokeRound(ctx, cx, cy, 380, 148, 14, '#e2e8f0', 1)
    ctx.fillStyle = '#0f172a'
    ctx.font = font(18, 700)
    ctx.fillText(cards[i][0], cx + 24, cy + 44)
    ctx.fillStyle = '#64748b'
    ctx.font = font(14, 400)
    ctx.fillText(cards[i][1], cx + 24, cy + 78)
    textLines(ctx, cx + 24, cy + 102, [240, 170], '#e2e8f0', 8, 16)
  }

  // Right preview panel below promo
  fillRound(ctx, 880, 302, 456, 336, 16, '#ffffff')
  strokeRound(ctx, 880, 302, 456, 336, 16, '#cbd5e1', 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(16, 700)
  ctx.fillText('Weekly Retention Cohort', 908, 340)
  const barHeights = [96, 134, 118, 164, 152, 198, 214]
  for (let i = 0; i < barHeights.length; i++) {
    fillRound(ctx, 912 + i * 58, 598 - barHeights[i], 36, barHeights[i], 6, '#cbd5e1')
  }

  // Single-variable Promo tile [955, 126, 360, 145], strictly clipped + fixed 2px border
  const [px, py, pw, ph] = [955, 126, 360, 145]
  ctx.save()
  ctx.beginPath()
  ctx.rect(px, py, pw, ph)
  ctx.clip()
  insetRectRing(ctx, [px, py, pw, ph], 2, '#cbd5e1', promoFillHex)
  // Fixed opaque text plaques inside the promo tile so white glyphs have 0 pixel diff
  ctx.fillStyle = '#1e293b'
  ctx.fillRect(px + 20, py + 22, 184, 24)
  ctx.fillRect(px + 20, py + 54, 296, 36)
  ctx.fillRect(px + 20, py + 98, 246, 24)
  ctx.fillStyle = '#ffffff'
  ctx.font = font(12, 700)
  ctx.fillText('ANNUAL LAUNCH OFFER', px + 28, py + 39)
  ctx.font = font(23, 800)
  ctx.fillText('Save 40% for 12 Months', px + 28, py + 80)
  ctx.font = font(13, 600)
  ctx.fillText('Use code LAUNCH40 at checkout', px + 28, py + 115)
  ctx.restore()

  return canvas
}

/** TB-02: 1440x900 Dark DevTool hero. Single variable: CTA 14px inset stroke #404040 -> #f1f1f1. */
function drawTb02(ctaOutlineGrayHex: string): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#121212'
  ctx.fillRect(0, 0, W, H)

  // Header
  ctx.fillStyle = '#181818'
  ctx.fillRect(0, 0, W, 68)
  ctx.fillStyle = '#262626'
  ctx.fillRect(0, 67, W, 1)

  fillRound(ctx, 112, 19, 30, 30, 6, '#e5e5e5')
  ctx.fillStyle = '#121212'
  ctx.font = font(16, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('F', 127, 35)
  ctx.textAlign = 'left'
  ctx.fillStyle = '#f5f5f5'
  ctx.font = font(19, 700)
  ctx.fillText('ForgeTrace', 154, 35)

  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(15, 500)
  ;['Docs', 'CLI', 'SDKs', 'Changelog', 'Status'].forEach((item, i) => {
    ctx.fillText(item, 320 + i * 104, 35)
  })

  // Left hero
  fillRound(ctx, 112, 148, 168, 28, 14, '#1f1f1f')
  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(12, 700)
  ctx.textBaseline = 'middle'
  ctx.fillText('LOCAL TRACE ENGINE', 128, 162)

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#f5f5f5'
  ctx.font = font(52, 800)
  ctx.fillText('Deterministic API', 112, 240)
  ctx.fillText('replay in one CLI.', 112, 304)

  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(19, 400)
  ctx.fillText('Capture edge requests, diff payload schemas locally,', 112, 362)
  ctx.fillText('and gate deployments with zero external agents.', 112, 394)

  // Single-variable CTA [112, 470, 260, 88] with exact 14 px inset neutral stroke
  const inner = insetRectRing(ctx, [112, 470, 260, 88], 14, ctaOutlineGrayHex, '#171717')
  ctx.save()
  ctx.beginPath()
  ctx.rect(inner[0], inner[1], inner[2], inner[3])
  ctx.clip()
  ctx.fillStyle = '#f5f5f5'
  ctx.font = font(19, 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('Get API Key', 112 + 130, 470 + 44)
  ctx.restore()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'

  // Terminal snippet below CTA
  fillRound(ctx, 112, 604, 460, 56, 10, '#1a1a1a')
  strokeRound(ctx, 112, 604, 460, 56, 10, '#2a2a2a', 1)
  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(15, 600)
  ctx.fillText('$ npx forgetrace replay --suite smoke', 136, 638)

  // Right code window [790, 180, 510, 500]
  const [cx, cy, cw, ch] = [790, 180, 510, 500]
  fillRound(ctx, cx, cy, cw, ch, 14, '#181818')
  strokeRound(ctx, cx, cy, cw, ch, 14, '#2e2e2e', 2)
  ctx.fillStyle = '#202020'
  ctx.fillRect(cx + 2, cy + 2, cw - 4, 44)
  const dots = ['#ef4444', '#f59e0b', '#10b981']
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = dots[i]
    ctx.beginPath()
    ctx.arc(cx + 24 + i * 20, cy + 24, 5, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(13, 600)
  ctx.fillText('replay.config.ts', cx + 96, cy + 29)

  const syntaxRows: [number, string, number, string][] = [
    [130, '#38bdf8', 180, '#e2e8f0'],
    [90, '#a78bfa', 220, '#94a3b8'],
    [160, '#34d399', 140, '#cbd5e1'],
    [110, '#fbbf24', 210, '#94a3b8'],
    [190, '#38bdf8', 120, '#e2e8f0'],
    [80, '#f472b6', 200, '#cbd5e1'],
    [150, '#34d399', 170, '#94a3b8'],
    [120, '#a78bfa', 190, '#e2e8f0'],
    [175, '#fbbf24', 145, '#94a3b8'],
    [95, '#38bdf8', 215, '#cbd5e1'],
    [140, '#34d399', 160, '#94a3b8'],
    [110, '#f472b6', 130, '#e2e8f0'],
  ]
  for (let i = 0; i < syntaxRows.length; i++) {
    const ry = cy + 74 + i * 33
    ctx.fillStyle = '#525252'
    ctx.font = font(12, 500)
    ctx.fillText(String(i + 1).padStart(2, '0'), cx + 22, ry + 10)
    const indent = (i % 3) * 18
    fillRound(ctx, cx + 58 + indent, ry, syntaxRows[i][0], 11, 5, syntaxRows[i][1])
    fillRound(
      ctx,
      cx + 70 + indent + syntaxRows[i][0],
      ry,
      syntaxRows[i][2],
      11,
      5,
      syntaxRows[i][3],
    )
  }

  return canvas
}

/** TB-03: 390x844 Light Mobile e-commerce. Single variable: 6-icon row y=717 -> y=701 (16 px up). */
function drawTb03(iconRowTopY: number): Canvas {
  const W = 390
  const H = 844
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  // Flat white page surface so translating the trust-icon row leaves zero background seam
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, H)

  // Top bar
  ctx.fillStyle = '#0f172a'
  ctx.font = font(13, 700)
  ctx.fillText('9:41', 22, 24)
  ctx.textAlign = 'right'
  ctx.fillText('5G  100%', W - 22, 24)
  ctx.textAlign = 'center'
  ctx.font = font(18, 800)
  ctx.fillText('ATELIER NORD', W / 2, 62)
  ctx.textAlign = 'left'
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 82, W, 1)

  ctx.fillStyle = '#64748b'
  ctx.font = font(12, 500)
  ctx.fillText('Outerwear  /  Merino Overshirt', 38, 114)

  // Product silhouette [38, 140, 314, 315] with fixed discount sticker
  const [px, py, pw, ph] = [38, 140, 314, 315]
  fillRound(ctx, px, py, pw, ph, 16, '#f1f5f9')
  strokeRound(ctx, px, py, pw, ph, 16, '#cbd5e1', 1)

  // Procedural garment silhouette inside product card
  fillRound(ctx, 132, 206, 126, 186, 12, '#334155')
  fillRound(ctx, 102, 214, 36, 124, 10, '#475569')
  fillRound(ctx, 252, 214, 36, 124, 10, '#475569')
  fillRound(ctx, 168, 194, 54, 24, 6, '#1e293b')
  ctx.fillStyle = '#94a3b8'
  for (let b = 0; b < 5; b++) {
    ctx.beginPath()
    ctx.arc(195, 242 + b * 28, 4, 0, Math.PI * 2)
    ctx.fill()
  }
  // Fixed discount sticker inside product box
  pillButton(ctx, [54, 156, 92, 30], '20% OFF', '#f59e0b', '#111827', 12, 15)

  // Product info (y = 478..668, well above y = 701)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(22, 800)
  ctx.fillText('Merino Wool Overshirt', 24, 494)
  ctx.font = font(24, 800)
  ctx.fillText('$148.00', 24, 530)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 500)
  ctx.fillText('4.9 ★ (312 reviews)  ·  In stock', 132, 528)

  const sizes = ['XS', 'S', 'M', 'L', 'XL']
  for (let i = 0; i < sizes.length; i++) {
    const sx = 24 + i * 68
    const active = i === 2
    fillRound(ctx, sx, 554, 58, 36, 8, active ? '#0f172a' : '#f8fafc')
    strokeRound(ctx, sx, 554, 58, 36, 8, active ? '#0f172a' : '#cbd5e1', 1)
    ctx.fillStyle = active ? '#ffffff' : '#334155'
    ctx.font = font(13, 700)
    ctx.textAlign = 'center'
    ctx.fillText(sizes[i], sx + 29, 577)
  }
  ctx.textAlign = 'left'
  textLines(ctx, 24, 612, [336, 304, 232], '#e2e8f0', 9, 18)

  // Single-variable 6-icon outlined trust row inside [0, iconRowTopY, 390, 24]
  // Integer coordinates only so y=717 -> y=701 is an exact byte-for-byte 16px shift
  for (let i = 0; i < 6; i++) {
    const ix = 25 + i * 60
    const iy = iconRowTopY + 1
    ctx.fillStyle = '#0f172a'
    ctx.fillRect(ix, iy, 40, 22)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(ix + 2, iy + 2, 36, 18)
    ctx.fillStyle = '#0f172a'
    // Distinct crisp geometric glyph per trust badge
    ctx.fillRect(ix + 8, iy + 7, 24, 3)
    ctx.fillRect(ix + 12 + (i % 3) * 3, iy + 12, 16, 3)
  }

  // Sticky Goal CTA [22, 746, 346, 64]
  pillButton(ctx, [22, 746, 346, 64], 'Add to Bag', '#2563eb', '#ffffff', 19, 16)

  return canvas
}

/** TB-04: 1440x900 Light 12-widget B2B dashboard. Single variable: 4 chart series chroma 100% -> 10%. */
function drawTb04(seriesChromaScale: number): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#f1f5f9'
  ctx.fillRect(0, 0, W, H)

  // Top bar with fixed Goal CTA "Create Alert" [1130, 26, 220, 64]
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, 108)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 107, W, 1)

  fillRound(ctx, 40, 34, 36, 36, 10, '#0f172a')
  ctx.fillStyle = '#ffffff'
  ctx.font = font(17, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('P', 58, 53)
  ctx.textAlign = 'left'
  ctx.fillStyle = '#0f172a'
  ctx.font = font(22, 800)
  ctx.fillText('PulseOps Telemetry', 90, 48)
  ctx.fillStyle = '#64748b'
  ctx.font = font(13, 500)
  ctx.fillText('Production Cluster  ·  12 active widgets', 90, 72)

  pillButton(ctx, [860, 34, 118, 48], 'Last 24h', '#f1f5f9', '#334155', 14, 10)
  pillButton(ctx, [992, 34, 118, 48], 'Export CSV', '#f1f5f9', '#334155', 14, 10)
  pillButton(ctx, [1130, 26, 220, 64], 'Create Alert', '#2563eb', '#ffffff', 18, 14)

  // Row 1: 4 KPI widgets (widgets 1..4)
  const kpis = [
    ['Requests / s', '18,420', '+4.2%'],
    ['P95 Latency', '42 ms', '-1.8%'],
    ['Queue Depth', '128', '+0.4%'],
    ['Success Rate', '99.94%', '+0.01%'],
  ]
  for (let i = 0; i < 4; i++) {
    const wx = 40 + i * 345
    const wy = 126
    fillRound(ctx, wx, wy, 325, 128, 12, '#ffffff')
    strokeRound(ctx, wx, wy, 325, 128, 12, '#e2e8f0', 1)
    ctx.fillStyle = '#64748b'
    ctx.font = font(13, 600)
    ctx.fillText(kpis[i][0], wx + 22, wy + 34)
    ctx.fillStyle = '#0f172a'
    ctx.font = font(30, 800)
    ctx.fillText(kpis[i][1], wx + 22, wy + 78)
    ctx.fillStyle = '#64748b'
    ctx.font = font(13, 600)
    ctx.fillText(kpis[i][2], wx + 22, wy + 106)
  }

  // Row 2: 4 middle widgets (widgets 5..8), with widget 6 = Chart [500, 275, 410, 240]
  // Widget 5: Left breakdown [40, 275, 440, 240]
  fillRound(ctx, 40, 275, 440, 240, 12, '#ffffff')
  strokeRound(ctx, 40, 275, 440, 240, 12, '#e2e8f0', 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(16, 700)
  ctx.fillText('Worker Utilization', 64, 310)
  for (let r = 0; r < 5; r++) {
    fillRound(ctx, 64, 336 + r * 32, 392, 14, 7, '#f1f5f9')
    fillRound(ctx, 64, 336 + r * 32, 160 + ((r * 53) % 180), 14, 7, '#94a3b8')
  }

  // Widget 6: Single-variable 4-series chart [500, 275, 410, 240]
  fillRound(ctx, 500, 275, 410, 240, 12, '#ffffff')
  strokeRound(ctx, 500, 275, 410, 240, 12, '#e2e8f0', 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(16, 700)
  ctx.fillText('Regional Stream Throughput', 522, 306)

  // Clip strictly inside chart plot [516, 320, 378, 180] subset of [500, 275, 410, 240]
  const baseSeriesHex = ['#e62447', '#0e7fe8', '#12a656', '#d97706']
  const seriesPts: number[][] = [
    [0.18, 0.72, 0.28, 0.86, 0.35, 0.78, 0.92, 0.64],
    [0.24, 0.66, 0.32, 0.78, 0.22, 0.84, 0.58, 0.88],
    [0.74, 0.30, 0.82, 0.38, 0.88, 0.34, 0.78, 0.42],
    [0.64, 0.24, 0.76, 0.20, 0.70, 0.82, 0.30, 0.74],
  ]
  ctx.save()
  ctx.beginPath()
  ctx.rect(516, 320, 378, 180)
  ctx.clip()
  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(516, 320, 378, 180)
  // Disjoint 42px vertical lanes so no two colored antialiased strokes overdraw each other
  for (let s = 0; s < 4; s++) {
    const strokeHex = scaleHexChroma(baseSeriesHex[s], seriesChromaScale)
    const laneTop = 324 + s * 43
    const laneH = 34
    ctx.strokeStyle = strokeHex
    ctx.lineWidth = 6
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    const pts = seriesPts[s]
    for (let j = 0; j < pts.length; j++) {
      const sx = 528 + (j * 354) / (pts.length - 1)
      const sy = laneTop + laneH - pts[j] * laneH
      if (j === 0) ctx.moveTo(sx, sy)
      else ctx.lineTo(sx, sy)
    }
    ctx.stroke()
  }
  ctx.restore()

  // Widgets 7 & 8: Right compact cards [930, 275, 225, 240] and [1175, 275, 225, 240]
  const rightMid = [
    [930, 'Cache Hit Ratio', '94.2%'],
    [1175, 'Active Nodes', '64 / 64'],
  ] as const
  for (const [wx, title, stat] of rightMid) {
    fillRound(ctx, wx, 275, 225, 240, 12, '#ffffff')
    strokeRound(ctx, wx, 275, 225, 240, 12, '#e2e8f0', 1)
    ctx.fillStyle = '#0f172a'
    ctx.font = font(15, 700)
    ctx.fillText(title, wx + 20, 310)
    ctx.font = font(32, 800)
    ctx.fillText(stat, wx + 20, 366)
    textLines(ctx, wx + 20, 404, [175, 150, 165, 120], '#e2e8f0', 10, 22)
  }

  // Row 3: 4 lower widgets (widgets 9..12), starting with dense table [40, 535, 660, 330]
  fillRound(ctx, 40, 535, 660, 330, 12, '#ffffff')
  strokeRound(ctx, 40, 535, 660, 330, 12, '#e2e8f0', 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(16, 700)
  ctx.fillText('Service Endpoint Audit Log', 64, 570)
  for (let r = 0; r < 8; r++) {
    const ry = 594 + r * 31
    ctx.fillStyle = r % 2 === 0 ? '#f8fafc' : '#ffffff'
    ctx.fillRect(60, ry, 620, 26)
    fillRound(ctx, 68, ry + 8, 140, 9, 4, '#94a3b8')
    fillRound(ctx, 236, ry + 8, 190, 9, 4, '#cbd5e1')
    fillRound(ctx, 456, ry + 8, 96, 9, 4, '#cbd5e1')
    fillRound(ctx, 580, ry + 8, 76, 9, 4, '#94a3b8')
  }

  for (let i = 0; i < 3; i++) {
    const wx = 720 + i * 233
    fillRound(ctx, wx, 535, 214, 330, 12, '#ffffff')
    strokeRound(ctx, wx, 535, 214, 330, 12, '#e2e8f0', 1)
    ctx.fillStyle = '#0f172a'
    ctx.font = font(15, 700)
    ctx.fillText(['Incident SLA', 'Deploy Cadence', 'Storage IOPS'][i], wx + 20, 570)
    textLines(ctx, wx + 20, 604, [168, 144, 172, 130, 158, 120, 150, 110], '#cbd5e1', 10, 28)
  }

  return canvas
}

/** Shared fixed foreground layer for TB-05 (white hero copy + translucent CTA [100, 520, 270, 84]). */
function createTb05ForegroundLayer(W: number, H: number): Canvas {
  const fg = createCanvas(W, H)
  const ctx = fg.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#ffffff'
  ctx.font = font(14, 700)
  ctx.fillText('RESORT CAPSULE  ·  COASTAL EDITION', 100, 206)

  ctx.font = font(50, 800)
  ctx.fillText('Sun-washed linen', 100, 284)
  ctx.fillText('for coastal days.', 100, 346)

  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)'
  ctx.font = font(21, 500)
  ctx.fillText('Breathable coastal tailoring woven from', 100, 418)
  ctx.fillText('organic flax in limited small-batch runs.', 100, 452)

  // Translucent white-outlined CTA at [100, 520, 270, 84]
  fillRound(ctx, 100, 520, 270, 84, 16, 'rgba(255, 255, 255, 0.24)')
  strokeRound(ctx, 102, 522, 266, 80, 15, '#ffffff', 3)
  ctx.fillStyle = '#ffffff'
  ctx.font = font(20, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('Shop Collection', 100 + 135, 520 + 42)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'

  return fg
}

/** TB-05: 1440x900 Lifestyle hero. Single variable: left scrim alpha 0 -> 0.45 over [56, 150, 612, 530]. */
function drawTb05(scrimAlpha: number, foregroundLayer?: Canvas): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  // Bright high-key scenic bands across canvas so white copy washes out when scrimAlpha == 0
  const bands: [number, number, string][] = [
    [0, 190, '#fef9c3'],
    [190, 170, '#e0f2fe'],
    [360, 165, '#fef3c7'],
    [525, 185, '#ffedd5'],
    [710, 190, '#f1f5f9'],
  ]
  for (const [by, bh, col] of bands) {
    ctx.fillStyle = col
    ctx.fillRect(0, by, W, bh)
  }
  // Soft sunlit horizon dunes
  ctx.fillStyle = '#fde68a'
  ctx.beginPath()
  ctx.arc(310, 520, 260, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#bae6fd'
  ctx.beginPath()
  ctx.arc(620, 290, 210, 0, Math.PI * 2)
  ctx.fill()

  // Top editorial bar
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, 76)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 75, W, 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(22, 800)
  ctx.fillText('SOLSTICE', 80, 47)
  ctx.fillStyle = '#475569'
  ctx.font = font(15, 500)
  ;['New Arrivals', 'Linen', 'Lookbook', 'Journal'].forEach((s, i) => {
    ctx.fillText(s, 920 + i * 118, 46)
  })

  // Fixed vector portrait anchor [930, 180, 320, 380]
  const [px, py, pw, ph] = [930, 180, 320, 380]
  ctx.save()
  ctx.beginPath()
  ctx.rect(px, py, pw, ph)
  ctx.clip()
  ctx.fillStyle = '#c2410c'
  ctx.fillRect(px, py, pw, ph)
  ctx.fillStyle = '#fb923c'
  ctx.beginPath()
  ctx.arc(px + 160, py + 140, 118, 0, Math.PI * 2)
  ctx.fill()
  // Stylized vector shoulders, neck, face, sunhat
  fillRound(ctx, px + 56, py + 252, 208, 140, 48, '#1e293b')
  fillRound(ctx, px + 138, py + 206, 44, 62, 16, '#fed7aa')
  ctx.fillStyle = '#ffedd5'
  ctx.beginPath()
  ctx.arc(px + 160, py + 166, 52, 0, Math.PI * 2)
  ctx.fill()
  fillRound(ctx, px + 76, py + 104, 168, 26, 13, '#fef3c7')
  fillRound(ctx, px + 112, py + 76, 96, 36, 16, '#fde68a')
  strokeRound(ctx, px + 3, py + 3, pw - 6, ph - 6, 12, '#ffffff', 6)
  ctx.restore()

  // Single-variable left-only dark scrim strictly inside [56, 150, 612, 530]
  if (scrimAlpha > 0) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(56, 150, 612, 530)
    ctx.clip()
    ctx.fillStyle = `rgba(0, 0, 0, ${scrimAlpha})`
    ctx.fillRect(56, 150, 612, 530)
    ctx.restore()
  }

  // Identical pre-rendered foreground layer composited over [56, 150, 612, 530]
  const fg = foregroundLayer ?? createTb05ForegroundLayer(W, H)
  ;(canvas.getContext('2d') as unknown as { drawImage(img: Canvas, x: number, y: number): void }).drawImage(
    fg,
    0,
    0,
  )

  return canvas
}

/** TB-06: 390x844 Dark Mobile fintech checkout. Single variable: Cancel stroke #dedede -> #545454. */
function drawTb06(cancelStrokeGrayHex: string): Canvas {
  const W = 390
  const H = 844
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#121212'
  ctx.fillRect(0, 0, W, H)

  // Status & nav
  ctx.fillStyle = '#e5e5e5'
  ctx.font = font(13, 700)
  ctx.fillText('9:41', 24, 26)
  ctx.textAlign = 'center'
  ctx.font = font(17, 700)
  ctx.fillText('Confirm Transfer', W / 2, 74)
  ctx.textAlign = 'left'

  // Order total header [28, 132, 334, 84]
  fillRound(ctx, 28, 132, 334, 84, 14, '#1c1c1c')
  strokeRound(ctx, 28, 132, 334, 84, 14, '#303030', 1)
  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(13, 500)
  ctx.fillText('Total settlement amount', 48, 160)
  ctx.fillStyle = '#f5f5f5'
  ctx.font = font(30, 800)
  ctx.fillText('$284.00 USD', 48, 198)

  // Checkout summary cards
  fillRound(ctx, 28, 244, 334, 168, 14, '#181818')
  strokeRound(ctx, 28, 244, 334, 168, 14, '#292929', 1)
  const rows = [
    ['Recipient', 'Northwind Treasury'],
    ['Account', '•••• 4821 (Checking)'],
    ['Network Fee', '$0.00 (Instant ACH)'],
    ['Schedule', 'Immediate settlement'],
  ]
  for (let i = 0; i < rows.length; i++) {
    const ry = 278 + i * 34
    ctx.fillStyle = '#8a8a8a'
    ctx.font = font(13, 500)
    ctx.fillText(rows[i][0], 48, ry)
    ctx.fillStyle = '#dcdcdc'
    ctx.font = font(13, 600)
    ctx.textAlign = 'right'
    ctx.fillText(rows[i][1], 342, ry)
    ctx.textAlign = 'left'
  }

  fillRound(ctx, 28, 438, 334, 132, 14, '#181818')
  strokeRound(ctx, 28, 438, 334, 132, 14, '#292929', 1)
  ctx.fillStyle = '#a3a3a3'
  ctx.font = font(13, 600)
  ctx.fillText('Security Verification', 48, 470)
  textLines(ctx, 48, 492, [280, 248, 190], '#2e2e2e', 9, 20)

  // Outlined Cancel [26, 658, 148, 68] vs frozen Pay [212, 658, 148, 68]
  const cancelInner = insetRectRing(ctx, [26, 658, 148, 68], 6, cancelStrokeGrayHex, '#181818')
  ctx.save()
  ctx.beginPath()
  ctx.rect(cancelInner[0], cancelInner[1], cancelInner[2], cancelInner[3])
  ctx.clip()
  ctx.fillStyle = '#e5e5e5'
  ctx.font = font(17, 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('Cancel', 26 + 74, 658 + 34)
  ctx.restore()

  const payInner = insetRectRing(ctx, [212, 658, 148, 68], 6, '#dedede', '#181818')
  ctx.save()
  ctx.beginPath()
  ctx.rect(payInner[0], payInner[1], payInner[2], payInner[3])
  ctx.clip()
  ctx.fillStyle = '#e5e5e5'
  ctx.font = font(17, 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('Pay', 212 + 74, 658 + 34)
  ctx.restore()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'

  return canvas
}

/** TB-07: 1440x900 Light 3-column symmetric pricing table. Single variable: Pro fill #e4e4e4 -> #999999. */
function drawTb07(proFillGrayHex: string): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(0, 0, W, H)

  // Symmetric top header
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, 68)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 67, W, 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(20, 800)
  ctx.textAlign = 'center'
  ctx.fillText('MetricStack Plans', W / 2, 42)

  ctx.font = font(42, 800)
  ctx.fillText('Transparent team pricing', W / 2, 134)
  ctx.fillStyle = '#64748b'
  ctx.font = font(18, 400)
  ctx.fillText('Choose a capacity tier that scales cleanly with your workspace.', W / 2, 170)

  // Three mirror-symmetric cards centered at x = 245, 720, 1195
  const cardCenters = [245, 720, 1195]
  const titles = ['STARTER', 'PRO', 'SCALE']
  const prices = ['$29', '$79', '$99']
  const btnRects: PixelRect[] = [
    [135, 570, 220, 76],
    [610, 570, 220, 76],
    [1085, 570, 220, 76],
  ]

  for (let i = 0; i < 3; i++) {
    const cx = cardCenters[i] - 175
    const cy = 214
    fillRound(ctx, cx, cy, 350, 480, 16, '#ffffff')
    strokeRound(ctx, cx, cy, 350, 480, 16, '#cbd5e1', 1)

    ctx.fillStyle = '#475569'
    ctx.font = font(14, 700)
    ctx.textAlign = 'center'
    ctx.fillText(titles[i], cardCenters[i], cy + 48)

    ctx.fillStyle = '#0f172a'
    ctx.font = font(44, 800)
    ctx.fillText(prices[i], cardCenters[i], cy + 108)

    ctx.fillStyle = '#64748b'
    ctx.font = font(14, 500)
    ctx.fillText('per workspace / month', cardCenters[i], cy + 138)

    // Symmetric centered feature skeleton bars so Left and Right cards have symmetric mass
    const barWidths = [230, 200, 220, 180, 210]
    for (let r = 0; r < barWidths.length; r++) {
      const bw = barWidths[r]
      fillRound(ctx, cardCenters[i] - bw / 2, cy + 182 + r * 32, bw, 11, 5, '#e2e8f0')
    }

    const fillHex = i === 1 ? proFillGrayHex : '#e4e4e4'
    const [bx, by, bw, bh] = btnRects[i]
    ctx.save()
    ctx.beginPath()
    ctx.rect(bx, by, bw, bh)
    ctx.clip()
    ctx.fillStyle = fillHex
    ctx.fillRect(bx, by, bw, bh)
    // Fixed dark label plaque/glyphs in pure gray so R==G==B holds across all pixels of [610,570,220,76]
    ctx.fillStyle = '#171717'
    ctx.font = font(18, 700)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('Select Plan', bx + bw / 2, by + bh / 2)
    ctx.restore()
    ctx.textBaseline = 'alphabetic'
  }
  ctx.textAlign = 'left'

  return canvas
}

/** TB-08: 1280x800 Light Empty-state workspace. Single variable: 10 sidebar badges chroma 100% -> 10%. */
export const TB08_BADGE_RECTS: readonly PixelRect[] = Array.from({ length: 10 }, (_, i) => [
  168,
  86 + i * 66,
  48,
  28,
])

function drawTb08(badgeChromaScale: number): Canvas {
  const W = 1280
  const H = 800
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(0, 0, W, H)

  // Top bar (y = 0..64)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, 64)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 63, W, 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(18, 800)
  ctx.fillText('CanvasFlow Workspace', 24, 39)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 500)
  ctx.fillText('All Projects  /  Empty Workspace', 268, 38)

  // Dark neutral sidebar [0, 64, 236, 700] (+ bottom strip 764..800)
  ctx.fillStyle = '#1f1f1f'
  ctx.fillRect(0, 64, 236, 700)
  ctx.fillStyle = '#171717'
  ctx.fillRect(0, 764, 236, 36)

  const badgeColors = [
    '#e62447',
    '#0e7fe8',
    '#12a656',
    '#e07a00',
    '#9b3be8',
    '#db2777',
    '#0891b2',
    '#65a30d',
    '#ea580c',
    '#4f46e5',
  ]
  for (let i = 0; i < 10; i++) {
    const ry = 86 + i * 66
    fillRound(ctx, 20, ry + 8, 124, 12, 6, '#525252')
    const [bx, by, bw, bh] = TB08_BADGE_RECTS[i]
    const fillHex = scaleHexChroma(badgeColors[i], badgeChromaScale)
    ctx.save()
    ctx.beginPath()
    ctx.rect(bx, by, bw, bh)
    ctx.clip()
    ctx.fillStyle = fillHex
    ctx.fillRect(bx, by, bw, bh)
    ctx.fillStyle = '#ffffff'
    ctx.font = font(12, 700)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String((i + 1) * 3), bx + bw / 2, by + bh / 2)
    ctx.restore()
  }
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'

  // Main empty state area with pale Goal CTA "New Project" [620, 410, 222, 72]
  strokeRound(ctx, 686, 224, 90, 70, 12, '#cbd5e1', 2)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(26, 800)
  ctx.textAlign = 'center'
  ctx.fillText('No active boards yet', 731, 342)
  ctx.fillStyle = '#64748b'
  ctx.font = font(15, 400)
  ctx.fillText('Start a blank project board to organize tasks and specs.', 731, 374)
  ctx.textAlign = 'left'

  pillButton(ctx, [620, 410, 222, 72], 'New Project', '#dbeafe', '#1e3a8a', 17, 14)
  strokeRound(ctx, 621, 411, 220, 70, 14, '#93c5fd', 2)

  return canvas
}

/** TB-09: 390x844 Light Mobile editorial feed. Single variable: inline banner hatch alpha 0.80 -> 0.08. */
function drawTb09(hatchAlpha: number): Canvas {
  const W = 390
  const H = 844
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, H)

  // Top masthead & frozen "Subscribe" CTA [239, 30, 134, 52]
  ctx.fillStyle = '#0f172a'
  ctx.font = font(22, 800)
  ctx.fillText('THE LEDGER', 16, 63)
  pillButton(ctx, [239, 30, 134, 52], 'Subscribe', '#b91c1c', '#ffffff', 16, 12)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 102, W, 1)

  // Bold headline [16, 132, 358, 124]
  ctx.save()
  ctx.beginPath()
  ctx.rect(16, 132, 358, 124)
  ctx.clip()
  ctx.fillStyle = '#b91c1c'
  ctx.font = font(12, 700)
  ctx.fillText('INFRASTRUCTURE', 16, 148)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(27, 800)
  ctx.fillText('Grid operators approve', 16, 182)
  ctx.fillText('regional battery storage', 16, 214)
  ctx.fillText('expansion plan', 16, 246)
  ctx.restore()

  ctx.fillStyle = '#64748b'
  ctx.font = font(13, 500)
  ctx.fillText('4 min read  ·  Updated 2h ago', 16, 282)
  textLines(ctx, 16, 302, [354, 340, 292], '#cbd5e1', 9, 19)

  // Inline banner [16, 371, 358, 136] with fixed 2px border & interior diagonal hatch
  const [bx, by, bw, bh] = [16, 371, 358, 136]
  insetRectRing(ctx, [bx, by, bw, bh], 2, '#cbd5e1', '#f8fafc')

  // Interior hatch clipped strictly to [18, 373, 354, 132]
  ctx.save()
  ctx.beginPath()
  ctx.rect(bx + 2, by + 2, bw - 4, bh - 4)
  ctx.clip()
  ctx.strokeStyle = `rgba(30, 41, 59, ${hatchAlpha})`
  ctx.lineWidth = 2.5
  for (let d = -bh; d < bw + bh; d += 10) {
    ctx.beginPath()
    ctx.moveTo(bx + d, by)
    ctx.lineTo(bx + d - bh, by + bh)
    ctx.stroke()
  }
  // Fixed opaque sharp-rect center label plaque so plaque [78,412,234,54] has 0 pixel diff
  insetRectRing(ctx, [78, 412, 234, 54], 1, '#cbd5e1', '#ffffff')
  ctx.fillStyle = '#0f172a'
  ctx.font = font(13, 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('DAILY MARKET BRIEFING', 195, 439)
  ctx.restore()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'

  // Remaining editorial feed below banner
  textLines(ctx, 16, 534, [354, 346, 350, 318, 342, 260], '#cbd5e1', 9, 20)
  fillRound(ctx, 16, 676, 358, 132, 12, '#f8fafc')
  strokeRound(ctx, 16, 676, 358, 132, 12, '#e2e8f0', 1)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(17, 700)
  ctx.fillText('Next: Municipal bond yields steady', 32, 712)
  textLines(ctx, 32, 734, [310, 276, 210], '#cbd5e1', 9, 18)

  return canvas
}

/** TB-10: 1440x900 Upgrade modal [452,227,536,442] over busy dark app. Backdrop scrim 0 -> 0.65. */
function drawTb10(backdropScrimAlpha: number): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  // Busy, high-contrast chromatic dark background app outside modal
  ctx.fillStyle = '#0f172a'
  ctx.fillRect(0, 0, W, H)

  ctx.fillStyle = '#1e293b'
  ctx.fillRect(0, 0, W, 68)
  pillButton(ctx, [36, 16, 152, 36], 'LIVE CLUSTER', '#ec4899', '#ffffff', 13, 18)
  pillButton(ctx, [1220, 16, 184, 36], '3 ALERTS ACTIVE', '#f59e0b', '#111827', 13, 18)

  const exteriorCards: [number, number, number, number, string, string][] = [
    [36, 96, 380, 220, '#1d4ed8', 'INGEST STREAM'],
    [36, 340, 380, 230, '#7c3aed', 'GPU QUEUE'],
    [36, 594, 380, 260, '#059669', 'STORAGE SHARDS'],
    [1024, 96, 380, 220, '#db2777', 'ANOMALY SPIKE'],
    [1024, 340, 380, 230, '#ea580c', 'BILLING QUOTA'],
    [1024, 594, 380, 260, '#0284c7', 'REPLICA LAG'],
    [452, 88, 536, 118, '#312e81', 'QUOTA LIMIT REACHED'],
    [452, 692, 536, 162, '#1e293b', 'RECENT DEPLOYMENTS'],
  ]
  for (const [cx, cy, cw, ch, accent, title] of exteriorCards) {
    fillRound(ctx, cx, cy, cw, ch, 14, '#1e293b')
    strokeRound(ctx, cx, cy, cw, ch, 14, accent, 3)
    fillRound(ctx, cx + 20, cy + 20, cw - 40, 34, 8, accent)
    ctx.fillStyle = '#ffffff'
    ctx.font = font(14, 800)
    ctx.fillText(title, cx + 34, cy + 42)
    for (let b = 0; b < 5; b++) {
      fillRound(ctx, cx + 24 + b * 68, cy + 74, 52, Math.max(24, ch - 104), 6, '#e2e8f0')
    }
  }

  // Single-variable black backdrop scrim (0 -> 0.65) across full viewport BEFORE hard modal paint
  if (backdropScrimAlpha > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${backdropScrimAlpha})`
    ctx.fillRect(0, 0, W, H)
  }

  // Hard rectangular modal mask [452, 227, 536, 442] painted opaquely on top (0 interior diff)
  const [mx, my, mw, mh] = [452, 227, 536, 442]
  ctx.save()
  ctx.beginPath()
  ctx.rect(mx, my, mw, mh)
  ctx.clip()
  insetRectRing(ctx, [mx, my, mw, mh], 2, '#cbd5e1', '#ffffff')

  fillRound(ctx, mx + 36, my + 34, 138, 28, 14, '#dbeafe')
  ctx.fillStyle = '#1d4ed8'
  ctx.font = font(12, 700)
  ctx.fillText('TEAM UPGRADE', mx + 54, my + 52)

  ctx.fillStyle = '#0f172a'
  ctx.font = font(30, 800)
  ctx.fillText('Unlock unlimited seats', mx + 36, my + 106)
  ctx.fillStyle = '#475569'
  ctx.font = font(16, 400)
  ctx.fillText('Keep live retention pipelines running across every squad.', mx + 36, my + 140)

  const perks = [
    'Unlimited concurrent dashboard editors',
    '90-day trace retention and audit exports',
    'Dedicated SSO and role permissions',
  ]
  for (let i = 0; i < perks.length; i++) {
    const py = my + 184 + i * 38
    fillRound(ctx, mx + 36, py - 12, 20, 20, 10, '#dcfce7')
    ctx.fillStyle = '#1e293b'
    ctx.font = font(15, 600)
    ctx.fillText(perks[i], mx + 68, py + 3)
  }

  // Modal CTA [590, 530, 260, 76]
  pillButton(ctx, [590, 530, 260, 76], 'Upgrade Workspace', '#2563eb', '#ffffff', 18, 14)
  ctx.restore()

  return canvas
}

/** TB-11: 390x844 Light Mobile signup form. Single variable: 4 "Required" pill fills chroma 100% -> 0%. */
export const TB11_PILL_RECTS: readonly PixelRect[] = [
  [274, 192, 94, 26],
  [274, 312, 94, 26],
  [274, 432, 94, 26],
  [274, 552, 94, 26],
]

function drawTb11(pillChromaScale: number): Canvas {
  const W = 390
  const H = 844
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, H)

  ctx.fillStyle = '#0f172a'
  ctx.font = font(13, 700)
  ctx.fillText('9:41', 22, 26)
  ctx.textAlign = 'right'
  ctx.fillText('LTE  100%', W - 22, 26)
  ctx.textAlign = 'left'

  // Heading [20, 82, 350, 80]
  ctx.save()
  ctx.beginPath()
  ctx.rect(20, 82, 350, 80)
  ctx.clip()
  ctx.fillStyle = '#0f172a'
  ctx.font = font(28, 800)
  ctx.fillText('Create workspace', 22, 114)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 400)
  ctx.fillText('Complete all required account fields below.', 22, 146)
  ctx.restore()

  const fields = [
    ['Workspace name', 'northwind-analytics'],
    ['Project slug', 'core-telemetry'],
    ['Region tier', 'standard-multi-az'],
    ['Access token', '••••••••••••'],
  ]
  // #e62447 has engineLum = 97.996 -> 0% chroma gray #626262 (lum = 98.0, |Delta L| = 0.004)
  const pillFillHex = scaleHexChroma('#e62447', pillChromaScale)

  for (let i = 0; i < 4; i++) {
    const fy = 192 + i * 120
    ctx.fillStyle = '#334155'
    ctx.font = font(14, 600)
    ctx.fillText(fields[i][0], 22, fy + 18)

    // Disjoint "Required" pill [274, fy, 94, 26]
    const [px, py, pw, ph] = TB11_PILL_RECTS[i]
    ctx.save()
    ctx.beginPath()
    ctx.rect(px, py, pw, ph)
    ctx.clip()
    ctx.fillStyle = pillFillHex
    ctx.fillRect(px, py, pw, ph)
    ctx.fillStyle = '#ffffff'
    ctx.font = font(12, 700)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('Required', px + pw / 2, py + ph / 2)
    ctx.restore()
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'

    fillRound(ctx, 22, fy + 34, 346, 54, 12, '#f8fafc')
    strokeRound(ctx, 22, fy + 34, 346, 54, 12, '#cbd5e1', 1)
    ctx.fillStyle = '#94a3b8'
    ctx.font = font(15, 400)
    ctx.fillText(fields[i][1], 40, fy + 67)
  }

  // Frozen Goal CTA "Continue" [22, 690, 346, 66]
  pillButton(ctx, [22, 690, 346, 66], 'Continue', '#2563eb', '#ffffff', 18, 14)

  ctx.fillStyle = '#94a3b8'
  ctx.font = font(12, 400)
  ctx.textAlign = 'center'
  ctx.fillText('Protected by hardware-key two-factor authentication.', W / 2, 792)
  ctx.textAlign = 'left'

  return canvas
}

/** TB-12: 1440x900 (1x) vs 2880x1800 (2x) Dark Technical docs from one logical command stream. */
function drawTb12(scaleFactor: 1 | 2): { canvas: Canvas; commandLogSha256: string } {
  const logicalW = 1440
  const logicalH = 900
  const canvas = createCanvas(logicalW * scaleFactor, logicalH * scaleFactor)
  const rawCtx = canvas.getContext('2d')
  if (scaleFactor !== 1) {
    rawCtx.scale(scaleFactor, scaleFactor)
  }

  // Record every logical draw operation to prove 1x and 2x execute an identical stream
  const ops: string[] = []
  const record = (op: string) => ops.push(op)
  const ctx = rawCtx as unknown as Ctx2D

  record('bg:0,0,1440,900:#0b1120')
  ctx.fillStyle = '#0b1120'
  ctx.fillRect(0, 0, logicalW, logicalH)

  record('header:0,0,1440,64:#111827')
  ctx.fillStyle = '#111827'
  ctx.fillRect(0, 0, logicalW, 64)
  ctx.fillStyle = '#1f2937'
  ctx.fillRect(0, 63, logicalW, 1)

  record('brand:BlinkDocs')
  ctx.fillStyle = '#f8fafc'
  ctx.font = font(20, 800)
  ctx.fillText('BlinkDocs SDK', 36, 40)
  fillRound(ctx, 280, 14, 380, 36, 8, '#1e293b')
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(14, 400)
  ctx.fillText('Search API reference...', 300, 37)

  // CTA "Open in Playground" at logical [890, 82, 300, 82] (2x: [1780, 164, 600, 164])
  record('cta:890,82,300,82:Open in Playground')
  pillButton(ctx, [890, 82, 300, 82], 'Open in Playground', '#0ea5e9', '#082f49', 19, 14)

  // Left navigation tree
  record('left-tree:28,96,240,768')
  fillRound(ctx, 28, 96, 240, 768, 12, '#111827')
  strokeRound(ctx, 28, 96, 240, 768, 12, '#1f2937', 1)
  const sections = [
    'Getting Started',
    'Installation',
    'Worker Pipeline',
    'ROI Coordinates',
    'Saliency Channels',
    'Fixation Scanpath',
    'Batch CLI Runner',
    'Report Schema',
    'Troubleshooting',
  ]
  for (let i = 0; i < sections.length; i++) {
    const active = i === 2
    if (active) fillRound(ctx, 42, 122 + i * 48, 212, 34, 8, '#1e293b')
    ctx.fillStyle = active ? '#38bdf8' : '#94a3b8'
    ctx.font = font(14, active ? 700 : 500)
    ctx.fillText(sections[i], 56, 144 + i * 48)
  }

  // Middle documentation & code example
  record('center-doc:308,96,550,768')
  ctx.fillStyle = '#38bdf8'
  ctx.font = font(13, 700)
  ctx.fillText('CORE ENGINE', 316, 112)
  ctx.fillStyle = '#f8fafc'
  ctx.font = font(38, 800)
  ctx.fillText('Worker Pipeline API', 316, 158)
  textLines(ctx, 316, 196, [510, 480, 440], '#334155', 11, 24)

  fillRound(ctx, 316, 290, 860, 540, 14, '#111827')
  strokeRound(ctx, 316, 290, 860, 540, 14, '#1f2937', 2)
  const codeColors = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24']
  for (let r = 0; r < 13; r++) {
    const ry = 330 + r * 36
    fillRound(ctx, 348 + (r % 3) * 22, ry, 140 + ((r * 47) % 180), 12, 6, codeColors[r % 4])
    fillRound(ctx, 560 + (r % 2) * 30, ry, 210 + ((r * 31) % 190), 12, 6, '#475569')
  }

  // Right TOC
  record('right-toc:1204,196,204,360')
  ctx.fillStyle = '#cbd5e1'
  ctx.font = font(13, 700)
  ctx.fillText('ON THIS PAGE', 1208, 214)
  textLines(ctx, 1208, 238, [164, 142, 176, 128, 154, 136], '#334155', 9, 26)

  return {
    canvas,
    commandLogSha256: sha256Hex(ops.join('\n')),
  }
}

/** TB-13: 1440x900 Dark streaming media UI master (encoded lossless PNG vs JPEG quality 80). */
function drawTb13Master(): Canvas {
  const W = 1440
  const H = 900
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  ctx.fillStyle = '#090d16'
  ctx.fillRect(0, 0, W, H)

  // Header
  ctx.fillStyle = '#0f172a'
  ctx.fillRect(0, 0, W, 68)
  ctx.fillStyle = '#38bdf8'
  ctx.font = font(22, 800)
  ctx.fillText('STREAMBOX', 64, 43)
  ctx.fillStyle = '#cbd5e1'
  ctx.font = font(15, 500)
  ;['Featured', 'Series', 'Sci-Fi', 'Documentaries', 'Watchlist'].forEach((item, i) => {
    ctx.fillText(item, 250 + i * 130, 42)
  })

  // Featured banner with CTA "Play Episode" [106, 211, 264, 80]
  fillRound(ctx, 64, 88, 1312, 236, 18, '#1e293b')
  fillRound(ctx, 840, 108, 512, 196, 14, '#312e81')
  ctx.fillStyle = '#6366f1'
  ctx.beginPath()
  ctx.arc(1096, 206, 78, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#38bdf8'
  ctx.beginPath()
  ctx.arc(1146, 186, 42, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#7dd3fc'
  ctx.font = font(13, 700)
  ctx.fillText('SEASON 2 PREMIERE', 106, 132)
  ctx.fillStyle = '#f8fafc'
  ctx.font = font(40, 800)
  ctx.fillText('ORBITAL HORIZON', 106, 180)
  pillButton(ctx, [106, 211, 264, 80], 'Play Episode', '#f8fafc', '#090d16', 20, 14)
  pillButton(ctx, [390, 211, 184, 80], 'Episode List', '#334155', '#f8fafc', 17, 14)

  // Geometric 4x3 poster grid
  const posterPalettes: [string, string, string][] = [
    ['#1d4ed8', '#60a5fa', '#eff6ff'],
    ['#7c3aed', '#c084fc', '#f5f3ff'],
    ['#0f766e', '#2dd4bf', '#f0fdfa'],
    ['#b45309', '#fbbf24', '#fffbeb'],
    ['#be123c', '#fb7185', '#fff1f2'],
    ['#374151', '#9ca3af', '#f9fafb'],
    ['#15803d', '#4ade80', '#f0fdf4'],
    ['#4338ca', '#818cf8', '#eef2ff'],
    ['#0369a1', '#38bdf8', '#f0f9ff'],
    ['#a21caf', '#e879f9', '#fdf4ff'],
    ['#c2410c', '#fb923c', '#fff7ed'],
    ['#1e293b', '#64748b', '#f8fafc'],
  ]
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      const idx = row * 4 + col
      const px = 64 + col * 336
      const py = 354 + row * 174
      const [bg, mid, hi] = posterPalettes[idx]
      fillRound(ctx, px, py, 304, 152, 12, bg)
      ctx.fillStyle = mid
      ctx.beginPath()
      ctx.arc(px + 226, py + 74, 46, 0, Math.PI * 2)
      ctx.fill()
      fillRound(ctx, px + 22, py + 104, 148, 12, 6, hi)
      fillRound(ctx, px + 22, py + 124, 96, 9, 4, mid)
    }
  }

  return canvas
}

/** TB-14: 390x856 master mobile map (cropped at y=0 for A and y=12 for B without repainting). */
function drawTb14Master(): Canvas {
  const W = 390
  const H = 856
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d') as unknown as Ctx2D

  // Map terrain, parks & river
  ctx.fillStyle = '#eef2e6'
  ctx.fillRect(0, 0, W, H)

  fillRound(ctx, 24, 140, 132, 168, 22, '#bbf7d0')
  fillRound(ctx, 228, 392, 138, 190, 24, '#bbf7d0')

  ctx.strokeStyle = '#bae6fd'
  ctx.lineWidth = 34
  ctx.beginPath()
  ctx.moveTo(-10, 520)
  ctx.lineTo(180, 456)
  ctx.lineTo(402, 318)
  ctx.stroke()

  // Grid roads
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 12
  for (const rx of [74, 168, 264, 342]) {
    ctx.beginPath()
    ctx.moveTo(rx, 0)
    ctx.lineTo(rx, H)
    ctx.stroke()
  }
  for (const ry of [126, 236, 352, 476, 598, 686, 812]) {
    ctx.beginPath()
    ctx.moveTo(0, ry)
    ctx.lineTo(W, ry)
    ctx.stroke()
  }

  // Top floating search bar (y=36 >= 12 so fully visible in both y=0 and y=12 crops)
  fillRound(ctx, 24, 36, 342, 52, 26, '#ffffff')
  strokeRound(ctx, 24, 36, 342, 52, 26, '#cbd5e1', 2)
  ctx.fillStyle = '#334155'
  ctx.font = font(15, 600)
  ctx.fillText('Coffee roasters & studios', 52, 67)

  // Non-overlapping map pins
  const pins: [number, number, string, string][] = [
    [54, 184, '$4.50', '#0f172a'],
    [224, 166, '4.9 ★', '#2563eb'],
    [136, 294, 'Open', '#0f172a'],
    [272, 438, '4.8 ★', '#ea580c'],
    [66, 552, '12m', '#0f172a'],
    [198, 616, '4.7 ★', '#2563eb'],
  ]
  for (const [px, py, label, col] of pins) {
    pillButton(ctx, [px, py, 78, 34], label, col, '#ffffff', 13, 17)
  }

  // Master CTA at [58, 709, 274, 70] -> [58, 709, 274, 70] in A (y=0), [58, 697, 274, 70] in B (y=12)
  pillButton(ctx, [58, 709, 274, 70], 'Search This Area', '#0f172a', '#ffffff', 18, 35)

  return canvas
}

/* ------------------------------------------------------------------ *
 * Image encoding, decoding & pixel-isolation verification helpers
 * ------------------------------------------------------------------ */

interface DecodedRgba {
  width: number
  height: number
  data: Uint8ClampedArray
}

async function decodeBufferToRgba(buf: Buffer): Promise<DecodedRgba> {
  const img = await loadImage(buf)
  const c = createCanvas(img.width, img.height)
  const ctx = c.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const d = ctx.getImageData(0, 0, img.width, img.height)
  return {
    width: img.width,
    height: img.height,
    data: new Uint8ClampedArray(d.data),
  }
}

function downscaleDecodedToAnalysisPng(decoded: DecodedRgba, box = ANALYSIS_BOX): {
  pngBuffer: Buffer
  size: [number, number]
} {
  const src = createCanvas(decoded.width, decoded.height)
  const sctx = src.getContext('2d')
  const sd = sctx.createImageData(decoded.width, decoded.height)
  sd.data.set(decoded.data)
  sctx.putImageData(sd, 0, 0)

  const target = analysisSize(decoded.width, decoded.height, box)
  const small = createCanvas(target.width, target.height)
  const smctx = small.getContext('2d')
  smctx.drawImage(src, 0, 0, target.width, target.height)
  return {
    pngBuffer: small.toBuffer('image/png'),
    size: [target.width, target.height],
  }
}

function cropMasterCanvas(master: Canvas, originX: number, originY: number, w: number, h: number): Canvas {
  const mctx = master.getContext('2d')
  const slice = mctx.getImageData(originX, originY, w, h)
  const out = createCanvas(w, h)
  const octx = out.getContext('2d')
  octx.putImageData(slice, 0, 0)
  return out
}

function verifyDirectionalIsolation(
  pairId: string,
  imgA: DecodedRgba,
  imgB: DecodedRgba,
  mask: ManifestSupportMask,
  rois: readonly ManifestRoi[],
  options: {
    chromaOnly: boolean
    neutralGrayChangedPixels: boolean
    extraChecks?: (a: DecodedRgba, b: DecodedRgba) => string[]
  },
): IsolationCheckSummary {
  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    throw new Error(`${pairId}: directional pair dimensions mismatch`)
  }
  const W = imgA.width
  const H = imgA.height
  let inMaskDiffPixels = 0
  let outOfMaskDiffPixels = 0
  let maxLuminanceDrift = 0

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4
      const rA = imgA.data[idx]
      const gA = imgA.data[idx + 1]
      const bA = imgA.data[idx + 2]
      const aA = imgA.data[idx + 3]

      const rB = imgB.data[idx]
      const gB = imgB.data[idx + 1]
      const bB = imgB.data[idx + 2]
      const aB = imgB.data[idx + 3]

      const changed = rA !== rB || gA !== gB || bA !== bB || aA !== aB
      if (!changed) continue

      const inMask = pointInSupportMask(x, y, mask)
      if (inMask) inMaskDiffPixels++
      else outOfMaskDiffPixels++

      const lumDrift = Math.abs(engineLum(rB, gB, bB) - engineLum(rA, gA, bA))
      if (lumDrift > maxLuminanceDrift) maxLuminanceDrift = lumDrift

      if (options.neutralGrayChangedPixels) {
        if (rA !== gA || gA !== bA || rB !== gB || gB !== bB) {
          throw new Error(
            `${pairId}: expected neutral gray R==G==B on changed pixel (${x},${y}), got A=(${rA},${gA},${bA}) B=(${rB},${gB},${bB})`,
          )
        }
      }
    }
  }

  if (inMaskDiffPixels <= 0) {
    throw new Error(`${pairId}: expected nonzero in-mask pixel differences, got 0`)
  }
  if (outOfMaskDiffPixels !== 0) {
    throw new Error(`${pairId}: out-of-mask pixel leak (${outOfMaskDiffPixels} pixels)`)
  }
  if (options.chromaOnly && maxLuminanceDrift > 1.0) {
    throw new Error(
      `${pairId}: chroma-only luminance drift ${maxLuminanceDrift.toFixed(4)} exceeds 1.0 RGB unit`,
    )
  }

  const invariantChecks: string[] = [
    `inMaskDiffPixels=${inMaskDiffPixels}`,
    `outOfMaskDiffPixels=0`,
  ]
  if (options.chromaOnly) {
    invariantChecks.push(`chromaOnlyMaxLumDrift=${maxLuminanceDrift.toFixed(4)}<=1.0`)
  }
  if (options.neutralGrayChangedPixels) {
    invariantChecks.push('changedPixelsNeutralGray_R==G==B')
  }

  for (const frozenId of mask.frozenRoiIds) {
    const roi = rois.find((r) => r.id === frozenId)
    if (!roi) throw new Error(`${pairId}: unknown frozen ROI "${frozenId}"`)
    const [rx, ry, rw, rh] = roi.rectA
    let roiDiffs = 0
    for (let y = ry; y < ry + rh; y++) {
      for (let x = rx; x < rx + rw; x++) {
        const idx = (y * W + x) * 4
        if (
          imgA.data[idx] !== imgB.data[idx] ||
          imgA.data[idx + 1] !== imgB.data[idx + 1] ||
          imgA.data[idx + 2] !== imgB.data[idx + 2] ||
          imgA.data[idx + 3] !== imgB.data[idx + 3]
        ) {
          roiDiffs++
        }
      }
    }
    if (roiDiffs !== 0) {
      throw new Error(`${pairId}: frozen ROI "${frozenId}" changed by ${roiDiffs} pixels`)
    }
    invariantChecks.push(`frozenRoi:${frozenId}=0diff`)
  }

  if (options.extraChecks) {
    invariantChecks.push(...options.extraChecks(imgA, imgB))
  }

  return {
    verified: true,
    inMaskDiffPixels,
    outOfMaskDiffPixels: 0,
    chromaOnly: options.chromaOnly,
    neutralGrayChangedPixels: options.neutralGrayChangedPixels,
    maxLuminanceDrift,
    invariantChecks,
  }
}

function verifyDisjointMapBounds(
  pairId: string,
  rois: readonly ManifestRoi[],
  mapW: number,
  mapH: number,
): string {
  const boxes = rois.map((r) => ({
    id: r.id,
    x0: Math.max(0, Math.floor(r.normA.x * mapW)),
    x1: Math.min(mapW, Math.ceil((r.normA.x + r.normA.w) * mapW)),
    y0: Math.max(0, Math.floor(r.normA.y * mapH)),
    y1: Math.min(mapH, Math.ceil((r.normA.y + r.normA.h) * mapH)),
  }))
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]
    if (a.x1 <= a.x0 || a.y1 <= a.y0) {
      throw new Error(`${pairId}: empty map bounds on ROI "${a.id}"`)
    }
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]
      const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
      const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
      if (overlapX > 0 && overlapY > 0) {
        throw new Error(`${pairId}: map bounds overlap between "${a.id}" and "${b.id}"`)
      }
    }
  }
  return `disjointMapBounds:${rois.length}pills_on_${mapW}x${mapH}`
}

function computeRgbPsnrDb(a: DecodedRgba, b: DecodedRgba): { psnrDb: number; diffPixels: number } {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error('PSNR requires equal dimensions')
  }
  const nPixels = a.width * a.height
  let sse = 0
  let diffPixels = 0
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = a.data[i] - b.data[i]
    const dg = a.data[i + 1] - b.data[i + 1]
    const db = a.data[i + 2] - b.data[i + 2]
    if (dr !== 0 || dg !== 0 || db !== 0) diffPixels++
    sse += dr * dr + dg * dg + db * db
  }
  if (sse <= 0) {
    throw new Error('Expected lossy JPEG-80 round-trip to produce nonzero RGB MSE')
  }
  const mse = sse / (nPixels * 3)
  const psnrDb = 10 * Math.log10((255 * 255) / mse)
  if (!Number.isFinite(psnrDb) || psnrDb < 25 || psnrDb > 60) {
    throw new Error(`Unexpected JPEG-80 PSNR: ${String(psnrDb)} dB`)
  }
  return { psnrDb, diffPixels }
}

function writeAtomic(filePath: string, content: Buffer | string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.${basename(filePath)}.tmp-${process.pid}`)
  try {
    if (typeof content === 'string') writeFileSync(tmp, content, 'utf8')
    else writeFileSync(tmp, content)
    renameSync(tmp, filePath)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort temp cleanup
    }
    throw err
  }
}

/* ------------------------------------------------------------------ *
 * Pair definitions + locked Q4 Option A assertions
 * ------------------------------------------------------------------ */

interface PairRenderOutput {
  bufA: Buffer
  formatA: 'png'
  bufB: Buffer
  formatB: 'png' | 'jpeg'
  jpegQualityB?: number
  extraVerify?: (a: DecodedRgba, b: DecodedRgba) => {
    isolation: IsolationCheckSummary
    transformSpec: TransformSpec | null
  }
}

interface PairBlueprint {
  id: string
  slug: string
  category: PairCategory
  isVerificationPreset: boolean
  presetName: string | null
  theme: PairTheme
  archetype: string
  sizeA: [number, number]
  sizeB: [number, number]
  primaryCtaRoiId: string
  edit: ManifestPair['edit']
  rois: ManifestRoi[]
  supportMask: ManifestSupportMask
  chromaOnly: boolean
  neutralGrayChangedPixels: boolean
  assertions: ManifestAssertion[]
  thresholdNote?: string
  render: () => PairRenderOutput
  extraDirectionalCheck?: (a: DecodedRgba, b: DecodedRgba) => string[]
}

function createBlueprints(): PairBlueprint[] {
  return [
    // TB-01
    {
      id: 'TB-01',
      slug: 'tb-01',
      category: 'directional',
      isVerificationPreset: true,
      presetName: 'Promo Quiet',
      theme: 'light',
      archetype: 'SaaS marketing hero',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'chroma',
        variable: 'promoFillHex',
        beforeValue: '#a853a4',
        afterValue: '#767676',
        description:
          'Promo tile [955,126,360,145] fill chroma muted from #a853a4 to equal-engine-luminance gray #767676; borders, promo type, and Start Free Trial CTA [104,470,264,84] frozen.',
      },
      rois: [
        buildRoi('cta', 'Start Free Trial', 'primary-cta', [104, 470, 264, 84], [1440, 900]),
        buildRoi('promo', 'Annual Launch Promo Tile', 'distractor', [955, 126, 360, 145], [1440, 900]),
      ],
      supportMask: {
        kind: 'rect-fill',
        rects: [[957, 128, 356, 141]],
        excludedInnerRects: [],
        frozenRoiIds: ['cta'],
        description: 'Interior fill of promo tile [955,126,360,145] inside fixed 2px border.',
      },
      chromaOnly: true,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb01_promo_delta_p',
          clause: 'Promo P <= -0.35',
          metric: 'delta_P',
          roiId: 'promo',
          op: '<=',
          threshold: -0.35,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb01_cta_delta_s',
          clause: 'CTA S >= +0.25',
          metric: 'delta_S',
          roiId: 'cta',
          op: '>=',
          threshold: 0.25,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb01_cta_rank_hold',
          clause: 'CTA r no worsen (r_B <= r_A)',
          metric: 'rank_no_worsen',
          roiId: 'cta',
          op: '<=',
          threshold: 0,
          unit: 'rank',
          integerExact: true,
        },
      ],
      render: () => ({
        bufA: drawTb01('#a853a4').toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb01('#767676').toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-02
    {
      id: 'TB-02',
      slug: 'tb-02',
      category: 'directional',
      isVerificationPreset: true,
      presetName: 'Ghost CTA Outline',
      theme: 'dark',
      archetype: 'DevTool hero',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'neutral-luminance',
        variable: 'ctaOutlineGrayHex',
        beforeValue: '#404040',
        afterValue: '#f1f1f1',
        description:
          'Get API Key CTA [112,470,260,88] 14px inset neutral outline luminance raised from #404040 to #f1f1f1 (zero chroma); interior fill, label, and code block [790,180,510,500] frozen.',
      },
      rois: [
        buildRoi('cta', 'Get API Key', 'primary-cta', [112, 470, 260, 88], [1440, 900]),
        buildRoi('code', 'Code Replay Window', 'anchor', [790, 180, 510, 500], [1440, 900]),
      ],
      supportMask: {
        kind: 'inset-stroke-ring',
        rects: [[112, 470, 260, 88]],
        excludedInnerRects: [[126, 484, 232, 60]],
        frozenRoiIds: ['code'],
        description: 'Exact 14px inset stroke ring [112,470,260,88] \\ [126,484,232,60].',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: true,
      assertions: [
        {
          id: 'tb02_cta_delta_s',
          clause: 'CTA S >= +0.50',
          metric: 'delta_S',
          roiId: 'cta',
          op: '>=',
          threshold: 0.5,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb02_cta_delta_fl',
          clause: 'CTA Delta F_L >= +0.01',
          metric: 'delta_F_L',
          roiId: 'cta',
          op: '>=',
          threshold: 0.01,
          unit: 'weighted_score',
          integerExact: false,
        },
        {
          id: 'tb02_code_abs_delta_p',
          clause: 'Code |Delta P| <= 4.0',
          metric: 'abs_delta_P',
          roiId: 'code',
          op: '<=',
          threshold: 4.0,
          unit: 'pp',
          integerExact: false,
        },
      ],
      render: () => ({
        bufA: drawTb02('#404040').toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb02('#f1f1f1').toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-03
    {
      id: 'TB-03',
      slug: 'tb-03',
      category: 'directional',
      isVerificationPreset: true,
      presetName: 'Sticky CTA Breathing Room',
      theme: 'light',
      archetype: 'Mobile e-commerce',
      sizeA: [390, 844],
      sizeB: [390, 844],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'vertical-spacing',
        variable: 'trustIconRowTopY',
        beforeValue: '717',
        afterValue: '701',
        description:
          'Translate 6-icon trust row upward by 16px (y: 717 -> 701) over flat white surface; product [38,140,314,315], discount sticker, and sticky Add to Bag CTA [22,746,346,64] frozen.',
      },
      rois: [
        buildRoi('cta', 'Add to Bag', 'primary-cta', [22, 746, 346, 64], [390, 844]),
        buildRoi('product', 'Product Silhouette Card', 'anchor', [38, 140, 314, 315], [390, 844]),
      ],
      supportMask: {
        kind: 'translated-strip-union',
        rects: [[0, 701, 390, 40]],
        excludedInnerRects: [],
        frozenRoiIds: ['cta', 'product'],
        description: 'Union of old (y=717..740) and new (y=701..724) trust-icon strips [0,701,390,40].',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb03_cta_delta_p',
          clause: 'CTA P >= +0.10',
          metric: 'delta_P',
          roiId: 'cta',
          op: '>=',
          threshold: 0.1,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb03_cta_rank_hold',
          clause: 'CTA r no worsen (r_B <= r_A)',
          metric: 'rank_no_worsen',
          roiId: 'cta',
          op: '<=',
          threshold: 0,
          unit: 'rank',
          integerExact: true,
        },
        {
          id: 'tb03_product_abs_delta_p',
          clause: 'Product |Delta P| <= 2.0',
          metric: 'abs_delta_P',
          roiId: 'product',
          op: '<=',
          threshold: 2.0,
          unit: 'pp',
          integerExact: false,
        },
      ],
      extraDirectionalCheck: (a, b) => {
        for (let dy = 0; dy < 24; dy++) {
          for (let x = 0; x < 390; x++) {
            const idxA = ((717 + dy) * 390 + x) * 4
            const idxB = ((701 + dy) * 390 + x) * 4
            for (let c = 0; c < 4; c++) {
              if (a.data[idxA + c] !== b.data[idxB + c]) {
                throw new Error(`TB-03: rigid 16px shift mismatch at x=${x}, dy=${dy}`)
              }
            }
          }
        }
        for (let y = 701; y < 717; y++) {
          for (let x = 0; x < 390; x++) {
            const idxA = (y * 390 + x) * 4
            if (a.data[idxA] !== 255 || a.data[idxA + 1] !== 255 || a.data[idxA + 2] !== 255) {
              throw new Error(`TB-03: A background strip not flat white at (${x},${y})`)
            }
          }
        }
        for (let y = 725; y < 741; y++) {
          for (let x = 0; x < 390; x++) {
            const idxB = (y * 390 + x) * 4
            if (b.data[idxB] !== 255 || b.data[idxB + 1] !== 255 || b.data[idxB + 2] !== 255) {
              throw new Error(`TB-03: B cleared strip not flat white at (${x},${y})`)
            }
          }
        }
        return ['rigid16pxTranslationResidual=0']
      },
      render: () => ({
        bufA: drawTb03(717).toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb03(701).toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-04
    {
      id: 'TB-04',
      slug: 'tb-04',
      category: 'directional',
      isVerificationPreset: true,
      presetName: 'Chart Muting',
      theme: 'light',
      archetype: '12-widget B2B dashboard',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'chroma',
        variable: 'chartSeriesChromaScale',
        beforeValue: '1.00',
        afterValue: '0.10',
        description:
          'Four chart series strokes inside [500,275,410,240] scaled from 100% to 10% chroma toward each series engine-luminance gray; header and Create Alert CTA [1130,26,220,64] frozen.',
      },
      rois: [
        buildRoi('cta', 'Create Alert', 'primary-cta', [1130, 26, 220, 64], [1440, 900]),
        buildRoi('chart', '4-Series Throughput Chart', 'distractor', [500, 275, 410, 240], [1440, 900]),
      ],
      supportMask: {
        kind: 'rect-fill',
        rects: [[516, 320, 378, 180]],
        excludedInnerRects: [],
        frozenRoiIds: ['cta'],
        description: 'Interior chart plot [516,320,378,180] within widget [500,275,410,240].',
      },
      chromaOnly: true,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb04_chart_delta_p',
          clause: 'Chart P <= -0.20',
          metric: 'delta_P',
          roiId: 'chart',
          op: '<=',
          threshold: -0.2,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb04_cta_delta_s',
          clause: 'CTA S >= +0.25',
          metric: 'delta_S',
          roiId: 'cta',
          op: '>=',
          threshold: 0.25,
          unit: 'pp',
          integerExact: false,
        },
      ],
      render: () => ({
        bufA: drawTb04(1.0).toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb04(0.1).toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-05
    {
      id: 'TB-05',
      slug: 'tb-05',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'image-heavy',
      archetype: 'Lifestyle hero',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'scrim-opacity',
        variable: 'leftScrimAlpha',
        beforeValue: '0.00',
        afterValue: '0.45',
        description:
          'Dark backdrop scrim opacity raised from 0.00 to 0.45 strictly inside left column [56,150,612,530] beneath identical pre-rendered white copy and Shop Collection CTA [100,520,270,84]; vector portrait [930,180,320,380] untouched.',
      },
      rois: [
        buildRoi('cta', 'Shop Collection', 'primary-cta', [100, 520, 270, 84], [1440, 900]),
        buildRoi('portrait', 'Editorial Vector Portrait', 'anchor', [930, 180, 320, 380], [1440, 900]),
      ],
      supportMask: {
        kind: 'rect-fill',
        rects: [[56, 150, 612, 530]],
        excludedInnerRects: [],
        frozenRoiIds: ['portrait'],
        description: 'Left hero scrim region [56,150,612,530] with locked foreground bitmap.',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb05_cta_delta_p',
          clause: 'CTA P >= +0.10',
          metric: 'delta_P',
          roiId: 'cta',
          op: '>=',
          threshold: 0.1,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb05_portrait_abs_delta_p',
          clause: 'Portrait |Delta P| <= 3.0',
          metric: 'abs_delta_P',
          roiId: 'portrait',
          op: '<=',
          threshold: 3.0,
          unit: 'pp',
          integerExact: false,
        },
      ],
      render: () => {
        const fg = createTb05ForegroundLayer(1440, 900)
        return {
          bufA: drawTb05(0.0, fg).toBuffer('image/png'),
          formatA: 'png',
          bufB: drawTb05(0.45, fg).toBuffer('image/png'),
          formatB: 'png',
        }
      },
    },

    // TB-06
    {
      id: 'TB-06',
      slug: 'tb-06',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'dark',
      archetype: 'Mobile fintech checkout',
      sizeA: [390, 844],
      sizeB: [390, 844],
      primaryCtaRoiId: 'pay',
      edit: {
        kind: 'neutral-luminance',
        variable: 'cancelOutlineGrayHex',
        beforeValue: '#dedede',
        afterValue: '#545454',
        description:
          'Secondary Cancel button [26,658,148,68] 6px inset neutral outline dimmed from #dedede to #545454; primary Pay [212,658,148,68] and order total header [28,132,334,84] frozen.',
      },
      rois: [
        buildRoi('pay', 'Pay', 'primary-cta', [212, 658, 148, 68], [390, 844]),
        buildRoi('cancel', 'Cancel', 'secondary-cta', [26, 658, 148, 68], [390, 844]),
        buildRoi('header', 'Order Total Header', 'anchor', [28, 132, 334, 84], [390, 844]),
      ],
      supportMask: {
        kind: 'inset-stroke-ring',
        rects: [[26, 658, 148, 68]],
        excludedInnerRects: [[32, 664, 136, 56]],
        frozenRoiIds: ['pay', 'header'],
        description: 'Cancel 6px inset stroke ring [26,658,148,68] \\ [32,664,136,56].',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: true,
      thresholdNote:
        'Header |Delta P| uses literal <= 2.0 pp from NEON-20261222-CHECKPOINT-04 Q4 Option A ("Header |ΔP|≤2"); CODEX_PASS3_NEON_PACKET.md §4 table listed 2.5 pp.',
      assertions: [
        {
          id: 'tb06_cancel_delta_p',
          clause: 'Cancel P <= -0.20',
          metric: 'delta_P',
          roiId: 'cancel',
          op: '<=',
          threshold: -0.2,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb06_pay_delta_p',
          clause: 'Pay P >= +0.10',
          metric: 'delta_P',
          roiId: 'pay',
          op: '>=',
          threshold: 0.1,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb06_header_abs_delta_p',
          clause: 'Header |Delta P| <= 2.0',
          metric: 'abs_delta_P',
          roiId: 'header',
          op: '<=',
          threshold: 2.0,
          unit: 'pp',
          integerExact: false,
        },
      ],
      render: () => ({
        bufA: drawTb06('#dedede').toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb06('#545454').toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-07
    {
      id: 'TB-07',
      slug: 'tb-07',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'light',
      archetype: '3-column pricing table',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'pro',
      edit: {
        kind: 'neutral-luminance',
        variable: 'proCtaFillGrayHex',
        beforeValue: '#e4e4e4',
        afterValue: '#999999',
        description:
          'Center Pro CTA [610,570,220,76] fill darkened from neutral gray #e4e4e4 to #999999 with dark glyphs fixed; symmetric Left [135,570,220,76] and Right [1085,570,220,76] cards frozen.',
      },
      rois: [
        buildRoi('pro', 'Center Pro Plan CTA', 'primary-cta', [610, 570, 220, 76], [1440, 900]),
        buildRoi('left', 'Left Starter Plan CTA', 'secondary-cta', [135, 570, 220, 76], [1440, 900]),
        buildRoi('right', 'Right Scale Plan CTA', 'secondary-cta', [1085, 570, 220, 76], [1440, 900]),
      ],
      supportMask: {
        kind: 'rect-fill',
        rects: [[610, 570, 220, 76]],
        excludedInnerRects: [],
        frozenRoiIds: ['left', 'right'],
        description: 'Center Pro CTA button fill [610,570,220,76].',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: true,
      assertions: [
        {
          id: 'tb07_pro_delta_p',
          clause: 'Pro P >= +0.20',
          metric: 'delta_P',
          roiId: 'pro',
          op: '>=',
          threshold: 0.2,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb07_pro_over_outer_b',
          clause: 'P_B(Pro) - max(P_B(Left), P_B(Right)) >= +0.20',
          metric: 'pro_margin_over_outer_B',
          roiId: 'pro',
          roiIds: ['left', 'right'],
          op: '>=',
          threshold: 0.2,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb07_outer_symmetry_b',
          clause: '|P_B(Left) - P_B(Right)| <= 1.0',
          metric: 'outer_pair_abs_diff_P_B',
          roiId: null,
          roiIds: ['left', 'right'],
          op: '<=',
          threshold: 1.0,
          unit: 'pp',
          integerExact: false,
        },
      ],
      render: () => ({
        bufA: drawTb07('#e4e4e4').toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb07('#999999').toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-08
    {
      id: 'TB-08',
      slug: 'tb-08',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'light',
      archetype: 'Empty-state workspace',
      sizeA: [1280, 800],
      sizeB: [1280, 800],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'chroma',
        variable: 'sidebarBadgeChromaScale',
        beforeValue: '1.00',
        afterValue: '0.10',
        description:
          'Ten equal-area sidebar status badges inside [0,64,236,700] scaled from 100% to 10% chroma at fixed engine luminance; pale New Project CTA [620,410,222,72] frozen.',
      },
      rois: [
        buildRoi('cta', 'New Project', 'primary-cta', [620, 410, 222, 72], [1280, 800]),
        buildRoi('sidebar', 'Left Navigation Sidebar', 'distractor', [0, 64, 236, 700], [1280, 800]),
      ],
      supportMask: {
        kind: 'multi-rect-union',
        rects: [...TB08_BADGE_RECTS],
        excludedInnerRects: [],
        frozenRoiIds: ['cta'],
        description: '10 equal-area badge boxes [168, 86+i*66, 48, 28] inside sidebar [0,64,236,700].',
      },
      chromaOnly: true,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb08_sidebar_delta_p',
          clause: 'Sidebar P <= -0.40',
          metric: 'delta_P',
          roiId: 'sidebar',
          op: '<=',
          threshold: -0.4,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb08_cta_delta_p',
          clause: 'CTA P >= +0.10',
          metric: 'delta_P',
          roiId: 'cta',
          op: '>=',
          threshold: 0.1,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb08_cta_rank_hold',
          clause: 'CTA r no worsen (r_B <= r_A)',
          metric: 'rank_no_worsen',
          roiId: 'cta',
          op: '<=',
          threshold: 0,
          unit: 'rank',
          integerExact: true,
        },
      ],
      render: () => ({
        bufA: drawTb08(1.0).toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb08(0.1).toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-09
    {
      id: 'TB-09',
      slug: 'tb-09',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'light',
      archetype: 'Mobile editorial feed',
      sizeA: [390, 844],
      sizeB: [390, 844],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'hatch-opacity',
        variable: 'bannerHatchAlpha',
        beforeValue: '0.80',
        afterValue: '0.08',
        description:
          'Inline banner [16,371,358,136] interior diagonal gray hatch stroke alpha reduced from 0.80 to 0.08; banner border, plaque text, headline [16,132,358,124], and Subscribe CTA [239,30,134,52] frozen.',
      },
      rois: [
        buildRoi('cta', 'Subscribe', 'primary-cta', [239, 30, 134, 52], [390, 844]),
        buildRoi('headline', 'Article Headline', 'anchor', [16, 132, 358, 124], [390, 844]),
        buildRoi('banner', 'Inline Hatch Banner', 'distractor', [16, 371, 358, 136], [390, 844]),
      ],
      supportMask: {
        kind: 'rect-fill',
        rects: [[18, 373, 354, 132]],
        excludedInnerRects: [[78, 412, 234, 54]],
        frozenRoiIds: ['cta', 'headline'],
        description:
          'Interior hatch field [18,373,354,132] excluding fixed center label plaque [78,412,234,54].',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb09_banner_delta_p',
          clause: 'Banner P <= -0.50',
          metric: 'delta_P',
          roiId: 'banner',
          op: '<=',
          threshold: -0.5,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb09_cta_delta_p',
          clause: 'CTA P >= +0.10',
          metric: 'delta_P',
          roiId: 'cta',
          op: '>=',
          threshold: 0.1,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb09_headline_rank_hold',
          clause: 'Headline r no worsen (r_B <= r_A)',
          metric: 'rank_no_worsen',
          roiId: 'headline',
          op: '<=',
          threshold: 0,
          unit: 'rank',
          integerExact: true,
        },
      ],
      render: () => ({
        bufA: drawTb09(0.8).toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb09(0.08).toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-10
    {
      id: 'TB-10',
      slug: 'tb-10',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'mixed',
      archetype: 'Upgrade modal over busy app',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'modalCta',
      edit: {
        kind: 'scrim-opacity',
        variable: 'outsideModalScrimAlpha',
        beforeValue: '0.00',
        afterValue: '0.65',
        description:
          'Black backdrop scrim alpha increased from 0.00 to 0.65 outside hard modal mask [452,227,536,442]; modal interior and Upgrade Workspace CTA [590,530,260,76] frozen.',
      },
      rois: [
        buildRoi('modalCta', 'Upgrade Workspace', 'primary-cta', [590, 530, 260, 76], [1440, 900]),
        buildRoi('modal', 'Upgrade Modal Card', 'container', [452, 227, 536, 442], [1440, 900]),
      ],
      supportMask: {
        kind: 'exterior-complement',
        rects: [[0, 0, 1440, 900]],
        excludedInnerRects: [[452, 227, 536, 442]],
        frozenRoiIds: ['modal', 'modalCta'],
        description: 'Exterior complement [0,0,1440,900] \\ [452,227,536,442].',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb10_modal_cta_delta_p',
          clause: 'ModalCTA P >= +0.20',
          metric: 'delta_P',
          roiId: 'modalCta',
          op: '>=',
          threshold: 0.2,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb10_outside_modal_delta_p',
          clause: 'OutsideModal P <= -0.50 (100 - Modal P)',
          metric: 'delta_P',
          roiId: 'outsideModal',
          op: '<=',
          threshold: -0.5,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb10_modal_rank_b_le_2',
          clause: 'Modal r_B <= 2',
          metric: 'rank_B_max',
          roiId: 'modal',
          op: '<=',
          threshold: 2,
          unit: 'rank',
          integerExact: true,
        },
      ],
      render: () => ({
        bufA: drawTb10(0.0).toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb10(0.65).toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-11
    {
      id: 'TB-11',
      slug: 'tb-11',
      category: 'directional',
      isVerificationPreset: false,
      presetName: null,
      theme: 'light',
      archetype: 'Mobile signup form',
      sizeA: [390, 844],
      sizeB: [390, 844],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'chroma',
        variable: 'requiredPillChromaScale',
        beforeValue: '1.00',
        afterValue: '0.00',
        description:
          'Four disjoint Required pill fills scaled from 100% chroma (#e62447) to 0% chroma (#626262) at constant engine luminance; heading [20,82,350,80] and Continue CTA [22,690,346,66] frozen.',
      },
      rois: [
        buildRoi('cta', 'Continue', 'primary-cta', [22, 690, 346, 66], [390, 844]),
        buildRoi('heading', 'Create Workspace Heading', 'anchor', [20, 82, 350, 80], [390, 844]),
        ...TB11_PILL_RECTS.map((rect, idx) =>
          buildRoi(`pill${idx + 1}`, `Required Pill ${idx + 1}`, 'pill', rect, [390, 844]),
        ),
      ],
      supportMask: {
        kind: 'multi-rect-union',
        rects: [...TB11_PILL_RECTS],
        excludedInnerRects: [],
        frozenRoiIds: ['cta', 'heading'],
        description: 'Four disjoint Required pill boxes [274, 192+i*120, 94, 26].',
      },
      chromaOnly: true,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb11_pills_sum_delta_p',
          clause: 'Sum(pill P) <= -0.20 (disjoint map bounds)',
          metric: 'delta_disjoint_pill_sum_P',
          roiId: null,
          roiIds: ['pill1', 'pill2', 'pill3', 'pill4'],
          op: '<=',
          threshold: -0.2,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb11_cta_delta_p',
          clause: 'CTA P >= +0.10',
          metric: 'delta_P',
          roiId: 'cta',
          op: '>=',
          threshold: 0.1,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb11_heading_abs_delta_p',
          clause: 'Heading |Delta P| <= 2.0',
          metric: 'abs_delta_P',
          roiId: 'heading',
          op: '<=',
          threshold: 2.0,
          unit: 'pp',
          integerExact: false,
        },
      ],
      extraDirectionalCheck: () => {
        const mapSize = analysisSize(390, 844, ANALYSIS_BOX)
        const pillRois = TB11_PILL_RECTS.map((rect, idx) =>
          buildRoi(`pill${idx + 1}`, `Required Pill ${idx + 1}`, 'pill', rect, [390, 844]),
        )
        return [verifyDisjointMapBounds('TB-11', pillRois, mapSize.width, mapSize.height)]
      },
      render: () => ({
        bufA: drawTb11(1.0).toBuffer('image/png'),
        formatA: 'png',
        bufB: drawTb11(0.0).toBuffer('image/png'),
        formatB: 'png',
      }),
    },

    // TB-12
    {
      id: 'TB-12',
      slug: 'tb-12',
      category: 'stability',
      isVerificationPreset: false,
      presetName: null,
      theme: 'dark',
      archetype: 'Technical docs',
      sizeA: [1440, 900],
      sizeB: [2880, 1800],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'scale',
        variable: 'renderScaleFactor',
        beforeValue: '1x (1440x900)',
        afterValue: '2x (2880x1800)',
        description:
          'Scale invariance control: identical logical vector command stream rendered at 1x (1440x900) vs 2x (2880x1800) with 2x pixel ROI ([890,82,300,82] -> [1780,164,600,164]).',
      },
      rois: [
        buildRoi(
          'cta',
          'Open in Playground',
          'primary-cta',
          [890, 82, 300, 82],
          [1440, 900],
          [1780, 164, 600, 164],
          [2880, 1800],
        ),
      ],
      supportMask: {
        kind: 'transform-scale-2x',
        rects: [[0, 0, 1440, 900]],
        excludedInnerRects: [],
        frozenRoiIds: [],
        description: 'Uniform 2x retina scale transform from identical draw-command stream.',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb12_cta_abs_delta_s',
          clause: 'CTA |Delta S| <= 1.5',
          metric: 'abs_delta_S',
          roiId: 'cta',
          op: '<=',
          threshold: 1.5,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb12_cta_abs_delta_p',
          clause: 'CTA |Delta P| <= 0.75',
          metric: 'abs_delta_P',
          roiId: 'cta',
          op: '<=',
          threshold: 0.75,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb12_equal_fixation_count',
          clause: 'fixationCount(A) === fixationCount(B)',
          metric: 'equal_fixation_count',
          roiId: null,
          op: '===',
          threshold: 0,
          unit: 'count',
          integerExact: true,
        },
        {
          id: 'tb12_max_fixation_drift_diag',
          clause: 'each fixation drift <= 0.04 diagonal',
          metric: 'max_fixation_drift_diag',
          roiId: null,
          op: '<=',
          threshold: 0.04,
          unit: 'diag_fraction',
          integerExact: false,
        },
      ],
      render: () => {
        const r1 = drawTb12(1)
        const r2 = drawTb12(2)
        if (r1.commandLogSha256 !== r2.commandLogSha256) {
          throw new Error('TB-12: 1x and 2x logical draw-command streams diverged')
        }
        return {
          bufA: r1.canvas.toBuffer('image/png'),
          formatA: 'png',
          bufB: r2.canvas.toBuffer('image/png'),
          formatB: 'png',
          extraVerify: (a, b) => {
            if (a.width * 2 !== b.width || a.height * 2 !== b.height) {
              throw new Error('TB-12: decoded B dimensions are not exact 2x of A')
            }
            return {
              isolation: {
                verified: true,
                inMaskDiffPixels: 0,
                outOfMaskDiffPixels: 0,
                chromaOnly: false,
                neutralGrayChangedPixels: false,
                maxLuminanceDrift: 0,
                invariantChecks: [
                  `drawStreamSha256Parity=${r1.commandLogSha256.slice(0, 16)}`,
                  'exact2xDimensions=1440x900->2880x1800',
                  'normalizedRoiExactParity',
                ],
              },
              transformSpec: {
                kind: 'scale-2x',
                scaleFactor: 2,
                drawStreamSha256: r1.commandLogSha256,
              },
            }
          },
        }
      },
    },

    // TB-13
    {
      id: 'TB-13',
      slug: 'tb-13',
      category: 'stability',
      isVerificationPreset: false,
      presetName: null,
      theme: 'dark',
      archetype: 'Media poster grid',
      sizeA: [1440, 900],
      sizeB: [1440, 900],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'compression',
        variable: 'imageEncoding',
        beforeValue: 'PNG (lossless)',
        afterValue: 'JPEG (quality=80)',
        description:
          'Compression invariance control: identical 1440x900 RGB master encoded as lossless PNG (A) vs JPEG quality 80 (B), decoded via identical loader prior to 256-box working PNG conversion.',
      },
      rois: [
        buildRoi('cta', 'Play Episode', 'primary-cta', [106, 211, 264, 80], [1440, 900]),
      ],
      supportMask: {
        kind: 'transform-jpeg-80',
        rects: [[0, 0, 1440, 900]],
        excludedInnerRects: [],
        frozenRoiIds: [],
        description: 'Whole-frame PNG lossless vs JPEG quality=80 re-encode from single master.',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb13_cta_abs_delta_s',
          clause: 'CTA |Delta S| <= 1.0',
          metric: 'abs_delta_S',
          roiId: 'cta',
          op: '<=',
          threshold: 1.0,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb13_cta_abs_delta_p',
          clause: 'CTA |Delta P| <= 0.75',
          metric: 'abs_delta_P',
          roiId: 'cta',
          op: '<=',
          threshold: 0.75,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb13_heatmap_cosine',
          clause: 'cosine(map_A, map_B) >= 0.98',
          metric: 'heatmap_cosine',
          roiId: null,
          op: '>=',
          threshold: 0.98,
          unit: 'cosine',
          integerExact: false,
        },
        {
          id: 'tb13_cta_abs_delta_rank',
          clause: '|r_B(CTA) - r_A(CTA)| <= 1',
          metric: 'abs_delta_rank',
          roiId: 'cta',
          op: '<=',
          threshold: 1,
          unit: 'rank',
          integerExact: true,
        },
      ],
      render: () => {
        const master = drawTb13Master()
        const masterRgba = master.getContext('2d').getImageData(0, 0, 1440, 900).data
        const pngBuf = master.toBuffer('image/png')
        const jpgBuf = master.toBuffer('image/jpeg', 80)
        return {
          bufA: pngBuf,
          formatA: 'png',
          bufB: jpgBuf,
          formatB: 'jpeg',
          jpegQualityB: 80,
          extraVerify: (a, b) => {
            for (let i = 0; i < masterRgba.length; i++) {
              if (a.data[i] !== masterRgba[i]) {
                throw new Error('TB-13: decoded PNG Side A diverged from master RGBA')
              }
            }
            const { psnrDb, diffPixels } = computeRgbPsnrDb(a, b)
            return {
              isolation: {
                verified: true,
                inMaskDiffPixels: diffPixels,
                outOfMaskDiffPixels: 0,
                chromaOnly: false,
                neutralGrayChangedPixels: false,
                maxLuminanceDrift: 0,
                invariantChecks: [
                  'masterToPngLosslessDiff=0',
                  `jpeg80DecodedDiffPixels=${diffPixels}>0`,
                  `diagnosticPsnrDb=${psnrDb.toFixed(2)}`,
                ],
              },
              transformSpec: {
                kind: 'jpeg-reencode',
                quality: 80,
                diagnosticPsnrDb: Number(psnrDb.toFixed(4)),
                decodedDiffPixels: diffPixels,
              },
            }
          },
        }
      },
    },

    // TB-14
    {
      id: 'TB-14',
      slug: 'tb-14',
      category: 'stability',
      isVerificationPreset: false,
      presetName: null,
      theme: 'light',
      archetype: 'Mobile map discovery',
      sizeA: [390, 844],
      sizeB: [390, 844],
      primaryCtaRoiId: 'cta',
      edit: {
        kind: 'crop',
        variable: 'cropOriginY',
        beforeValue: '0 (390x844 from 390x856)',
        afterValue: '12 (390x844 from 390x856)',
        description:
          'Framing invariance control: 12px vertical crop shift from one 390x856 master without repaint or resize; Search This Area CTA translated -12px ([58,709,274,70] -> [58,697,274,70]).',
      },
      rois: [
        buildRoi(
          'cta',
          'Search This Area',
          'primary-cta',
          [58, 709, 274, 70],
          [390, 844],
          [58, 697, 274, 70],
          [390, 844],
        ),
      ],
      supportMask: {
        kind: 'transform-crop-12px',
        rects: [[0, 0, 390, 844]],
        excludedInnerRects: [],
        frozenRoiIds: [],
        description:
          'Shared 390x832 overlap A[0..390, 12..844) === B[0..390, 0..832) from single 390x856 master.',
      },
      chromaOnly: false,
      neutralGrayChangedPixels: false,
      assertions: [
        {
          id: 'tb14_cta_abs_delta_s',
          clause: 'CTA |Delta S| <= 2.0',
          metric: 'abs_delta_S',
          roiId: 'cta',
          op: '<=',
          threshold: 2.0,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb14_cta_abs_delta_p',
          clause: 'CTA |Delta P| <= 1.0',
          metric: 'abs_delta_P',
          roiId: 'cta',
          op: '<=',
          threshold: 1.0,
          unit: 'pp',
          integerExact: false,
        },
        {
          id: 'tb14_cta_abs_delta_rank',
          clause: '|r_B(CTA) - r_A(CTA)| <= 1',
          metric: 'abs_delta_rank',
          roiId: 'cta',
          op: '<=',
          threshold: 1,
          unit: 'rank',
          integerExact: true,
        },
        {
          id: 'tb14_aligned_overlap_cosine',
          clause: 'aligned shared overlap cosine >= 0.95',
          metric: 'aligned_overlap_cosine',
          roiId: null,
          op: '>=',
          threshold: 0.95,
          unit: 'cosine',
          integerExact: false,
        },
      ],
      render: () => {
        const master = drawTb14Master()
        const cropA = cropMasterCanvas(master, 0, 0, 390, 844)
        const cropB = cropMasterCanvas(master, 0, 12, 390, 844)
        return {
          bufA: cropA.toBuffer('image/png'),
          formatA: 'png',
          bufB: cropB.toBuffer('image/png'),
          formatB: 'png',
          extraVerify: (a, b) => {
            let overlapDiffs = 0
            const rowBytes = 390 * 4
            for (let y = 0; y < 832; y++) {
              const offA = (y + 12) * rowBytes
              const offB = y * rowBytes
              for (let i = 0; i < rowBytes; i++) {
                if (a.data[offA + i] !== b.data[offB + i]) overlapDiffs++
              }
            }
            if (overlapDiffs !== 0) {
              throw new Error(`TB-14: shared 390x832 crop overlap had ${overlapDiffs} byte diffs`)
            }
            return {
              isolation: {
                verified: true,
                inMaskDiffPixels: 0,
                outOfMaskDiffPixels: 0,
                chromaOnly: false,
                neutralGrayChangedPixels: false,
                maxLuminanceDrift: 0,
                invariantChecks: ['sharedOverlap390x832ByteDiff=0'],
              },
              transformSpec: {
                kind: 'vertical-crop',
                masterSize: [390, 856],
                cropOriginA: [0, 0],
                cropOriginB: [0, 12],
                shiftOriginalPx: [0, 12],
                overlapSize: [390, 832],
              },
            }
          },
        }
      },
    },
  ]
}

/* ------------------------------------------------------------------ *
 * Generation and independent --verify-only checker
 * ------------------------------------------------------------------ */

export async function generateTrackBFixtures(outDir: string): Promise<TrackBManifest> {
  const screensDir = join(outDir, 'screens')
  const analysisDir = join(outDir, 'analysis')
  mkdirSync(screensDir, { recursive: true })
  mkdirSync(analysisDir, { recursive: true })

  const blueprints = createBlueprints()
  const pairs: ManifestPair[] = []

  // Process sequentially one pair at a time to keep VM memory usage low
  for (const bp of blueprints) {
    const rendered = bp.render()
    const extB = rendered.formatB === 'jpeg' ? 'jpg' : 'png'
    const screenRelA = `screens/${bp.slug}-a.png`
    const screenRelB = `screens/${bp.slug}-b.${extB}`
    const analysisRelA = `analysis/${bp.slug}-a.png`
    const analysisRelB = `analysis/${bp.slug}-b.png`

    const decodedA = await decodeBufferToRgba(rendered.bufA)
    const decodedB = await decodeBufferToRgba(rendered.bufB)

    if (decodedA.width !== bp.sizeA[0] || decodedA.height !== bp.sizeA[1]) {
      throw new Error(`${bp.id}: unexpected decoded Side A size ${decodedA.width}x${decodedA.height}`)
    }
    if (decodedB.width !== bp.sizeB[0] || decodedB.height !== bp.sizeB[1]) {
      throw new Error(`${bp.id}: unexpected decoded Side B size ${decodedB.width}x${decodedB.height}`)
    }

    let isolation: IsolationCheckSummary
    let transformSpec: TransformSpec | null = null
    if (rendered.extraVerify) {
      const res = rendered.extraVerify(decodedA, decodedB)
      isolation = res.isolation
      transformSpec = res.transformSpec
    } else {
      isolation = verifyDirectionalIsolation(bp.id, decodedA, decodedB, bp.supportMask, bp.rois, {
        chromaOnly: bp.chromaOnly,
        neutralGrayChangedPixels: bp.neutralGrayChangedPixels,
        extraChecks: bp.extraDirectionalCheck,
      })
    }

    const workA = downscaleDecodedToAnalysisPng(decodedA, ANALYSIS_BOX)
    const workB = downscaleDecodedToAnalysisPng(decodedB, ANALYSIS_BOX)

    writeAtomic(join(outDir, screenRelA), rendered.bufA)
    writeAtomic(join(outDir, screenRelB), rendered.bufB)
    writeAtomic(join(outDir, analysisRelA), workA.pngBuffer)
    writeAtomic(join(outDir, analysisRelB), workB.pngBuffer)

    const sideA: ManifestSideAsset = {
      assetId: `${bp.slug}-a`,
      screenPath: screenRelA,
      screenFormat: 'png',
      screenSha256: sha256Hex(rendered.bufA),
      analysisPath: analysisRelA,
      analysisSha256: sha256Hex(workA.pngBuffer),
      originalSize: bp.sizeA,
      analysisSize: workA.size,
      primaryCtaRoiId: bp.primaryCtaRoiId,
    }

    const sideB: ManifestSideAsset = {
      assetId: `${bp.slug}-b`,
      screenPath: screenRelB,
      screenFormat: rendered.formatB,
      ...(rendered.jpegQualityB !== undefined ? { jpegQuality: rendered.jpegQualityB } : {}),
      screenSha256: sha256Hex(rendered.bufB),
      analysisPath: analysisRelB,
      analysisSha256: sha256Hex(workB.pngBuffer),
      originalSize: bp.sizeB,
      analysisSize: workB.size,
      primaryCtaRoiId: bp.primaryCtaRoiId,
    }

    pairs.push({
      id: bp.id,
      slug: bp.slug,
      category: bp.category,
      isVerificationPreset: bp.isVerificationPreset,
      presetName: bp.presetName,
      theme: bp.theme,
      archetype: bp.archetype,
      edit: bp.edit,
      sideA,
      sideB,
      rois: bp.rois,
      supportMask: bp.supportMask,
      transformSpec,
      isolationCheck: isolation,
      assertions: bp.assertions,
      ...(bp.thresholdNote !== undefined ? { thresholdNote: bp.thresholdNote } : {}),
    })
  }

  const manifest: TrackBManifest = {
    schemaVersion: TRACK_B_SCHEMA_VERSION,
    track: 'B',
    decisionPacketId: 'NEON-20261222-CHECKPOINT-04',
    decisionRuleOption: 'A',
    analysisBoxPx: ANALYSIS_BOX,
    floatTolerance: ASSERTION_FLOAT_EPSILON,
    pairCount: pairs.length,
    directionalCount: pairs.filter((p) => p.category === 'directional').length,
    stabilityCount: pairs.filter((p) => p.category === 'stability').length,
    verificationPresetCount: pairs.filter((p) => p.isVerificationPreset).length,
    notes: [
      'Track B synthetic perturbation and invariance suite; contains zero human click or eye-tracking ground truth.',
      'All assertions implement the literal rows locked in NEON-20261222-CHECKPOINT-04 Q4 Option A (including TB-06 Header |Delta P| <= 2.0 pp).',
      'Signed deltas are B minus A; integer rank comparisons are exact (4 denotes unranked outside Top-3, and 4 -> 4 satisfies no-worsen).',
    ],
    pairs,
  }

  writeAtomic(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  await verifyTrackBFixturesFromDisk(outDir)
  return manifest
}

export async function verifyTrackBFixturesFromDisk(outDir: string): Promise<void> {
  const manifestPath = join(outDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing Track B manifest at ${manifestPath}`)
  }
  const rawText = readFileSync(manifestPath, 'utf8')
  if (!rawText.endsWith('\n') || rawText.endsWith('\n\n')) {
    throw new Error('Track B manifest.json must end with a single trailing LF')
  }
  const manifest = JSON.parse(rawText) as TrackBManifest
  if (!Array.isArray(manifest.pairs) || manifest.pairs.length !== 14) {
    throw new Error(`Expected 14 pairs in manifest, got ${String(manifest.pairs?.length)}`)
  }

  const blueprints = new Map(createBlueprints().map((bp) => [bp.id, bp]))
  const seenIds = new Set<string>()
  const seenAssetIds = new Set<string>()

  for (const pair of manifest.pairs) {
    if (seenIds.has(pair.id)) throw new Error(`Duplicate pair id "${pair.id}"`)
    seenIds.add(pair.id)
    const bp = blueprints.get(pair.id)
    if (!bp) throw new Error(`Unknown pair id "${pair.id}" in manifest`)

    for (const side of [pair.sideA, pair.sideB]) {
      if (seenAssetIds.has(side.assetId)) {
        throw new Error(`Duplicate assetId "${side.assetId}"`)
      }
      seenAssetIds.add(side.assetId)
      const screenFull = join(outDir, side.screenPath)
      const analysisFull = join(outDir, side.analysisPath)
      if (!existsSync(screenFull)) throw new Error(`Missing screen file ${side.screenPath}`)
      if (!existsSync(analysisFull)) throw new Error(`Missing analysis file ${side.analysisPath}`)

      const screenBuf = readFileSync(screenFull)
      const analysisBuf = readFileSync(analysisFull)
      if (sha256Hex(screenBuf) !== side.screenSha256) {
        throw new Error(`${pair.id}: screen SHA-256 mismatch on ${side.screenPath}`)
      }
      if (sha256Hex(analysisBuf) !== side.analysisSha256) {
        throw new Error(`${pair.id}: analysis SHA-256 mismatch on ${side.analysisPath}`)
      }

      const decodedScreen = await decodeBufferToRgba(screenBuf)
      if (
        decodedScreen.width !== side.originalSize[0] ||
        decodedScreen.height !== side.originalSize[1]
      ) {
        throw new Error(`${pair.id}: originalSize mismatch on ${side.screenPath}`)
      }

      const expectedWork = downscaleDecodedToAnalysisPng(decodedScreen, manifest.analysisBoxPx)
      if (sha256Hex(expectedWork.pngBuffer) !== side.analysisSha256) {
        throw new Error(
          `${pair.id}: working PNG ${side.analysisPath} does not match deterministic 256-box downscale of ${side.screenPath}`,
        )
      }

      const decodedWork = await decodeBufferToRgba(analysisBuf)
      if (decodedWork.width !== side.analysisSize[0] || decodedWork.height !== side.analysisSize[1]) {
        throw new Error(`${pair.id}: analysisSize mismatch on ${side.analysisPath}`)
      }
    }

    const decodedA = await decodeBufferToRgba(readFileSync(join(outDir, pair.sideA.screenPath)))
    const decodedB = await decodeBufferToRgba(readFileSync(join(outDir, pair.sideB.screenPath)))

    if (pair.category === 'directional') {
      const check = verifyDirectionalIsolation(
        pair.id,
        decodedA,
        decodedB,
        pair.supportMask,
        pair.rois,
        {
          chromaOnly: pair.isolationCheck.chromaOnly,
          neutralGrayChangedPixels: pair.isolationCheck.neutralGrayChangedPixels,
          extraChecks: bp.extraDirectionalCheck,
        },
      )
      if (
        check.inMaskDiffPixels !== pair.isolationCheck.inMaskDiffPixels ||
        check.outOfMaskDiffPixels !== 0
      ) {
        throw new Error(`${pair.id}: directional isolation count mismatch on disk re-check`)
      }
    } else if (pair.id === 'TB-12') {
      if (decodedA.width * 2 !== decodedB.width || decodedA.height * 2 !== decodedB.height) {
        throw new Error('TB-12: 2x dimension check failed')
      }
      for (const r of pair.rois) {
        if (
          Math.abs(r.normA.x - r.normB.x) > 1e-12 ||
          Math.abs(r.normA.y - r.normB.y) > 1e-12 ||
          Math.abs(r.normA.w - r.normB.w) > 1e-12 ||
          Math.abs(r.normA.h - r.normB.h) > 1e-12
        ) {
          throw new Error(`TB-12: normalized ROI parity failed for "${r.id}"`)
        }
      }
    } else if (pair.id === 'TB-13') {
      computeRgbPsnrDb(decodedA, decodedB)
    } else if (pair.id === 'TB-14') {
      const rowBytes = 390 * 4
      for (let y = 0; y < 832; y++) {
        const offA = (y + 12) * rowBytes
        const offB = y * rowBytes
        for (let i = 0; i < rowBytes; i++) {
          if (decodedA.data[offA + i] !== decodedB.data[offB + i]) {
            throw new Error('TB-14: disk re-check found shared crop overlap byte mismatch')
          }
        }
      }
    }
  }
}

function parseArgs(argv: readonly string[]): { outDir: string; verifyOnly: boolean } {
  let outDirArg: string | null = null
  let verifyOnly = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--verify-only') {
      verifyOnly = true
    } else if (arg === '--out-dir') {
      if (outDirArg !== null) throw new Error('Duplicate --out-dir option')
      const next = argv[i + 1]
      if (!next || next.trim().length === 0) throw new Error('Missing path after --out-dir')
      outDirArg = next
      i++
    } else if (arg.startsWith('--out-dir=')) {
      if (outDirArg !== null) throw new Error('Duplicate --out-dir option')
      const val = arg.slice('--out-dir='.length)
      if (val.trim().length === 0) throw new Error('Empty path in --out-dir=<dir>')
      outDirArg = val
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  const outDir =
    outDirArg !== null ? resolve(process.cwd(), outDirArg) : fileURLToPath(DEFAULT_OUT_DIR_URL)
  return { outDir, verifyOnly }
}

async function main(): Promise<void> {
  const { outDir, verifyOnly } = parseArgs(process.argv.slice(2))
  if (verifyOnly) {
    await verifyTrackBFixturesFromDisk(outDir)
    console.log('[generate-track-b] Verified 14 Track B pairs and 28 canonical working PNGs.')
    return
  }
  await generateTrackBFixtures(outDir)
  console.log('[generate-track-b] Generated and verified 14 Track B pairs (28 canonical working PNGs).')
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
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`generate-track-b error: ${msg}`)
    process.exit(1)
  })
}
