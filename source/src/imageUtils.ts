/**
 * Browser side image helpers: preset rendering, file loading and downscaling.
 */

import { drawPreset, getPreset, type Ctx2D, type PresetArtwork } from './presets/presets'

export interface LoadedImage {
  id: string
  label: string
  source: 'preset' | 'upload' | 'bundled'
  width: number
  height: number
  canvas: HTMLCanvasElement
}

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
  }
}

function loadImageCanvas(url: string): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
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
    return {
      id: 'upload-' + file.name.replace(/[^a-zA-Z0-9._-]/g, '_'),
      label: file.name,
      source: 'upload',
      width: canvas.width,
      height: canvas.height,
      canvas,
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function loadBundledScreen(id: string): Promise<LoadedImage> {
  const canvas = await loadImageCanvas(import.meta.env.BASE_URL + 'test-screens/' + id + '.png')
  return { id, label: id, source: 'bundled', width: canvas.width, height: canvas.height, canvas }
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
