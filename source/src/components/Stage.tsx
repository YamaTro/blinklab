import { useCallback, useEffect, useRef, useState } from 'react'
import { computeDifferenceMap } from '../engine/comparison'
import { differenceColor, heatColor, type HeatPalette } from '../engine/heatmap'
import type { NormRect, Patch, PatchKind, SaliencyResult } from '../engine/saliency'
import type { LoadedImage } from '../imageUtils'
import type { Copy } from '../strings'

export type InteractionMode = 'cta' | 'dim' | 'boost'
export type StageRenderMode = 'single' | 'curtain' | 'difference'

export interface AnalysisResults {
  before: SaliencyResult
  after: SaliencyResult
  beforeThiefGrid?: number[]
  afterThiefGrid?: number[]
  totalMs: number
}

interface StageProps {
  copy: Copy['predict']['stage']
  image: LoadedImage | null
  baseCanvas: HTMLCanvasElement | null
  afterCanvas: HTMLCanvasElement | null
  results: AnalysisResults | null
  cta: NormRect | null
  onCtaChange: (rect: NormRect) => void
  secondaryCta?: NormRect | null
  secondaryCtaLabel?: string
  ctaTagLabel?: string
  patches: Patch[]
  showPatches?: boolean
  allowPatchDraw?: boolean
  mode: InteractionMode
  onAddPatch: (kind: PatchKind, rect: NormRect) => void
  opacity: number
  showFixations: boolean[]
  renderMode?: StageRenderMode
  paneSide?: 'before' | 'after'
  split?: boolean
  splitPos: number
  onSplitPosChange: (value: number) => void
  curtainLabels?: [string, string]
  canvasLabel?: string
  /** id of the semantic metric / scanpath text the canvas is described by */
  resultsSummaryId?: string
  /** UI palette key for the heatmap ramp */
  palette?: HeatPalette
  onFileDrop: (file: File) => void
  onPairFilesDrop?: (beforeFile: File, afterFile: File) => void
  busy: boolean
}

type DragState = { pointerId: number } & (
  | { kind: 'move-cta'; startX: number; startY: number; orig: NormRect }
  | { kind: 'resize-cta'; corner: 'tl' | 'tr' | 'bl' | 'br'; orig: NormRect }
  | { kind: 'draw'; startX: number; startY: number; patchKind: PatchKind }
  | { kind: 'split' }
)

const HANDLE_PX = 9
const MIN_SIZE = 0.012

export function clampEditableRect(rect: NormRect): NormRect {
  const w = Math.max(MIN_SIZE, Math.min(1, rect.w))
  const h = Math.max(MIN_SIZE, Math.min(1, rect.h))
  return {
    x: Math.max(0, Math.min(1 - w, rect.x)),
    y: Math.max(0, Math.min(1 - h, rect.y)),
    w,
    h,
  }
}

function normRect(x0: number, y0: number, x1: number, y1: number): NormRect {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  }
}

