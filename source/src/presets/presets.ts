/**
 * Built-in preset screens for BlinkLab.
 *
 * The presets are drawn with plain Canvas 2D calls (no external assets, no
 * network). The drawing code only touches the 2D context, so the exact same
 * code can run in the browser and in the Node measurement script.
 *
 * Each preset ships with an initial Goal CTA rectangle in pixel space; the
 * normalised rectangle handed to the saliency engine is derived from it.
 */

export interface Ctx2D {
  fillStyle: unknown
  strokeStyle: unknown
  lineWidth: number
  font: string
  textAlign: string
  textBaseline: string
  globalAlpha: number
  lineJoin: string
  lineCap: string
  shadowColor: string
  shadowBlur: number
  fillRect(x: number, y: number, w: number, h: number): void
  clearRect(x: number, y: number, w: number, h: number): void
  strokeRect(x: number, y: number, w: number, h: number): void
  fillText(t: string, x: number, y: number, maxWidth?: number): void
  strokeText(t: string, x: number, y: number): void
  beginPath(): void
  closePath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  arc(x: number, y: number, r: number, a1: number, a2: number): void
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void
  rect(x: number, y: number, w: number, h: number): void
  fill(): void
  stroke(): void
  clip(): void
  save(): void
  restore(): void
  translate(x: number, y: number): void
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): unknown
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): unknown
  measureText(t: string): { width: number }
}

export interface Preset {
  id: string
  name: string
  /** short note describing the screen */
  caption: string
  width: number
  height: number
  /** goal CTA rectangle in pixel space of the preset canvas */
  ctaPx: { x: number; y: number; w: number; h: number }
  /** the most likely attention sink of the screen, in pixel space */
  distractorPx: { x: number; y: number; w: number; h: number }
  /** human readable name of the CTA */
  ctaLabel: string
}

export const PRESETS: Preset[] = [
  {
    id: 'saas-landing',
    name: 'SaaS landing page',
    caption: 'Marketing site with a hero illustration and a small nav CTA',
    width: 1280,
    height: 800,
    ctaPx: { x: 1038, y: 18, w: 142, h: 34 },
    distractorPx: { x: 660, y: 120, w: 560, h: 420 },
    ctaLabel: 'Start free trial (nav)',
  },
  {
    id: 'hackathon-page',
    name: 'Hackathon project page',
    caption: 'Devpost style project page with a colourful prize banner',
    width: 1280,
    height: 800,
    ctaPx: { x: 72, y: 470, w: 196, h: 46 },
    distractorPx: { x: 864, y: 96, w: 320, h: 204 },
    ctaLabel: 'Submit project',
  },
  {
    id: 'mobile-signup',
    name: 'Mobile signup screen',
    caption: 'Phone sized signup form with a decorative gradient blob',
    width: 390,
    height: 780,
    ctaPx: { x: 32, y: 474, w: 326, h: 50 },
    distractorPx: { x: 150, y: 20, w: 240, h: 240 },
    ctaLabel: 'Create account',
  },
  {
    id: 'pitch-slide',
    name: 'Pitch slide',
    caption: 'Dark investor slide with a large chart on the right',
    width: 1280,
    height: 720,
    ctaPx: { x: 80, y: 604, w: 188, h: 48 },
    distractorPx: { x: 800, y: 130, w: 400, h: 350 },
    ctaLabel: 'Join the beta',
  },
]

export function getPreset(id: string): Preset {
  const found = PRESETS.find((p) => p.id === id)
  return found ?? PRESETS[0]
}

/** Normalised (0..1) version of the preset CTA rectangle. */
export function presetCtaRect(p: Preset): { x: number; y: number; w: number; h: number } {
  return {
    x: p.ctaPx.x / p.width,
    y: p.ctaPx.y / p.height,
    w: p.ctaPx.w / p.width,
    h: p.ctaPx.h / p.height,
  }
}

/* ------------------------------------------------------------------ *
 * Drawing helpers
 * ------------------------------------------------------------------ */

const FONT = "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"

