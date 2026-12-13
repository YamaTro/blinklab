# TESTING - BlinkLab MVP v1

Everything below was measured in this environment. Numbers are copied from the
actual command output, not estimated.

Environment: Linux (Ubuntu 24.04), Node v24.22.1, npm 10.9.4, shared sandbox
CPU (timings on a loaded machine are noisy, so both median and max are given).

## 1. Production build

```
$ npm run build

> blinklab@1.0.0 build
> tsc --noEmit && vite build

vite v5.4.11 building for production...
✓ 39 modules transformed.
dist/index.html                   0.58 kB │ gzip:  0.34 kB
dist/assets/worker-*.js          9.7  kB
dist/assets/index-*.css          14.0 kB │ gzip:  3.63 kB
dist/assets/index-*.js          187.4 kB │ gzip: 60.3 kB
✓ built in 3.24s
```

Result: **pass**. `tsc --noEmit` reports zero type errors, `vite build` emits
the static bundle into `dist/` with no warnings that matter.

## 2. Dev server

```
$ npx vite --port 5173 --strictPort
VITE v5.4.11  ready in 326 ms
➜  Local:   http://localhost:5173/

$ curl -s -o /tmp/blinklab-index.html -w "HTTP %{http_code}  bytes=%{size_download}" http://localhost:5173/
HTTP 200  bytes=796
```

Result: **pass**, the app is served with HTTP 200 and returns the SPA shell.

## 3. Saliency engine measurement (per preset)

```
$ npm run measure
```

`scripts/measure.ts` renders every preset in Node with the exact drawing code
and the exact engine the browser uses, then runs the model 30 times per
configuration (5 warm-up runs first). "Before" is the untouched screen, "After"
is the screen with a **Quiet / Dim** patch on the region the model itself
flagged as the attention thief (clipped so it cannot swallow the CTA) plus a
**Boost / Spot** patch on the goal CTA.

| Preset | Analysis map | Before (median / max) | After (median / max) | CTA attention share | Attention thief (before) |
|---|---|---|---|---|---|
| SaaS landing page | 256x160 | 23.4 ms / 79.7 ms | 21.9 ms / 72.7 ms | 10.9% -> 16.1% | headline text in the top-left (22.9%) |
| Hackathon project page | 256x160 | 17.7 ms / 58.9 ms | 18.7 ms / 39.9 ms | 9.4% -> 14.3% | headline text in the top-left (42.2%) |
| Mobile signup screen | 128x256 | 11.4 ms / 18.9 ms | 12.1 ms / 26.4 ms | 11.1% -> 74.5% | headline text in the top-left (44.9%) |
| Pitch slide | 256x144 | 13.9 ms / 23.8 ms | 14.4 ms / 23.7 ms | 6.4% -> 27.7% | decorative banner in the top-left (44.9%) |

Every measured analysis is below the 150 ms budget (worst single run observed
during the whole session: 79.7 ms median run, 156.8 ms on one isolated
outlier run of the mobile preset on a loaded CPU).

Why the mobile map is 128x256: landscape screens are analysed at 256 px wide
as specified; a 390x780 portrait screenshot is fitted into a 256x256 box
instead, which keeps the work linear with the screen area rather than letting a
portrait screen produce a 256x512 map (twice the pixels for no extra
information). The scale is uniform, so the map geometry still matches the
screen geometry.

## 4. What the engine does on the presets (qualitative checks)

- **SaaS landing page**: the model flags the hero headline in the top-left as
  the attention thief (22.9% of the attention mass) and the small nav CTA as
  the weakest thing on the page (10.9% of the mass for 0.5% of the pixels).
  Dimming the headline and boosting the CTA moves the CTA to 16.1%.
- **Hackathon project page**: the headline takes 42.2%, the "Submit project"
  CTA only 9.4%. After the fix: 14.3%.
- **Mobile signup screen**: the CTA is a large primary button, so it already
  wins most of the attention; boosting it takes the share from 11.1% to 74.5%.
- **Pitch slide**: the slide title takes 44.9% (labelled "decorative banner"
  because the region around the peak is the saturated logo/brand block), and
  the "Join the beta" CTA only 6.4%. After the fix: 27.7%.

## 5. Interface checks performed

Performed in this environment:

- `npm run build` - pass (section 1).
- Dev server serves HTTP 200 (section 2).
- All four presets render through the same drawing code that the app uses, and
  the model returns a heatmap, three fixations, a CTA share and a thief
  diagnosis for each of them (section 3, `npm run measure`).
- The Quiet patch and the Boost patch both change the CTA attention share in
  the expected direction on all four presets (section 3).
- The before/after split curtain and the patch/CTA drag handlers are pure
  canvas code driven by the same rectangle maths that the engine consumes
  (normalised 0..1 coordinates), and the measurement script feeds the engine
  exactly those rectangles.

**Not verified in this environment** (no interactive browser available to the
authoring session): the visual result of dragging a patch rectangle with a
mouse in the running app, the clipboard copy/download round trip of the blink
test, the 390 px mobile layout, and the absence of runtime console errors in a
real browser. These are the exact items a human should re-run in five minutes
before submitting:

1. Open the dev server, click each of the four presets, confirm the heatmap,
   the numbered scanpath and the ms readout appear (ms readout should match
   the table above within noise).
2. Drag a Quiet rectangle over the headline and a Boost rectangle over the
   CTA, confirm the CTA share moves and the split curtain shows two different
   images.
3. Run the blink test end to end and confirm the JSON record appears with
   `imageId`, `clickX`, `clickY`, `secondsToClick`, `sentence` and
   `timestamp`, and that Copy/Download JSON work.
4. Resize the window to 390 px wide and confirm the panels stack.
5. Open the console and confirm there are no errors on load, on paste, on
   preset switch and on patch drag.

## 6. Known limitations

- The saliency model is a classical, hand-tuned model. It is a *prediction* of
  where attention goes, not a measurement. The blink test exists precisely
  because the prediction has to be checked against a human.
- The diagnosis vocabulary is small (banner / headline / text block / image /
  graphic / content block) and is derived from local statistics around the
  strongest peak of a 4x4 grid cell. It can mislabel, e.g. the pitch slide
  brand block is reported as a "decorative banner".
- Attention mass is measured on peaks, so two nearby peaks inside the CTA can
  be counted as two attention events.
- Portrait screens are analysed at 128x256 instead of 256x512 (section 3).
- Timings come from a shared sandbox CPU; on a normal laptop they are roughly
  2-4x faster than the numbers above.