export default function Stage(props: StageProps) {
  const {
    copy,
    image,
    baseCanvas,
    afterCanvas,
    results,
    cta,
    onCtaChange,
    secondaryCta = null,
    secondaryCtaLabel,
    ctaTagLabel,
    patches,
    showPatches = true,
    allowPatchDraw = true,
    mode,
    onAddPatch,
    opacity,
    showFixations,
    renderMode,
    paneSide = 'after',
    split = false,
    splitPos,
    onSplitPosChange,
    curtainLabels,
    canvasLabel,
    resultsSummaryId,
    palette = 'cividis',
    onFileDrop,
    onPairFilesDrop,
    busy,
  } = props

  const effectiveRenderMode: StageRenderMode = renderMode ?? (split ? 'curtain' : 'single')
  const effectiveToolMode: InteractionMode =
    !allowPatchDraw && (mode === 'dim' || mode === 'boost') ? 'cta' : mode
  const drawingPatch = effectiveToolMode === 'dim' || effectiveToolMode === 'boost'

  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [box, setBox] = useState({ w: 720, h: 450 })
  const dragRef = useRef<DragState | null>(null)
  const [draft, setDraft] = useState<NormRect | null>(null)
  const [ctaDraft, setCtaDraft] = useState<NormRect | null>(null)
  const heatCache = useRef(new WeakMap<object, { palette: HeatPalette; canvas: HTMLCanvasElement }>())
  const diffCache = useRef(new WeakMap<object, WeakMap<object, HTMLCanvasElement>>())

  // responsive sizing without exceeding narrow mobile viewports (375 px)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const measured = el.clientWidth
      const w = Math.max(1, measured || 320)
      const aspect = image && image.height > 0 ? image.width / image.height : 16 / 10
      setBox({ w, h: Math.max(1, Math.round(w / aspect)) })
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [image])

  const heatCanvasFor = useCallback((res: SaliencyResult): HTMLCanvasElement => {
    const cached = heatCache.current.get(res)
    if (cached && cached.palette === palette) return cached.canvas
    const canvas = document.createElement('canvas')
    canvas.width = res.mapWidth
    canvas.height = res.mapHeight
    const ctx = canvas.getContext('2d')
    if (ctx) {
      const data = ctx.createImageData(res.mapWidth, res.mapHeight)
      for (let i = 0; i < res.mapWidth * res.mapHeight; i++) {
        const t = res.heatmap[i]
        const c = heatColor(t, palette)
        data.data[i * 4] = c.r
        data.data[i * 4 + 1] = c.g
        data.data[i * 4 + 2] = c.b
        data.data[i * 4 + 3] = Math.round(255 * Math.pow(t, 0.7))
      }
      ctx.putImageData(data, 0, 0)
    }
    heatCache.current.set(res, { palette, canvas })
    return canvas
  }, [palette])

  const diffCanvasFor = useCallback(
    (beforeRes: SaliencyResult, afterRes: SaliencyResult): HTMLCanvasElement | null => {
      let byAfter = diffCache.current.get(beforeRes)
      if (byAfter) {
        const hit = byAfter.get(afterRes)
        if (hit) return hit
      }
      const diff = computeDifferenceMap(beforeRes, afterRes)
      if (!diff) return null
      const canvas = document.createElement('canvas')
      canvas.width = afterRes.mapWidth
      canvas.height = afterRes.mapHeight
      const ctx = canvas.getContext('2d')
      if (ctx) {
        const data = ctx.createImageData(afterRes.mapWidth, afterRes.mapHeight)
        for (let i = 0; i < diff.length; i++) {
          const d = diff[i]
          const c = differenceColor(d)
          const mag = Math.min(1, Math.abs(d))
          data.data[i * 4] = c.r
          data.data[i * 4 + 1] = c.g
          data.data[i * 4 + 2] = c.b
          data.data[i * 4 + 3] = Math.round(255 * (0.28 + 0.72 * Math.pow(mag, 0.55)))
        }
        ctx.putImageData(data, 0, 0)
      }
      if (!byAfter) {
        byAfter = new WeakMap<object, HTMLCanvasElement>()
        diffCache.current.set(beforeRes, byAfter)
      }
      byAfter.set(afterRes, canvas)
      return canvas
    },
    [],
  )

  // main render
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    canvas.width = Math.round(box.w * dpr)
    canvas.height = Math.round(box.h * dpr)
    canvas.style.width = box.w + 'px'
    canvas.style.height = box.h + 'px'
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, box.w, box.h)

    const drawFixations = (res: SaliencyResult | undefined) => {
      if (!res) return
      res.fixations.forEach((f, i) => {
        if (!showFixations[i]) return
        const x = f.x * box.w
        const y = f.y * box.h
        if (i > 0 && showFixations[i - 1]) {
          const prev = res.fixations[i - 1]
          const px = prev.x * box.w
          const py = prev.y * box.h
          ctx.strokeStyle = 'rgba(15,23,42,0.85)'
          ctx.lineWidth = 4
          ctx.beginPath()
          ctx.moveTo(px, py)
          ctx.lineTo(x, y)
          ctx.stroke()
          ctx.strokeStyle = 'rgba(255,255,255,0.92)'
          ctx.lineWidth = 1.6
          ctx.beginPath()
          ctx.moveTo(px, py)
          ctx.lineTo(x, y)
          ctx.stroke()
          const ang = Math.atan2(y - py, x - px)
          ctx.fillStyle = 'rgba(255,255,255,0.92)'
          ctx.beginPath()
          ctx.moveTo(x, y)
          ctx.lineTo(x - 14 * Math.cos(ang - 0.4), y - 14 * Math.sin(ang - 0.4))
          ctx.lineTo(x - 14 * Math.cos(ang + 0.4), y - 14 * Math.sin(ang + 0.4))
          ctx.closePath()
          ctx.fill()
        }
        ctx.beginPath()
        ctx.arc(x, y, 14, 0, Math.PI * 2)
        // Opaque node fill plus a white/dark double edge so the number stays
        // legible on every heatmap colour.
        ctx.fillStyle = '#07111F'
        ctx.fill()
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 3.2
        ctx.stroke()
        ctx.strokeStyle = '#070b13'
        ctx.lineWidth = 1.4
        ctx.stroke()
        ctx.fillStyle = '#ffffff'
        ctx.font = '700 14px Inter, system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(String(i + 1), x, y + 1)
      })
    }

    const drawHeat = (res: SaliencyResult | undefined) => {
      if (!res || opacity <= 0) return
      const hc = heatCanvasFor(res)
      ctx.save()
      ctx.globalAlpha = opacity
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(hc, 0, 0, box.w, box.h)
      ctx.restore()
    }

    const drawDiff = (beforeRes: SaliencyResult | undefined, afterRes: SaliencyResult | undefined) => {
      if (!beforeRes || !afterRes || opacity <= 0) return
      const dc = diffCanvasFor(beforeRes, afterRes)
      if (!dc) return
      ctx.save()
      ctx.globalAlpha = opacity
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(dc, 0, 0, box.w, box.h)
      ctx.restore()
    }

    const beforeSurface = baseCanvas
    const afterSurface = afterCanvas ?? baseCanvas

    if (effectiveRenderMode === 'curtain' && beforeSurface && afterSurface) {
      const cut = Math.round(box.w * splitPos)
      const [leftLabel, rightLabel] = curtainLabels ?? [copy.before, copy.after]

      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, cut, box.h)
      ctx.clip()
      ctx.drawImage(beforeSurface, 0, 0, box.w, box.h)
      drawHeat(results?.before)
      drawFixations(results?.before)
      ctx.restore()

      ctx.save()
      ctx.beginPath()
      ctx.rect(cut, 0, box.w - cut, box.h)
      ctx.clip()
      ctx.drawImage(afterSurface, 0, 0, box.w, box.h)
      drawHeat(results?.after)
      drawFixations(results?.after)
      ctx.restore()

      // curtain divider & handle
      ctx.strokeStyle = 'rgba(255,255,255,0.95)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(cut, 0)
      ctx.lineTo(cut, box.h)
      ctx.stroke()
      ctx.fillStyle = 'rgba(15,23,42,0.92)'
      ctx.beginPath()
      ctx.arc(cut, box.h / 2, 16, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.92)'
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.font = '700 13px Inter, system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('<>', cut, box.h / 2 + 1)

      // top pill labels for Before / After sides
      ctx.font = '700 11px Inter, system-ui, sans-serif'
      ctx.textBaseline = 'middle'
      const drawBadge = (label: string, align: 'left' | 'right') => {
        const padX = 7
        const tw = ctx.measureText(label).width
        const bw = tw + padX * 2
        const bh = 20
        const bx = align === 'left' ? 8 : box.w - 8 - bw
        const by = 8
        ctx.fillStyle = 'rgba(7,11,19,0.78)'
        ctx.fillRect(bx, by, bw, bh)
        ctx.strokeStyle = 'rgba(148,163,184,0.45)'
        ctx.lineWidth = 1
        ctx.strokeRect(bx, by, bw, bh)
        ctx.fillStyle = '#f8fafc'
        ctx.textAlign = 'left'
        ctx.fillText(label, bx + padX, by + bh / 2 + 0.5)
      }
      drawBadge(leftLabel, 'left')
      drawBadge(rightLabel, 'right')
    } else if (effectiveRenderMode === 'difference') {
      if (afterSurface) ctx.drawImage(afterSurface, 0, 0, box.w, box.h)
      drawDiff(results?.before, results?.after)
      drawFixations(results?.after)
    } else {
      const paneSurface = paneSide === 'before' ? beforeSurface : afterSurface
      const paneResult = paneSide === 'before' ? results?.before : results?.after
      if (paneSurface) ctx.drawImage(paneSurface, 0, 0, box.w, box.h)
      drawHeat(paneResult)
      drawFixations(paneResult)
    }

    // patch rectangles
    if (showPatches) {
      patches.forEach((p) => {
        const x = p.rect.x * box.w
        const y = p.rect.y * box.h
        const w = p.rect.w * box.w
        const h = p.rect.h * box.h
        ctx.save()
        ctx.setLineDash(p.kind === 'dim' ? [7, 5] : [])
        ctx.lineWidth = 2
        ctx.strokeStyle = p.kind === 'dim' ? 'rgba(148,163,184,0.95)' : 'rgba(253,224,71,0.98)'
        ctx.strokeRect(x, y, w, h)
        ctx.setLineDash([])
        ctx.font = '600 11px Inter, system-ui, sans-serif'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'bottom'
        ctx.fillStyle = p.kind === 'dim' ? 'rgba(226,232,240,0.95)' : 'rgba(253,224,71,0.98)'
        ctx.fillText(copy[p.kind], x + 3, Math.max(12, y - 3))
        ctx.restore()
      })
    }

    // draft patch being drawn
    if (draft && allowPatchDraw) {
      ctx.save()
      ctx.setLineDash([6, 4])
      ctx.strokeStyle = effectiveToolMode === 'dim' ? 'rgba(148,163,184,1)' : 'rgba(253,224,71,1)'
      ctx.lineWidth = 2
      ctx.strokeRect(draft.x * box.w, draft.y * box.h, draft.w * box.w, draft.h * box.h)
      ctx.restore()
    }

    // secondary reference CTA box (used on combined canvas in two-screenshot mode when CTAs differ)
    if (secondaryCta) {
      const sx = secondaryCta.x * box.w
      const sy = secondaryCta.y * box.h
      const sw = secondaryCta.w * box.w
      const sh = secondaryCta.h * box.h
      ctx.save()
      ctx.setLineDash([4, 4])
      ctx.lineWidth = 1.8
      ctx.strokeStyle = 'rgba(148,163,184,0.88)'
      ctx.strokeRect(sx, sy, sw, sh)
      ctx.setLineDash([])
      if (secondaryCtaLabel) {
        ctx.fillStyle = 'rgba(226,232,240,0.9)'
        ctx.font = '600 10px Inter, system-ui, sans-serif'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'bottom'
        ctx.fillText(secondaryCtaLabel, sx, Math.max(11, sy - 3))
      }
      ctx.restore()
    }

    // active editable goal CTA box
    const displayedCta = ctaDraft ?? cta
    if (displayedCta) {
      const x = displayedCta.x * box.w
      const y = displayedCta.y * box.h
      const w = displayedCta.w * box.w
      const h = displayedCta.h * box.h
      ctx.save()
      ctx.setLineDash([8, 5])
      ctx.lineWidth = 4.5
      ctx.strokeStyle = '#07111f'
      ctx.strokeRect(x, y, w, h)
      ctx.lineWidth = 2.5
      ctx.strokeStyle = '#38bdf8'
      ctx.strokeRect(x, y, w, h)
      ctx.setLineDash([])
      ctx.fillStyle = 'rgba(56,189,248,0.14)'
      ctx.fillRect(x, y, w, h)
      ctx.fillStyle = '#38bdf8'
      ctx.font = '700 11px Inter, system-ui, sans-serif'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      ctx.lineWidth = 3
      ctx.lineJoin = 'round'
      ctx.strokeStyle = '#07111f'
      ctx.strokeText(ctaTagLabel ?? copy.goal, x, Math.max(12, y - 4))
      ctx.fillText(ctaTagLabel ?? copy.goal, x, Math.max(12, y - 4))
      const hs = HANDLE_PX
      ctx.fillStyle = '#0b1220'
      ctx.strokeStyle = '#38bdf8'
      ctx.lineWidth = 2
      for (const hx of [x, x + w]) {
        for (const hy of [y, y + h]) {
          ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs)
          ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs)
        }
      }
      ctx.restore()
    }

    if (busy) {
      ctx.fillStyle = 'rgba(7,11,19,0.48)'
      ctx.fillRect(0, 0, box.w, box.h)
      ctx.fillStyle = '#e2e8f0'
      ctx.font = '600 13px Inter, system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(copy.busy, box.w / 2, box.h / 2)
    }
  }, [
    box,
    image,
    copy,
    baseCanvas,
    afterCanvas,
    results,
    cta,
    secondaryCta,
    secondaryCtaLabel,
    ctaTagLabel,
    patches,
    showPatches,
    allowPatchDraw,
    effectiveToolMode,
    opacity,
    showFixations,
    effectiveRenderMode,
    paneSide,
    splitPos,
    curtainLabels,
    draft,
    ctaDraft,
    busy,
    heatCanvasFor,
    diffCanvasFor,
  ])

  const pointerNorm = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
      px: e.clientX - rect.left,
      py: e.clientY - rect.top,
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!image || e.button !== 0 || dragRef.current) return
    const p = pointerNorm(e)
    const pointerId = e.pointerId
    const startDrag = (drag: DragState) => {
      e.currentTarget.setPointerCapture(pointerId)
      dragRef.current = drag
    }

    if (effectiveRenderMode === 'curtain' && Math.abs(p.px - box.w * splitPos) < 18) {
      startDrag({ kind: 'split', pointerId })
      return
    }

    if (drawingPatch) {
      startDrag({ kind: 'draw', pointerId, startX: p.x, startY: p.y, patchKind: effectiveToolMode })
      setDraft({ x: p.x, y: p.y, w: 0, h: 0 })
      return
    }

    if (cta) {
      const corners: Array<{ corner: 'tl' | 'tr' | 'bl' | 'br'; x: number; y: number }> = [
        { corner: 'tl', x: cta.x * box.w, y: cta.y * box.h },
        { corner: 'tr', x: (cta.x + cta.w) * box.w, y: cta.y * box.h },
        { corner: 'bl', x: cta.x * box.w, y: (cta.y + cta.h) * box.h },
        { corner: 'br', x: (cta.x + cta.w) * box.w, y: (cta.y + cta.h) * box.h },
      ]
      for (const c of corners) {
        if (Math.abs(p.px - c.x) <= HANDLE_PX && Math.abs(p.py - c.y) <= HANDLE_PX) {
          startDrag({ kind: 'resize-cta', pointerId, corner: c.corner, orig: cta })
          return
        }
      }
      const inside =
        p.px >= cta.x * box.w &&
        p.px <= (cta.x + cta.w) * box.w &&
        p.py >= cta.y * box.h &&
        p.py <= (cta.y + cta.h) * box.h
      if (inside) {
        startDrag({ kind: 'move-cta', pointerId, startX: p.x, startY: p.y, orig: cta })
      }
    }
  }

  const updatePointerDrag = (e: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId || !image) return
    const p = pointerNorm(e)
    const updateCta = commit ? onCtaChange : setCtaDraft

    if (drag.kind === 'split') {
      if (!commit) onSplitPosChange(p.x)
      return
    }
    if (drag.kind === 'move-cta') {
      const dx = p.x - drag.startX
      const dy = p.y - drag.startY
      updateCta(
        clampEditableRect({
          x: drag.orig.x + dx,
          y: drag.orig.y + dy,
          w: drag.orig.w,
          h: drag.orig.h,
        }),
      )
      return
    }
    if (drag.kind === 'resize-cta') {
      const r = { ...drag.orig }
      const left = drag.orig.x
      const right = drag.orig.x + drag.orig.w
      const top = drag.orig.y
      const bottom = drag.orig.y + drag.orig.h
      if (drag.corner === 'tl') {
        r.x = Math.min(p.x, right - MIN_SIZE)
        r.y = Math.min(p.y, bottom - MIN_SIZE)
        r.w = right - r.x
        r.h = bottom - r.y
      } else if (drag.corner === 'tr') {
        r.y = Math.min(p.y, bottom - MIN_SIZE)
        r.w = Math.max(MIN_SIZE, p.x - left)
        r.h = bottom - r.y
      } else if (drag.corner === 'bl') {
        r.x = Math.min(p.x, right - MIN_SIZE)
        r.w = right - r.x
        r.h = Math.max(MIN_SIZE, p.y - top)
      } else {
        r.w = Math.max(MIN_SIZE, p.x - left)
        r.h = Math.max(MIN_SIZE, p.y - top)
      }
      updateCta(clampEditableRect(r))
      return
    }
    if (drag.kind === 'draw') {
      const rect = normRect(drag.startX, drag.startY, p.x, p.y)
      if (!commit) setDraft(rect)
      else if (rect.w > MIN_SIZE && rect.h > MIN_SIZE) onAddPatch(drag.patchKind, rect)
    }
  }

  const clearPointerDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    setDraft(null)
    setCtaDraft(null)
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // With no movement, releasing over a resize handle leaves the goal alone.
    if (draft || ctaDraft) updatePointerDrag(e, true)
    clearPointerDrag(e)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!cta || effectiveToolMode !== 'cta') return
    const step = e.shiftKey ? 0.05 : 0.01
    let dx = 0
    let dy = 0
    if (e.key === 'ArrowLeft') dx = -step
    else if (e.key === 'ArrowRight') dx = step
    else if (e.key === 'ArrowUp') dy = -step
    else if (e.key === 'ArrowDown') dy = step
    else return
    e.preventDefault()
    onCtaChange(clampEditableRect({ x: cta.x + dx, y: cta.y + dy, w: cta.w, h: cta.h }))
  }

  const cursor = !image ? 'default' : effectiveToolMode === 'cta' ? 'move' : 'crosshair'

  return (
    <div
      ref={wrapRef}
      className="relative min-w-0 w-full select-none"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const files = e.dataTransfer.files
        if (!files || files.length === 0) return
        if (files.length >= 2 && onPairFilesDrop) {
          onPairFilesDrop(files[0], files[1])
          return
        }
        onFileDrop(files[0])
      }}
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="img"
        aria-label={canvasLabel ?? (image ? copy.image : copy.noImage)}
        aria-describedby={resultsSummaryId}
        style={{ cursor }}
        className={'checker block max-w-full rounded-xl bg-ink/60 ring-1 ring-inset ring-edge ' + (drawingPatch ? 'drag-surface' : 'touch-pan-y')}
        onPointerDown={handlePointerDown}
        onPointerMove={(e) => updatePointerDrag(e, false)}
        onPointerUp={handlePointerUp}
        onPointerCancel={clearPointerDrag}
        onLostPointerCapture={clearPointerDrag}
        onKeyDown={handleKeyDown}
      />
      {!image && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="max-w-sm text-center text-sm text-slate-400">
            {copy.paste}
          </p>
        </div>
      )}
    </div>
  )
}