function font(size: number, weight = 400): string {
  return weight + ' ' + size + 'px ' + FONT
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

function fillRound(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number, color: string): void {
  roundRect(ctx, x, y, w, h, r)
  ctx.fillStyle = color
  ctx.fill()
}

function button(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  bg: string,
  fg: string,
  size = 15,
): void {
  fillRound(ctx, x, y, w, h, h / 2, bg)
  ctx.fillStyle = fg
  ctx.font = font(size, 600)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + w / 2, y + h / 2 + 1)
}

function chip(ctx: Ctx2D, x: number, y: number, w: number, h: number, label: string, bg: string, fg: string): void {
  fillRound(ctx, x, y, w, h, h / 2, bg)
  ctx.fillStyle = fg
  ctx.font = font(12, 600)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + w / 2, y + h / 2)
}

function wrapText(
  ctx: Ctx2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 99,
): number {
  const words = text.split(' ')
  let line = ''
  let lines = 0
  for (let i = 0; i < words.length; i++) {
    const test = line ? line + ' ' + words[i] : words[i]
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y)
      line = words[i]
      y += lineHeight
      lines++
      if (lines >= maxLines) return y
    } else {
      line = test
    }
  }
  if (line) {
    ctx.fillText(line, x, y)
    y += lineHeight
  }
  return y
}

/* ------------------------------------------------------------------ *
 * Preset A - SaaS landing page
 * ------------------------------------------------------------------ */

function drawSaasLanding(ctx: Ctx2D, W: number, H: number, predict: boolean): void {
  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(0, 0, W, H)

  // nav bar
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, 68)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(0, 67, W, 1)

  fillRound(ctx, 72, 24, 26, 26, 8, '#2563eb')
  ctx.fillStyle = '#ffffff'
  ctx.font = font(15, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('N', 85, 38)
  ctx.fillStyle = '#0f172a'
  ctx.font = font(18, 700)
  ctx.textAlign = 'left'
  ctx.fillText('Nimbus', 108, 38)

  ctx.fillStyle = '#475569'
  ctx.font = font(15, 500)
  const links = ['Product', 'Solutions', 'Docs', 'Pricing']
  let lx = 230
  for (const l of links) {
    ctx.fillText(l, lx, 38)
    lx += ctx.measureText(l).width + 34
  }

  ctx.fillStyle = '#334155'
  ctx.font = font(15, 500)
  ctx.textAlign = 'right'
  ctx.fillText('Sign in', 1020, 38)
  button(ctx, 1038, 18, 142, 34, 'Start free trial', '#2563eb', '#ffffff', 14)

  // hero copy
  ctx.textAlign = 'left'
  ctx.fillStyle = '#0f172a'
  ctx.font = font(predict ? 38 : 52, 800)
  const headline = 'Ship dashboards in minutes,'
  if (predict) ctx.fillText(headline, 72, 190, 564)
  else ctx.fillText(headline, 72, 190)
  ctx.fillText('not sprints.', 72, 250)
  ctx.fillStyle = '#475569'
  ctx.font = font(19, 400)
  wrapText(
    ctx,
    'Nimbus connects your product data, models churn and ships a live dashboard to every team in one afternoon.',
    72,
    300,
    520,
    28,
  )

  button(ctx, 72, 386, 168, 46, 'Start free trial', '#2563eb', '#ffffff', 16)
  button(ctx, 256, 386, 140, 46, 'Book a demo', '#e2e8f0', '#0f172a', 16)

  if (predict) ctx.textAlign = 'left'
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 500)
  ctx.fillText('No credit card required  -  SOC2 ready  -  4.9/5 on G2', 72, 470)

  // trust row
  const logos = ['ARCADE', 'LUMEN', 'NORTHWIND', 'QUANTA', 'HELIO']
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(16, 700)
  let logoX = 72
  for (const l of logos) {
    ctx.fillText(l, logoX, 560)
    logoX += ctx.measureText(l).width + 46
  }
  ctx.font = font(13, 500)
  ctx.fillStyle = '#94a3b8'
  ctx.fillText('Trusted by 4,000+ data teams', 72, 530)

  // big decorative hero illustration (the attention thief)
  const gx = 660
  const gy = 120
  const gw = 560
  const gh = 420
  ctx.save()
  roundRect(ctx, gx, gy, gw, gh, 24)
  ctx.clip()
  const grad = ctx.createLinearGradient(gx, gy, gx + gw, gy + gh) as unknown as {
    addColorStop(a: number, b: string): void
  }
  grad.addColorStop(0, '#1d4ed8')
  grad.addColorStop(0.55, '#7c3aed')
  grad.addColorStop(1, '#ec4899')
  ctx.fillStyle = grad
  ctx.fillRect(gx, gy, gw, gh)
  // fake chart
  ctx.fillStyle = 'rgba(255,255,255,0.22)'
  const bars = [90, 150, 120, 210, 170, 250]
  for (let i = 0; i < bars.length; i++) {
    ctx.fillRect(gx + 46 + i * 84, gy + gh - 70 - bars[i], 44, bars[i])
  }
  ctx.fillStyle = 'rgba(255,255,255,0.9)'
  ctx.font = font(22, 700)
  ctx.fillText('+38% retention', gx + 40, gy + 62)
  ctx.restore()
  roundRect(ctx, gx, gy, gw, gh, 24)
  ctx.strokeStyle = 'rgba(15,23,42,0.12)'
  ctx.lineWidth = 2
  ctx.stroke()

  // feature cards
  const features = [
    ['Live metrics', 'Streaming warehouse sync, no nightly jobs.'],
    ['Forecasting', 'Cohort models that update themselves.'],
    ['Alerts', 'Slack and email when a metric breaks.'],
  ]
  for (let i = 0; i < features.length; i++) {
    const x = 72 + i * 390
    const y = 600
    fillRound(ctx, x, y, 350, 130, 16, '#ffffff')
    ctx.strokeStyle = '#e2e8f0'
    ctx.lineWidth = 1
    roundRect(ctx, x, y, 350, 130, 16)
    ctx.stroke()
    fillRound(ctx, x + 24, y + 26, 34, 34, 10, '#dbeafe')
    ctx.fillStyle = '#2563eb'
    ctx.font = font(16, 700)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(i + 1), x + 41, y + 44)
    ctx.textAlign = 'left'
    ctx.fillStyle = '#0f172a'
    ctx.font = font(18, 700)
    ctx.fillText(features[i][0], x + 72, y + 44)
    ctx.fillStyle = '#64748b'
    ctx.font = font(14, 400)
    wrapText(ctx, features[i][1], x + 24, y + 86, 300, 20)
  }
}

