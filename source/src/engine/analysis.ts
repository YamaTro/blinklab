/**
 * Shared rule for the analysis resolution.
 *
 * The saliency engine works on a small copy of the screen. Landscape screens
 * are analysed at 256 px wide, exactly as specified. Very tall (portrait)
 * screens are fitted into a 256 x 256 box instead, so a phone screenshot does
 * not produce a 256 x 512 map (twice the pixels, twice the work) for no extra
 * information. The scale is uniform, so the geometry of the map still matches
 * the geometry of the screen.
 */

export const ANALYSIS_BOX = 256

export interface AnalysisSize {
  width: number
  height: number
  scale: number
}

export function analysisSize(width: number, height: number, box = ANALYSIS_BOX): AnalysisSize {
  const scale = Math.min(1, box / Math.max(1, width), box / Math.max(1, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  }
}
