/** Render the fixed 256 px analysis inputs used by Predict and the Iteration Lab. */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { mkdirSync, writeFileSync } from 'node:fs'
import records from '../src/data/records.json' with { type: 'json' }
import { analysisSize } from '../src/engine/analysis.ts'
import { drawPreset, PRESETS } from '../src/presets/presets.ts'

const output = new URL('../public/analysis-screens/', import.meta.url)
mkdirSync(output, { recursive: true })

async function renderScreen(id: string) {
  const preset = PRESETS.find((screen) => screen.id === id)
  if (preset) {
    const canvas = createCanvas(preset.width, preset.height)
    drawPreset(canvas.getContext('2d') as never, id)
    return canvas
  }
  const image = await loadImage(new URL(`../public/test-screens/${id}.png`, import.meta.url))
  const canvas = createCanvas(image.width, image.height)
  canvas.getContext('2d').drawImage(image, 0, 0)
  return canvas
}

const screenIds = new Set([...PRESETS.map(({ id }) => id), ...records.map(({ imageId }) => imageId)])
for (const id of screenIds) {
  const source = await renderScreen(id)
  const { width, height } = analysisSize(source.width, source.height)
  const small = createCanvas(width, height)
  small.getContext('2d').drawImage(source, 0, 0, width, height)
  writeFileSync(new URL(`${id}.png`, output), small.toBuffer('image/png'))
}