/* ------------------------------------------------------------------ *
 * Preset B - Hackathon project page
 * ------------------------------------------------------------------ */

function drawHackathonPage(ctx: Ctx2D, W: number, H: number, predict: boolean): void {
  ctx.fillStyle = '#eef1f6'
  ctx.fillRect(0, 0, W, H)

  // browser chrome
  ctx.fillStyle = '#d7dce5'
  ctx.fillRect(0, 0, W, 44)
  const dots = ['#ff5f57', '#febc2e', '#28c840']
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = dots[i]
    ctx.beginPath()
    ctx.arc(26 + i * 20, 22, 6, 0, Math.PI * 2)
    ctx.fill()
  }
  fillRound(ctx, 110, 9, 520, 26, 13, '#f4f6fa')
  ctx.fillStyle = '#64748b'
  ctx.font = font(13, 500)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText('devpost.com/projects/blinklab-attention-heatmaps', 126, 22)

  // page body
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 44, W, H - 44)

  // left column
  ctx.fillStyle = '#111827'
  ctx.font = font(38, 800)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  wrapText(ctx, 'BlinkLab - Attention Heatmaps for Landing Pages', 72, 130, 660, 46, 2)

  ctx.fillStyle = '#6b7280'
  ctx.font = font(16, 400)
  wrapText(
    ctx,
    'Paste a screenshot, get a predicted first-five-seconds attention map in under 150ms, then dim the distractions and watch your CTA share jump. Everything runs in the browser.',
    72,
    234,
    640,
    26,
    3,
  )

  const tags = ['devtools', 'design', 'web', 'productivity']
  let tx = 72
  for (const t of tags) {
    const w = 26 + t.length * 8
    chip(ctx, tx, 316, w, 28, t, '#e0e7ff', '#3730a3')
    tx += w + 10
  }

  // screenshot thumbnails
  for (let i = 0; i < 3; i++) {
    const x = 72 + i * 224
    const y = 372
    fillRound(ctx, x, y, 204, 128, 10, '#f1f5f9')
    ctx.strokeStyle = '#cbd5e1'
    ctx.lineWidth = 1
    roundRect(ctx, x, y, 204, 128, 10)
    ctx.stroke()
    ctx.fillStyle = '#cbd5e1'
    ctx.fillRect(x + 16, y + 20, 110, 9)
    ctx.fillRect(x + 16, y + 40, 170, 7)
    ctx.fillRect(x + 16, y + 56, 140, 7)
    ctx.fillStyle = i === 1 ? '#fbbf24' : '#93c5fd'
    ctx.fillRect(x + 16, y + 86, 60, 22)
  }

  button(ctx, 72, 470, 196, 46, 'Submit project', '#22c55e', '#052e16', 16)
  button(ctx, 284, 470, 150, 46, 'Live demo', '#e5e7eb', '#111827', 16)

  if (predict) ctx.textAlign = 'left'
  ctx.fillStyle = '#6b7280'
  ctx.font = font(14, 500)
  ctx.fillText('128 teams  -  24 hours left  -  Open Source', 72, 556)
  ctx.fillText('Built by a solo hacker with zero backend.', 72, 580)

  // right sidebar
  const sx = 840
  const sw = 368
  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(sx, 44, sw, H - 44)
  ctx.fillStyle = '#e2e8f0'
  ctx.fillRect(sx, 44, 1, H - 44)

  // colourful prize banner: the distraction
  const bg = ctx.createLinearGradient(sx + 24, 96, sx + sw - 24, 300) as unknown as {
    addColorStop(a: number, b: string): void
  }
  bg.addColorStop(0, '#f59e0b')
  bg.addColorStop(0.5, '#ec4899')
  bg.addColorStop(1, '#8b5cf6')
  ctx.fillStyle = bg
  roundRect(ctx, sx + 24, 96, sw - 48, 204, 18)
  ctx.fill()
  ctx.fillStyle = 'rgba(255,255,255,0.95)'
  ctx.font = font(15, 700)
  ctx.textAlign = 'center'
  ctx.fillText('SILICON VALLEY', sx + sw / 2, 140)
  ctx.font = font(46, 800)
  ctx.fillText('$500', sx + sw / 2, 196)
  ctx.font = font(16, 500)
  ctx.fillText('First place prize, announced', sx + sw / 2, 228)
  ctx.fillText('live at the demo night', sx + sw / 2, 252)
  ctx.font = font(13, 600)
  ctx.fillText('Top 10 teams invited to the finals', sx + sw / 2, 282)

  ctx.textAlign = 'left'
  ctx.fillStyle = '#0f172a'
  ctx.font = font(18, 700)
  ctx.fillText('About the project', sx + 24, 348)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 400)
  wrapText(
    ctx,
    'Most teams guess where people look. BlinkLab predicts it with a saliency model that runs entirely on your CPU, then lets you prove the fix with a five second test on a real human.',
    sx + 24,
    378,
    sw - 48,
    22,
    6,
  )

  ctx.fillStyle = '#0f172a'
  ctx.font = font(18, 700)
  ctx.fillText('Built with', sx + 24, 530)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 400)
  ctx.fillText('React, Vite, TypeScript, Tailwind, Canvas', sx + 24, 558)
  ctx.fillText('No backend. No API keys. No upload.', sx + 24, 582)

  ctx.fillStyle = '#111827'
  ctx.font = font(15, 600)
  ctx.fillText('mikael@blinklab.dev', sx + 24, 636)
}

