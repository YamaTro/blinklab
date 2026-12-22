/**
 * BlinkLab analysis worker.
 *
 * The worker owns the saliency computation so the UI never blocks. It supports:
 *  1. Single-screen patch comparison (Before = unpatched, After = patched),
 *  2. Paired two-screenshot comparison (secondImage + secondCta, no patches),
 *  3. Same-screenshot model comparison (params = v1, secondParams = v2).
 */

import {
  applyStress,
  computeSaliency,
  computeThiefGridShares,
  type EngineImage,
  type NormRect,
  type Patch,
  type SaliencyParams,
  type SaliencyResult,
} from './saliency.ts'

export interface WorkerImagePayload {
  width: number
  height: number
  buffer: ArrayBuffer
}

export interface AnalyzeRequest {
  id: number
  revision?: number
  image: WorkerImagePayload
  secondImage?: WorkerImagePayload | null
  cta: NormRect | null
  secondCta?: NormRect | null
  patches: Patch[]
  params: Partial<SaliencyParams>
  secondParams?: Partial<SaliencyParams> | null
  mapWidth: number
  stress: 'glare' | null
  /**
   * Request the optional five-factor diagnostics for both sides. Purely
   * additive: maps, peaks, fixations and shares are unchanged.
   */
  diagnostics?: boolean
  namedRois?: {
    before: Readonly<Record<string, NormRect>>
    after: Readonly<Record<string, NormRect>>
  }
}

export interface AnalyzeResponse {
  id: number
  revision?: number
  before: SaliencyResult
  after: SaliencyResult
  beforeThiefGrid: number[]
  afterThiefGrid: number[]
  totalMs: number
}

export function runAnalyzeRequest(req: AnalyzeRequest): AnalyzeResponse {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const baseBefore: EngineImage = {
    width: req.image.width,
    height: req.image.height,
    data: new Uint8ClampedArray(req.image.buffer),
  }
  const stressedBefore = applyStress(baseBefore, req.stress)
  const before = computeSaliency(stressedBefore, {
    cta: req.cta,
    patches: [],
    params: req.params,
    mapWidth: req.mapWidth,
    diagnostics: req.diagnostics,
    namedRois: req.namedRois?.before,
  })

  const afterCta = req.secondCta !== undefined ? req.secondCta : req.cta
  const afterParams = req.secondParams ?? req.params

  let after: SaliencyResult
  if (req.secondImage) {
    const baseAfter: EngineImage = {
      width: req.secondImage.width,
      height: req.secondImage.height,
      data: new Uint8ClampedArray(req.secondImage.buffer),
    }
    const stressedAfter = applyStress(baseAfter, req.stress)
    after = computeSaliency(stressedAfter, {
      cta: afterCta,
      patches: [],
      params: afterParams,
      mapWidth: req.mapWidth,
      diagnostics: req.diagnostics,
      namedRois: req.namedRois?.after,
    })
  } else {
    after = computeSaliency(stressedBefore, {
      cta: afterCta,
      patches: req.secondParams ? [] : req.patches,
      params: afterParams,
      mapWidth: req.mapWidth,
      diagnostics: req.diagnostics,
      namedRois: req.namedRois?.after,
    })
  }

  const beforeThiefGrid = before.diagnostics?.gridShares ?? computeThiefGridShares(
    before.heatmap,
    before.mapWidth,
    before.mapHeight,
  )
  const afterThiefGrid = after.diagnostics?.gridShares ?? computeThiefGridShares(
    after.heatmap,
    after.mapWidth,
    after.mapHeight,
  )

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  return {
    id: req.id,
    revision: req.revision,
    before,
    after,
    beforeThiefGrid,
    afterThiefGrid,
    totalMs: t1 - t0,
  }
}

if (typeof self !== 'undefined' && 'onmessage' in self) {
  self.onmessage = (event: MessageEvent<AnalyzeRequest>) => {
    const response = runAnalyzeRequest(event.data)
    ;(self as unknown as Worker).postMessage(response, [
      response.before.heatmap.buffer,
      response.after.heatmap.buffer,
    ])
  }
}
