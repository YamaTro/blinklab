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

## Update week (Dec 21-27, 2026)

Kickoff shipped a working prototype. Update week made the same model
**auditable, quantitative, explainable and accessible** without changing the
shipped weights: the engine defaults are untouched and **v2 was retained**.

### What changed

1. **Benchmark evidence in the app.** The Iteration Lab tab publishes the
   Track A fixed replay (v1 vs v2), the screen-grouped leave-one-screen-out
   procedure check, the Track B synthetic pair results and the registry of
   rejected v3 candidates with the calibration decision.
2. **Track B synthetic sensitivity tests.** 14 deterministic pairs with
   **zero human labels**: 11 directional pairs, 3 stability controls and the
   4 verification presets.
3. **Eight v3 challengers evaluated, v2 retained.** Nine configurations (v2
   plus eight single-parameter neighbours) were scored against an adoption bar
   locked in advance, with selection blind to Track B. The full candidate table
   is published in the app.
4. **Quantitative Before/After.** The split curtain became a measured
   comparison: signed deltas for CTA peak share, CTA pixel share, fixation rank
   and the fixed thief cell, a cellwise signed difference heatmap, paired
   two-screenshot import and v1-vs-v2 model comparison - all computed in the
   worker from the same engine run.
5. **Explainability and one-click verification.** A **five-factor breakdown**
   (multi-scale luminance contrast, colour opponency, Sobel edges, text-block
   proxy, centre prior) drawn as Before/After/Delta bars, and four one-click
   presets (`TB-01`...`TB-04`) that run the locked clause suite and print the
   measured value next to each threshold.
6. **Decision Report export with fail-closed import.** One settled comparison
   revision exports as a **Markdown** brief, a **schema-v1 JSON** snapshot and a
   **1200x675 PNG** card. The importer validates version, engine revision, ROI
   rectangles and SHA-256 digests, then **re-runs the engine** and rejects the
   report if a verified value differs beyond its tolerance.
7. **Accessibility and mobile.** The heatmap defaults to the CVD-friendly
   **Cividis** ramp (the original ramp stays selectable), the difference map
   uses its own signed scale, the curtain is keyboard-operable with a labelled
   range, and the layout reflows at 375 px.
8. **375 px touch targets.** The pair-mode screen pickers and the Decision
   Report import button now carry a minimum height, matching the rest of the
   controls. Before the fix they measured 27 px and 38 px at 375 px while
   every sibling control in the same panel was 40 px or taller.

### Benchmark evidence

**Track A - 16 real first-click records across 8 screens** (v2 is the retained
model):

| Metric | v1 | v2 |
| :--- | :--- | :--- |
| Top-3 Hit (pooled, 95% Wilson CI) | 6/16 (37.5%) `18.48%-61.36%` | **9/16 (56.3%)** `33.18%-76.9%` |
| Top-20% Capture (pooled, 95% Wilson CI) | 14/16 (87.5%) `63.98%-96.5%` | 14/16 (87.5%) `63.98%-96.5%` |
| Historical tuning split (13 records, 5 screens) | 5/13 (38.5%) | 7/13 (53.8%) |
| Historical holdout (3 records, 3 screens) | 1/3 (33.3%) | 2/3 (66.7%) |

**Grouped leave-one-screen-out cross-validation** re-selects on seven screens
and scores the held-out screen in each fold: out-of-fold Hit **8/16**,
Capture **14/16**, screen-macro Hit **43.3%** (13/30) — one hit below the fixed
v2 replay in the table above.

**Track B - 14 synthetic pairs, 0 human labels.** The retained v2 model passes
**7/11** directional pairs, **3/3** stability controls and **2/4** verification
presets (`TB-01` and `TB-04` pass; `TB-02` and `TB-03` each fail one clause).
The five-factor sum matches the pre-smoothing weighted mean to
**7.81e-9** over 514 regions, well inside the `1e-6` tolerance.

> **Small-sample honesty.** Track A is 16 records on 8 screens, and the three
> holdout screens were visible during v2 development. Changing one record's
> outcome moves the pooled rate by **6.25 percentage points**. The descriptive
> 95% Wilson interval for v2 Top-3 Hit is **33.2%-76.9%**, a half-width of
> about 22 pp. The grouped check above describes how the *selection procedure*
> behaved within this dataset; it does not establish generalisation to new
> screens. Track B has **zero human click or eye-tracking labels** and measures
> model sensitivity to the specific edits and controls it contains.

### Known limitations

1. **Static screenshots.** BlinkLab models visual salience on a single frame.
   It omits CSS animation, video loops, scroll-depth reveals and comprehension.
2. **Wide confidence intervals on real clicks.** 16 records / 8 screens; the
   v2 Hit interval is `33.2%-76.9%`. The next planned sample is one click per
   screen on 65 new screens.
3. **Two shipped fixtures fail their locked clauses.** `TB-02` and `TB-03` are
   shown in the UI with their measured values next to the thresholds, labelled
   *"One check fails (known model limitation)"*.
