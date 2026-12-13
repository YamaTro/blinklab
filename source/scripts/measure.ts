/**
 * BlinkLab measurement script.
 *
 * Reads the same fixed preset analysis images as Predict, then measures:
 *   - the saliency engine runtime at a 256 px analysis width,
 *   - the CTA attention share before and after a Quiet patch on the known
 *     distraction plus a Boost patch on the goal CTA.
 *
 * Run with:  npm run measure
 */

import { createCanvas, loadImage } from '@napi-rs/canvas'
import { computeSaliency, type EngineImage, type NormRect, type Patch } from '../src/engine/saliency.ts'
import { presetCtaRect, PRESETS } from '../src/presets/presets.ts'
import { ANALYSIS_BOX } from '../src/engine/analysis.ts'

const RUNS = 30
const MAP_WIDTH = ANALYSIS_BOX

async function loadPresetPixels(id: string): Promise<EngineImage> {
  const image = await loadImage(new URL(`../public/analysis-screens/${id}.png`, import.meta.url))
  const { width, height } = image
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return ctx.getImageData(0, 0, width, height)
}

function toNorm(
  px: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
): NormRect {
  return { x: px.x / width, y: px.y / height, w: px.w / width, h: px.h / height }
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  return {
    min: sorted[0],
    median: sorted[Math.floor(sorted.length / 2)],
    mean,
    max: sorted[sorted.length - 1],
  }
}

const report: unknown[] = []

for (const preset of PRESETS) {
  const image = await loadPresetPixels(preset.id)
  const cta = presetCtaRect(preset)
  const distractor = toNorm(preset.distractorPx, preset.width, preset.height)

  // warm up the JIT so the timed runs are steady state
  for (let i = 0; i < 5; i++) computeSaliency(image, { cta, mapWidth: MAP_WIDTH })

  const beforeTimes: number[] = []
  let beforeResult = computeSaliency(image, { cta, mapWidth: MAP_WIDTH })
  for (let i = 0; i < RUNS; i++) {
    const r = computeSaliency(image, { cta, mapWidth: MAP_WIDTH })
    beforeTimes.push(r.ms)
    beforeResult = r
  }

  // The realistic workflow: dim whatever the model flagged as the attention
  // thief, and boost the goal CTA.
  // The quiet patch must not swallow the goal CTA, so the thief cell is
  // clipped away from it.
  let thiefRect = beforeResult.thief ? beforeResult.thief.rect : distractor
  if (
    thiefRect.x < cta.x + cta.w &&
    thiefRect.x + thiefRect.w > cta.x &&
    thiefRect.y < cta.y + cta.h &&
    thiefRect.y + thiefRect.h > cta.y
  ) {
    if (thiefRect.y + thiefRect.h / 2 < cta.y) {
      thiefRect = { ...thiefRect, h: Math.max(0.02, cta.y - thiefRect.y) }
    } else {
      thiefRect = {
        ...thiefRect,
        y: cta.y + cta.h,
        h: Math.max(0.02, 1 - (cta.y + cta.h) - thiefRect.y),
      }
    }
  }
  const patches: Patch[] = [
    { id: 'dim-1', kind: 'dim', rect: thiefRect },
    { id: 'boost-1', kind: 'boost', rect: cta },
  ]

  const afterTimes: number[] = []
  let afterResult = computeSaliency(image, { cta, patches, mapWidth: MAP_WIDTH })
  for (let i = 0; i < RUNS; i++) {
    const r = computeSaliency(image, { cta, patches, mapWidth: MAP_WIDTH })
    afterTimes.push(r.ms)
    afterResult = r
  }

  const row = {
    preset: preset.id,
    name: preset.name,
    analysisWidth: MAP_WIDTH,
    mapSize: beforeResult.mapWidth + 'x' + beforeResult.mapHeight,
    beforeMs: stats(beforeTimes),
    afterMs: stats(afterTimes),
    ctaShareBefore: Number(beforeResult.ctaShare.toFixed(2)),
    ctaShareAfter: Number(afterResult.ctaShare.toFixed(2)),
    ctaShareDelta: Number((afterResult.ctaShare - beforeResult.ctaShare).toFixed(2)),
    dimmedRegion: thiefRect,
    thiefBefore: beforeResult.thief
      ? beforeResult.thief.label + ' (' + beforeResult.thief.share.toFixed(1) + '%)'
      : 'none',
    thiefAfter: afterResult.thief
      ? afterResult.thief.label + ' (' + afterResult.thief.share.toFixed(1) + '%)'
      : 'none',
    fixationsBefore: beforeResult.fixations.map((f) => [
      Number((f.x * 100).toFixed(1)),
      Number((f.y * 100).toFixed(1)),
    ]),
    fixationsAfter: afterResult.fixations.map((f) => [
      Number((f.x * 100).toFixed(1)),
      Number((f.y * 100).toFixed(1)),
    ]),
  }
  report.push(row)
  console.log(
    row.preset +
      ' | before ' +
      row.beforeMs.mean.toFixed(2) +
      'ms (median ' +
      row.beforeMs.median.toFixed(2) +
      ', max ' +
      row.beforeMs.max.toFixed(2) +
      ') | after ' +
      row.afterMs.mean.toFixed(2) +
      'ms (median ' +
      row.afterMs.median.toFixed(2) +
      ', max ' +
      row.afterMs.max.toFixed(2) +
      ') | CTA ' +
      row.ctaShareBefore +
      '% -> ' +
      row.ctaShareAfter +
      '% | thief: ' +
      row.thiefBefore +
      ' -> ' +
      row.thiefAfter,
  )
}

console.log('')
console.log('JSON:')
console.log(JSON.stringify(report, null, 2))
