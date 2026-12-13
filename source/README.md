# BlinkLab

**Predict - and prove - where users look in the first 5 seconds, before you ship.**

BlinkLab is a 100% client-side tool for landing pages, product screens and pitch
slides. Paste a screenshot (or pick one of the built-in preset screens) and
BlinkLab produces, in a few milliseconds:

- a **first-5-seconds attention heatmap** (pure TypeScript saliency model, no ML runtime),
- a numbered **scanpath 1 -> 2 -> 3** extracted with Inhibition of Return,
- a **CTA Attention Share**: how much of the predicted attention lands on the
  rectangle you marked as your goal call to action,
- an **Attention Thief** diagnosis in plain English: the biggest non-CTA sink
  and its share of the attention.

Then you patch the screen live - **Quiet / Dim** a distraction, **Boost / Spot**
your CTA - and watch the predicted attention change in real time with a
draggable before/after split curtain. Finally, the built-in **5 second blink
test** asks a real human where they would tap and what the page is for, and
produces one JSON record you can copy or download.

Nothing is uploaded. There is no backend, no API key, no login and no database.
Every pixel is processed in your browser tab.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

## Build it

```bash
npm run build      # type check + production bundle into dist/
npm run preview    # serve the built dist/ locally
```

`dist/` is a plain static folder: upload it to any static host (GitHub Pages,
Netlify, Cloudflare Pages, Vercel). The build uses relative asset paths, so it
works from a subdirectory too.

## How to use it

1. **Load a screen.** Predict opens with the SaaS landing page. Press `Ctrl+V`
   to paste a screenshot, drop a PNG/JPG on the canvas, use the file picker,
   or pick another built-in preset. BlinkLab draws the four presets with Canvas 2D.
2. **Mark your goal CTA.** Drag the blue **GOAL CTA** box to move it, drag a
   corner to resize it. With the canvas focused, the arrow keys nudge it.
3. **Read the prediction.** The right panel shows the CTA attention share, the
   attention thief, the measured runtime and the predicted fixations.
4. **Fix it.** Pick **Quiet / Dim** or **Boost / Spot** and drag a rectangle on
   the image. The saliency model re-runs and the CTA share moves. Turn on the
   **before / after split curtain** and drag the divider to compare.
5. **Prove it.** Switch to the **Blink Test** tab: the screen is shown for
   exactly five seconds with a visible countdown, then hidden. The tester taps
   where they would tap and answers one sentence. You get one JSON record
   (`Copy JSON` / `Download JSON`).

## Testing & iteration

The Iteration Lab compares predictions with recorded clicks from 16 real
five-second tests across eight screens. Calibration changed the
Inhibition-of-Return radius from 0.13 (v1) to 0.22 (v2, calibrated).
We chose the radius on the tuning screens and checked it on the holdout screens.

| Tests | Top-3 Hit, v1 → v2 | Top-20% Capture, v1 → v2 |
| --- | --- | --- |
| All (16) | 6/16 (37.5%) → 9/16 (56.3%) | 14/16 (87.5%) → 14/16 (87.5%) |
| Tuning (13) | 5/13 (38.5%) → 7/13 (53.8%) | 11/13 (84.6%) → 11/13 (84.6%) |
| Holdout (3) | 1/3 (33.3%) → 2/3 (66.7%) | 3/3 (100%) → 3/3 (100%) |

With just 16 tests and three holdout records, the improvement is suggestive
and needs more testing to establish it statistically. To reproduce from the
original records in the full workspace, run these commands from `blinklab/`.

```bash
node scripts/analyze-records.ts   # v1 per-screen and overall results
node scripts/calibrate.ts         # tuning and holdout results for both versions
```

## Privacy

No user image ever leaves the browser. There is no `fetch` of user content, no
URL import, no analytics, no storage beyond the tab you are using. The blink
test record is only in memory and in the file you explicitly download.

## Project layout

```
src/
  App.tsx                 app shell: header, tabs, layout, worker plumbing
  engine/
    saliency.ts           the saliency model (pure TS, no DOM, shared with Node)
    analysis.ts           analysis resolution rule (256 px box)
    worker.ts             Web Worker that runs the model
    heatmap.ts            heatmap colour ramp
  presets/presets.ts      the four built-in screens, drawn with Canvas 2D
  components/
    Stage.tsx             canvas: heatmap, scanpath, CTA box, patch drawing
    ControlPanel.tsx      right panel: source, CTA, scores, overlay, patches
  tabs/
    IterationLabTab.tsx   comparisons across eight screens and 16 recorded clicks
  data/                   bundled study records and scoring
  imageUtils.ts           preset rendering, file loading, downscaling
scripts/measure.ts        Node benchmark using the same preset inputs as Predict
```

## The model

Pure TypeScript, no ONNX, no WebGPU, no Transformers.js, no network calls.

- **Multi-scale luminance contrast**: local standard deviation at three
  scales plus an Itti-Koch style centre-surround difference across scales.
- **Colour opponency**: R-G and B-Y channels, raw and centre-surround.
- **Sobel edge density**: fine edge strength.
- **Text-block density**: block level density of fine edges.
- **Centre bias**: a mild Gaussian prior.

The channels are combined with explicit weights (`SaliencyParams` in
`src/engine/saliency.ts`). The v2 (calibrated) scanpath uses Inhibition of Return.
The model finds the strongest peak, computes its weighted centroid, masks the
neighbourhood and repeats until it has three points.

**Attention mass** is measured on the saliency *peaks* (the places the eye
lands), not on raw pixels. Raw pixel mass is dominated by the area of a large
text block, so a big headline would always win. The raw per-pixel share is
still reported in the panel as a secondary number.

## Credits and reused material

- [React](https://react.dev) - UI runtime (MIT).
- [Vite](https://vitejs.dev) - dev server and build (MIT).
- [TypeScript](https://www.typescriptlang.org) - the whole codebase (Apache-2.0).
- [Tailwind CSS](https://tailwindcss.com) - utility styling (MIT).
- [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) - dev dependency for
  the Node measurement tools and for rendering the fixed analysis images (MIT).
- Saliency theory: the **Itti & Koch (1998) "A model of saliency-based
  visual attention for rapid scene analysis"** model - multi-scale
  centre-surround contrast, colour opponency and centre bias - and
  **Inhibition of Return** from Posner & colleagues for the scanpath
  extraction. Both ideas are re-implemented from scratch in
  `src/engine/saliency.ts`; no third-party saliency code is used.

All code in this repository was written for the Silicon Valley Buildathon
(Nov 8 - Dec 15, 2026).
