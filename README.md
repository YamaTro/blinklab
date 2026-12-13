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

1. **Load a screen.** Press `Ctrl+V` to paste a screenshot, drop a PNG/JPG on
   the canvas, use the file picker, or click one of the four built-in presets
   (SaaS landing page, hackathon project page, mobile signup screen, pitch
   slide). The presets are drawn with Canvas 2D, they are not screenshots.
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
    BlinkTestTab.tsx      5 second human test
    IterationLabTab.tsx   v2 placeholder (empty state, no fake data)
  imageUtils.ts           preset rendering, file loading, downscaling
scripts/measure.ts        Node benchmark + regression numbers for the model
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
`src/engine/saliency.ts`) so v2 can retune them without touching the pixel
code. The scanpath is extracted with Inhibition of Return: take the strongest
peak, take its weighted centroid, mask the neighbourhood, repeat three times.

**Attention mass** is measured on the saliency *peaks* (the places the eye
lands), not on raw pixels. Raw pixel mass is dominated by the area of a large
text block, so a big headline would always win. The raw per-pixel share is
still reported in the panel as a secondary number.

## Credits and reused material

- [React](https://react.dev) - UI runtime (MIT).
- [Vite](https://vitejs.dev) - dev server and build (MIT).
- [TypeScript](https://www.typescriptlang.org) - the whole codebase (Apache-2.0).
- [Tailwind CSS](https://tailwindcss.com) - utility styling (MIT).
- [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) - dev dependency
  only, used by `scripts/measure.ts` to render the presets in Node (MIT).
- Saliency theory: the **Itti & Koch (1998) "A model of saliency-based
  visual attention for rapid scene analysis"** model - multi-scale
  centre-surround contrast, colour opponency and centre bias - and
  **Inhibition of Return** from Posner & colleagues for the scanpath
  extraction. Both ideas are re-implemented from scratch in
  `src/engine/saliency.ts`; no third-party saliency code is used.

All code in this repository was written for the Silicon Valley Buildathon
(Nov 8 - Dec 15, 2026).

## Repository layout

- Repository root: the built static site served at https://yamatro.github.io/blinklab/
- `source/`: the full application source (React + TypeScript + Vite). Run with
  `cd source && npm install && npm run dev`.
- `test-data/`: the 16 real blink-test records (`records/`), the 4 additional
  test screens (`screens/`), and `ANALYSIS.md` with the measured results
  (v1 Top-3 hit rate 37.5%, v2 56.3% after one calibrated parameter change;
  n=16, holdout n=3 — suggestive, not statistically established).
  Reproduce the analysis with `cd source && node scripts/analyze-records.ts`
  and `node scripts/calibrate.ts`.
