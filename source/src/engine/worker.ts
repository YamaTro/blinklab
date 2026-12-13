/**
 * BlinkLab analysis worker.
 *
 * The worker owns the saliency computation so the UI never blocks. It receives
 * the working-size image (already downscaled to the analysis width by the main
 * thread), the goal CTA rectangle, the active patches and the stress mode, and
 * answers with the before and after saliency maps.
 */

import {
  applyStress,
  computeSaliency,
  type EngineImage,
  type NormRect,
  type Patch,
  type SaliencyParams,
  type SaliencyResult,
} from './saliency'

export interface AnalyzeRequest {
  id: number
  image: { width: number; height: number; buffer: ArrayBuffer }
  cta: NormRect | null
  patches: Patch[]
  params: Partial<SaliencyParams>
  mapWidth: number
  stress: 'glare' | null
}

export interface AnalyzeResponse {
  id: number
  before: SaliencyResult
  after: SaliencyResult
  totalMs: number
}

self.onmessage = (event: MessageEvent<AnalyzeRequest>) => {
  const req = event.data
  const t0 = performance.now()
  const base: EngineImage = {
    width: req.image.width,
    height: req.image.height,
    data: new Uint8ClampedArray(req.image.buffer),
  }
  const stressed = applyStress(base, req.stress)
  const before = computeSaliency(stressed, {
    cta: req.cta,
    patches: [],
    params: req.params,
    mapWidth: req.mapWidth,
  })
  const after = computeSaliency(stressed, {
    cta: req.cta,
    patches: req.patches,
    params: req.params,
    mapWidth: req.mapWidth,
  })
  const response: AnalyzeResponse = {
    id: req.id,
    before,
    after,
    totalMs: performance.now() - t0,
  }
  ;(self as unknown as Worker).postMessage(response)
}