4. **Track B is synthetic.** 14 fixtures, 0 human labels.
5. **ROI bounding-box sensitivity.** A loose CTA rectangle that includes
   surrounding whitespace dilutes the attention share.
6. **LTR and general-layout priors only.** The spatial weighting is not
   calibrated for RTL interfaces or dense CJK portal layouts.
7. **No persona or domain context.** BlinkLab predicts general bottom-up plus
   layout-prior attention, not persona-specific intent.
8. **Accessibility verification scope.** Keyboard operability, label and
   live-region markup, static colour-token ratios and the 375 px browser layout
   were checked. Screen-reader announcement order, automated axe/Lighthouse
   audits and physical-phone touch remain unverified.

### How to verify this build

In the browser, open the **Verification presets** panel and press `TB-01`
through `TB-04` in order. Each loads a canonical before/after pair and prints
the model's measured values next to the locked thresholds. Expect
`TB-01 · PASS · 3/3`, `TB-02 · FAIL · 2/3`, `TB-03 · FAIL · 2/3` and
`TB-04 · PASS · 2/2`. Change any analysis input and the panel switches to
*"Custom comparison"*. The Iteration Lab tab shows the benchmark and candidate
results.

From the command line, in `source/`:

```bash
node scripts/benchmark.ts --out out/baseline.json    # byte-identical to benchmark/baseline-v1-v2.json
node scripts/track-b.ts --out out/track-b.json        # byte-identical to benchmark/track-b-v1-v2.json
node scripts/score-v3.ts                             # regenerates benchmark/v3-candidates.json
node scripts/calibrate.ts                            # byte-identical to the kickoff baseline
npm run typecheck && npm run build
```

`npm run typecheck` covers `source/src` only - `source/scripts` is outside the
tsconfig program, so the benchmark scripts are checked by running them, not by
`tsc`.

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
  strings.ts              all EN/JA copy in one place
  engine/
    saliency.ts           the saliency model (pure TS, no DOM, shared with Node)
    analysis.ts           analysis resolution rule (256 px box)
    comparison.ts         before/after comparison maths
    roiAssertions.ts      the locked TB-01..TB-04 clause suite
    worker.ts             Web Worker that runs the model
    heatmap.ts            heatmap colour ramps (Cividis + original)
  presets/
    presets.ts            the four built-in screens, drawn with Canvas 2D
    verificationPresets.ts the four locked TB-01..TB-04 fixture pairs
  components/
    Stage.tsx             canvas: heatmap, scanpath, CTA box, patch drawing
    ControlPanel.tsx      right panel: source, CTA, scores, overlay, patches
    ComparisonPanel.tsx   side-by-side / curtain / difference views + deltas
    FactorBreakdown.tsx   the five-factor Before/After/Delta bars
    VerificationPresets.tsx the one-click TB-01..TB-04 preset panel
    DecisionReportExport.tsx Markdown / JSON / PNG card export + fail-closed import
    BlinkRound.tsx        the 5 second human test
    QuickTest.tsx         the short guided test
    ResultExport.tsx      the blink-test JSON record
  data/
    decisionReport.ts     the closed schema-v1 Decision Report + PNG card renderer
    iterationEvidence.ts  Track A / Track B evidence in the app
    iterationStudy.ts     the v3 candidate registry and the calibration decision
    records.json          the 16 first-click records
  tabs/
    IterationLabTab.tsx   the published benchmark, LOOCV and candidate tables
  imageUtils.ts           preset rendering, file loading, downscaling
scripts/
  benchmark.ts            regenerates benchmark/baseline-v1-v2.json
  track-b.ts              regenerates benchmark/track-b-v1-v2.json
  score-v3.ts             regenerates benchmark/v3-candidates.json
  calibrate.ts            the kickoff calibration baseline
  analyze-records.ts      the Track A analysis over the 16 records
  measure.ts              Node benchmark + regression numbers for the model
  sync-pages.mjs          syncs the built dist/ into the Pages payload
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
(Nov 8 - Dec 15, 2026) and continued in the update week (Dec 21 - 27, 2026).

## Repository layout

- Repository root: the built static site served at https://yamatro.github.io/blinklab/
  It is the update-week build (entry bundle `assets/index-*.js`, synced by
  `source/scripts/sync-pages.mjs`).
- `source/`: the full application source (React + TypeScript + Vite). Run with
  `cd source && npm install && npm run dev`.
- `source/benchmark/`: the committed evidence — `baseline-v1-v2.json` (Track A
  fixed replay and the grouped LOOCV check), `track-b-v1-v2.json` (the 14
  synthetic pairs) and `v3-candidates.json` (the 9 registered configurations and
  the retain-v2 decision). Each file is regenerated byte-for-byte by the script
  named above.
- `test-data/`: the 16 real blink-test records (`records/`), the 4 additional
  test screens (`screens/`), and `ANALYSIS.md` with the measured results
  (v1 Top-3 hit rate 37.5%, v2 56.3% after one calibrated parameter change;
  n=16, holdout n=3 — suggestive, not statistically established).
  Reproduce the analysis with `cd source && node scripts/analyze-records.ts`
  and `node scripts/calibrate.ts`.
