/**
 * Browser side image helpers: preset rendering, file loading and downscaling.
 */

import { analysisSize } from './engine/analysis'
import type { EngineImage } from './engine/saliency'
import { verificationImageSide } from './presets/verificationPresets'
import { drawPreset, getPreset, type Ctx2D, type PresetArtwork } from './presets/presets'

export interface LoadedImage {
  id: string
  label: string
  source: 'preset' | 'upload' | 'bundled'
  width: number
  height: number
  canvas: HTMLCanvasElement
  /** Unique load token so re-uploading a modified file with the same name invalidates stale cache keys. */
  token?: string
}

let uploadSeq = 0

export function renderPreset(id: string, artwork: PresetArtwork = 'original'): LoadedImage {
  const preset = getPreset(id)
  const canvas = document.createElement('canvas')
  canvas.width = preset.width
  canvas.height = preset.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('BlinkLab: 2D canvas context is unavailable')
  drawPreset(ctx as unknown as Ctx2D, preset.id, artwork)
  return {
    id: preset.id,
    label: preset.name,
    source: 'preset',
    width: preset.width,
    height: preset.height,
    canvas,
    token: `preset:${preset.id}:${artwork}`,
  }
}

function loadImageCanvas(url: string): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        reject(new Error('BlinkLab: decoded image has empty dimensions'))
        return
      }
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('BlinkLab: 2D canvas context is unavailable'))
        return
      }
      ctx.drawImage(img, 0, 0)
      resolve(canvas)
    }
    img.onerror = () => reject(new Error('BlinkLab: the image could not be decoded'))
    img.src = url
  })
}

export async function loadImageFile(file: File): Promise<LoadedImage> {
  const url = URL.createObjectURL(file)
  try {
    const canvas = await loadImageCanvas(url)
    const seq = ++uploadSeq
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
    return {
      id: 'upload-' + safeName,
      label: file.name,
      source: 'upload',
      width: canvas.width,
      height: canvas.height,
      canvas,
      token: `upload:${seq}:${safeName}:${canvas.width}x${canvas.height}`,
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Atomically decode a Before + After file pair. If either file fails to decode,
 * this rejects so callers never apply a mixed half-updated pair.
 */
export async function loadImagePair(
  beforeFile: File,
  afterFile: File,
): Promise<[LoadedImage, LoadedImage]> {
  return Promise.all([loadImageFile(beforeFile), loadImageFile(afterFile)])
}

export async function loadBundledScreen(id: string): Promise<LoadedImage> {
  const canvas = await loadImageCanvas(import.meta.env.BASE_URL + 'test-screens/' + id + '.png')
  return {
    id,
    label: id,
    source: 'bundled',
    width: canvas.width,
    height: canvas.height,
    canvas,
    token: `bundled:${id}`,
  }
}

const analysisImages = new Map<string, Promise<ImageData>>()

/** Read the same analysis pixels as the Node benchmark, independent of local fonts and scaling. */
export function loadAnalysisImage(id: string): Promise<ImageData> {
  let pending = analysisImages.get(id)
  if (!pending) {
    pending = loadImageCanvas(import.meta.env.BASE_URL + 'analysis-screens/' + id + '.png')
      .then((canvas) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height))
      .catch((error) => {
        analysisImages.delete(id)
        throw error
      })
    analysisImages.set(id, pending)
  }
  return pending
}

/**
 * Prepare working-resolution analysis pixels for the worker:
 *  - stock presets load canonical original-art analysis PNGs,
 *  - uploads/custom canvases downscale with analysisSize + drawScaled.
 */
export async function readAnalysisPixels(source: LoadedImage): Promise<ImageData> {
  if (source.source === 'preset' || (source.source === 'bundled' && verificationImageSide(source.id))) {
    return loadAnalysisImage(source.id)
  }
  const target = analysisSize(source.width, source.height)
  const small = drawScaled(source.canvas, target.width, target.height)
  const ctx = small.getContext('2d')
  if (!ctx) throw new Error('BlinkLab: 2D canvas context is unavailable')
  return ctx.getImageData(0, 0, small.width, small.height)
}

/**
 * Read the exact working-resolution RGBA buffer that the worker scores for a
 * loaded image. The Decision Report export/import path uses this so the
 * SHA-256 `analysisInputDigest` is always computed over the same bytes the
 * engine analysed (before stress simulation and before patches).
 */
export async function readAnalysisEngineImage(source: LoadedImage): Promise<EngineImage> {
  const pixels = await readAnalysisPixels(source)
  return { width: pixels.width, height: pixels.height, data: pixels.data }
}
/** Draw an image into a new canvas scaled down to the given width. */
export function downscaleCanvas(src: HTMLCanvasElement, targetWidth: number): HTMLCanvasElement {
  const scale = targetWidth / src.width
  const w = Math.max(1, Math.round(targetWidth))
  const h = Math.max(1, Math.round(src.height * scale))
  return drawScaled(src, w, h)
}

/** Draw an image into a new canvas with an explicit target size. */
export function drawScaled(src: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('BlinkLab: 2D canvas context is unavailable')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, w, h)
  return canvas
}

export function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = src.width
  canvas.height = src.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('BlinkLab: 2D canvas context is unavailable')
  ctx.drawImage(src, 0, 0)
  return canvas
}