/* ------------------------------------------------------------------ *
 * Preset C - Mobile signup screen
 * ------------------------------------------------------------------ */

function drawMobileSignup(ctx: Ctx2D, W: number, H: number): void {
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, H)

  // status bar
  ctx.fillStyle = '#0f172a'
  ctx.font = font(13, 700)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText('9:41', 22, 26)
  ctx.textAlign = 'right'
  ctx.fillText('LTE   100%', W - 22, 26)

  // decorative gradient blob (attention thief)
  const bg = ctx.createRadialGradient(W - 70, 96, 10, W - 70, 96, 190) as unknown as {
    addColorStop(a: number, b: string): void
  }
  bg.addColorStop(0, '#f472b6')
  bg.addColorStop(0.5, '#a78bfa')
  bg.addColorStop(1, 'rgba(167,139,250,0)')
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.arc(W - 70, 96, 190, 0, Math.PI * 2)
  ctx.fill()

  // logo
  fillRound(ctx, 32, 62, 40, 40, 12, '#2563eb')
  ctx.fillStyle = '#ffffff'
  ctx.font = font(20, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('B', 52, 83)

  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#0f172a'
  ctx.font = font(30, 800)
  ctx.fillText('Create your', 32, 160)
  ctx.fillText('account', 32, 196)
  ctx.fillStyle = '#64748b'
  ctx.font = font(15, 400)
  wrapText(ctx, 'Start your free 14 day trial. No card, no sales call, no nonsense.', 32, 230, 320, 22)

  // email field
  ctx.fillStyle = '#64748b'
  ctx.font = font(13, 600)
  ctx.fillText('Work email', 32, 300)
  fillRound(ctx, 32, 312, 326, 52, 12, '#f8fafc')
  ctx.strokeStyle = '#cbd5e1'
  ctx.lineWidth = 1
  roundRect(ctx, 32, 312, 326, 52, 12)
  ctx.stroke()
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(15, 400)
  ctx.fillText('you@company.com', 48, 343)

  // password field
  ctx.fillStyle = '#64748b'
  ctx.font = font(13, 600)
  ctx.fillText('Password', 32, 396)
  fillRound(ctx, 32, 408, 326, 52, 12, '#f8fafc')
  ctx.strokeStyle = '#cbd5e1'
  roundRect(ctx, 32, 408, 326, 52, 12)
  ctx.stroke()
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(15, 400)
  ctx.fillText('at least 8 characters', 48, 439)

  // goal CTA
  button(ctx, 32, 474, 326, 50, 'Create account', '#2563eb', '#ffffff', 17)

  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 400)
  ctx.textAlign = 'center'
  ctx.fillText('Already have an account?  Sign in', W / 2, 556)

  ctx.fillStyle = '#cbd5e1'
  ctx.fillRect(32, 592, 120, 1)
  ctx.fillRect(238, 592, 120, 1)
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(13, 500)
  ctx.fillText('or', W / 2, 597)

  button(ctx, 32, 616, 326, 46, 'Continue with Google', '#ffffff', '#334155', 15)
  ctx.strokeStyle = '#cbd5e1'
  ctx.lineWidth = 1
  roundRect(ctx, 32, 616, 326, 46, 12)
  ctx.stroke()

  ctx.fillStyle = '#94a3b8'
  ctx.font = font(11, 400)
  ctx.fillText('By signing up you agree to our Terms and Privacy Policy.', W / 2, 700)
  ctx.fillText('We never sell your data. Unsubscribe any time.', W / 2, 718)
}

/* ------------------------------------------------------------------ *
 * Preset D - Pitch slide
 * ------------------------------------------------------------------ */

function drawPitchSlide(ctx: Ctx2D, W: number, H: number): void {
  ctx.fillStyle = '#0b1020'
  ctx.fillRect(0, 0, W, H)

  // subtle grid
  ctx.fillStyle = 'rgba(148,163,184,0.07)'
  for (let x = 0; x < W; x += 40) ctx.fillRect(x, 0, 1, H)
  for (let y = 0; y < H; y += 40) ctx.fillRect(0, y, W, 1)

  fillRound(ctx, 80, 56, 28, 28, 8, '#38bdf8')
  ctx.fillStyle = '#0b1020'
  ctx.font = font(15, 800)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('B', 94, 71)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#e2e8f0'
  ctx.font = font(18, 700)
  ctx.fillText('BlinkLab', 118, 77)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 500)
  ctx.fillText('Series A pitch - v1', 118, 98)

  ctx.fillStyle = '#f8fafc'
  ctx.font = font(62, 800)
  wrapText(ctx, 'Attention is the only metric that matters.', 80, 220, 720, 74, 2)

  ctx.fillStyle = '#94a3b8'
  ctx.font = font(21, 400)
  wrapText(
    ctx,
    'Ship landing pages that say one thing. BlinkLab shows you where the first five seconds of attention actually goes.',
    80,
    380,
    620,
    30,
    3,
  )

  // big chart on the right: the attention thief
  const gx = 820
  const gy = 150
  const gw = 380
  const gh = 330
  const grad = ctx.createLinearGradient(gx, gy, gx + gw, gy + gh) as unknown as {
    addColorStop(a: number, b: string): void
  }
  grad.addColorStop(0, '#0ea5e9')
  grad.addColorStop(1, '#a855f7')
  ctx.fillStyle = 'rgba(56,189,248,0.10)'
  roundRect(ctx, gx - 20, gy - 20, gw + 40, gh + 60, 20)
  ctx.fill()
  ctx.strokeStyle = 'rgba(56,189,248,0.45)'
  ctx.lineWidth = 3
  ctx.beginPath()
  const pts = [0.05, 0.22, 0.16, 0.44, 0.38, 0.62, 0.9, 0.74, 0.96]
  for (let i = 0; i < pts.length; i++) {
    const x = gx + (i * (gw - 20)) / (pts.length - 1)
    const y = gy + gh - pts[i] * (gh - 30)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.fillStyle = 'rgba(56,189,248,0.15)'
  ctx.lineTo(gx + gw - 20, gy + gh)
  ctx.lineTo(gx, gy + gh)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = '#7dd3fc'
  ctx.font = font(13, 600)
  ctx.fillText('Predicted attention share', gx, gy - 28)
  ctx.fillStyle = '#38bdf8'
  ctx.beginPath()
  ctx.arc(gx + gw - 20, gy + gh - 0.96 * (gh - 30), 6, 0, Math.PI * 2)
  ctx.fill()

  // stat row
  const stats = [
    ['150ms', 'to a full attention map'],
    ['0 bytes', 'of your image uploaded'],
    ['5s', 'human test per variant'],
  ]
  for (let i = 0; i < stats.length; i++) {
    const x = 80 + i * 260
    ctx.fillStyle = '#f8fafc'
    ctx.font = font(34, 800)
    ctx.fillText(stats[i][0], x, 520)
    ctx.fillStyle = '#64748b'
    ctx.font = font(14, 500)
    ctx.fillText(stats[i][1], x, 546)
  }

  // goal CTA
  button(ctx, 80, 604, 188, 48, 'Join the beta', '#fbbf24', '#1c1917', 17)
  ctx.fillStyle = '#64748b'
  ctx.font = font(14, 500)
  ctx.fillText('blinklab.dev/beta', 292, 634)
}

/* ------------------------------------------------------------------ *
 * Dispatch
 * ------------------------------------------------------------------ */

/** Keep the original artwork available for study displays and offline scoring. */
export type PresetArtwork = 'original' | 'predict'

export function drawPreset(ctx: Ctx2D, id: string, artwork: PresetArtwork = 'original'): void {
  const p = getPreset(id)
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.globalAlpha = 1
  if (p.id === 'saas-landing') drawSaasLanding(ctx, p.width, p.height, artwork === 'predict')
  else if (p.id === 'hackathon-page') drawHackathonPage(ctx, p.width, p.height, artwork === 'predict')
  else if (p.id === 'mobile-signup') drawMobileSignup(ctx, p.width, p.height)
  else drawPitchSlide(ctx, p.width, p.height)
  ctx.restore()
}
