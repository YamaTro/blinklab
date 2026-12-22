import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import BlinkRound from './components/BlinkRound'
import ComparisonPanel, { type PairEditSide } from './components/ComparisonPanel'
import ControlPanel from './components/ControlPanel'
import FactorBreakdown from './components/FactorBreakdown'
import VerificationPresets from './components/VerificationPresets'
import DecisionReportExport, {
  type DecisionReportRestorePayload,
} from './components/DecisionReportExport'
import QuickTest from './components/QuickTest'
import type { AnalysisResults, InteractionMode } from './components/Stage'
import {
  buildDecisionReport,
  computeAnalysisInputDigest,
  type DecisionReportV1,
} from './data/decisionReport'
import { studyModels } from './data/iterationEvidence'
import { ANALYSIS_BOX } from './engine/analysis'
import {
  buildComparisonMetrics,
  checkFramingAlignment,
  createRevisionTracker,
  type ComparisonMode,
  type ComparisonViewMode,
} from './engine/comparison'
import {
  applyPatches,
  applyStress,
  type EngineImage,
  type NormRect,
  type Patch,
  type PatchKind,
} from './engine/saliency'
import type { HeatPalette } from './engine/heatmap'
import type { AnalyzeRequest, AnalyzeResponse } from './engine/worker'
import {
  cloneCanvas,
  loadAnalysisImage,
  loadBundledScreen,
  loadImageFile,
  loadImagePair,
  readAnalysisEngineImage,
  readAnalysisPixels,
  renderPreset,
  type LoadedImage,
} from './imageUtils'
import { getPreset, presetCtaRect } from './presets/presets'
import {
  evaluateVerificationPreset,
  getVerificationPreset,
  verificationImageSide,
  verificationRois,
} from './presets/verificationPresets'
import { strings, type Language } from './strings'

type TabId = 'predict' | 'blink' | 'lab'

const TABS: TabId[] = ['predict', 'blink', 'lab']

const IterationLabTab = lazy(() => import('./tabs/IterationLabTab'))

const DEFAULT_PRESET = getPreset('saas-landing')
const DEFAULT_UPLOAD_CTA: NormRect = { x: 0.34, y: 0.62, w: 0.32, h: 0.1 }

function defaultCtaForImage(img: LoadedImage): NormRect {
  if (img.source === 'preset') {
    return presetCtaRect(getPreset(img.id))
  }
  return verificationImageSide(img.id)?.cta ?? { ...DEFAULT_UPLOAD_CTA }
}

/**
 * Synchronous revision key for the active comparison inputs. Kept as a pure
 * helper so the Decision Report restore path can compute the exact key of
 * the state it is about to apply.
 */
function buildInputKey(input: {
  compareMode: ComparisonMode
  before: LoadedImage
  after: LoadedImage
  beforeCta: NormRect
  afterCta: NormRect
  patches: readonly Patch[]
  stress: boolean
}): string {
  return JSON.stringify({
    compareMode: input.compareMode,
    beforeToken: input.before.token ?? input.before.id,
    afterToken: input.after.token ?? input.after.id,
    beforeCta: input.beforeCta,
    afterCta: input.afterCta,
    patches: input.patches,
    stress: input.stress,
  })
}

function toDisplayBaseCanvas(img: LoadedImage): HTMLCanvasElement {
  return img.source === 'preset'
    ? renderPreset(img.id, 'predict').canvas
    : cloneCanvas(img.canvas)
}

function buildDisplayCanvas(
  source: HTMLCanvasElement,
  patches: Patch[],
  stress: boolean,
): HTMLCanvasElement {
  const srcCtx = source.getContext('2d')
  if (!srcCtx) return source
  const raw = srcCtx.getImageData(0, 0, source.width, source.height)
  let img: EngineImage = { width: source.width, height: source.height, data: raw.data }
  if (stress) img = applyStress(img, 'glare')
  img = applyPatches(img, patches)
  const out = document.createElement('canvas')
  out.width = source.width
  out.height = source.height
  const ctx = out.getContext('2d')
  if (!ctx) return source
  const idata = ctx.createImageData(source.width, source.height)
  idata.data.set(img.data)
  ctx.putImageData(idata, 0, 0)
  return out
}

interface SettledAnalysis {
  revision: number
  inputKey: string
  results: AnalysisResults
}

export default function App() {
  const [language, setLanguage] = useState<Language>(() =>
    typeof navigator !== 'undefined' && navigator.language?.startsWith('ja') ? 'ja' : 'en',
  )
  const [quickOpen, setQuickOpen] = useState(false)
  const copy = strings[language]
  const [tab, setTab] = useState<TabId>('predict')

  // Primary single-screen state (used by Current patches, Model v1 vs v2, and Blink Test)
  const [image, setImage] = useState<LoadedImage>(() => renderPreset(DEFAULT_PRESET.id))
  const [cta, setCta] = useState<NormRect>(() => presetCtaRect(DEFAULT_PRESET))
  const [patches, setPatches] = useState<Patch[]>([])
  const [mode, setMode] = useState<InteractionMode>('cta')

  // Compare & two-screenshot state
  const [compareMode, setCompareMode] = useState<ComparisonMode>('patches')
  const [viewMode, setViewMode] = useState<ComparisonViewMode>('side-by-side')
  const [pairBeforeImage, setPairBeforeImage] = useState<LoadedImage>(() =>
    renderPreset(DEFAULT_PRESET.id),
  )
  const [pairAfterImage, setPairAfterImage] = useState<LoadedImage>(() =>
    renderPreset(DEFAULT_PRESET.id),
  )
  const [pairBeforeCta, setPairBeforeCta] = useState<NormRect>(() => presetCtaRect(DEFAULT_PRESET))
  const [pairAfterCta, setPairAfterCta] = useState<NormRect>(() => presetCtaRect(DEFAULT_PRESET))
  const [pairEditSide, setPairEditSide] = useState<PairEditSide>('after')
  const [sameFramingConfirmed, setSameFramingConfirmed] = useState(false)
  const [verification, setVerification] = useState<{ id: string; inputKey: string } | null>(null)
  const [loadingPreset, setLoadingPreset] = useState<string | null>(null)

  // Shared presentation & stress state
  const [opacity, setOpacity] = useState(0.65)
  const [showFixations, setShowFixations] = useState<boolean[]>([true, true, true])
  const [splitPos, setSplitPos] = useState(0.5)
  const [stress, setStress] = useState(false)
  // CVD-friendly Cividis is the default heatmap ramp; the original ramp stays selectable.
  const [palette, setPalette] = useState<HeatPalette>('cividis')

  // Settled worker results & revision protection
  const [settled, setSettled] = useState<SettledAnalysis | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<keyof typeof copy.errors | null>(null)

  // SHA-256 analysis input digests for the Decision Report, computed over the
  // exact working RGBA buffers the worker scored (before stress and patches)
  const [analysisDigests, setAnalysisDigests] = useState<{
    results: AnalysisResults
    before: string
    after: string
  } | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const quickStartRef = useRef<HTMLButtonElement>(null)
  const workerRef = useRef<Worker | null>(null)
  const pending = useRef(new Map<number, (res: AnalyzeResponse) => void>())
  const revisionTracker = useRef(createRevisionTracker())
  const inputKeyRef = useRef('')
  const imageLoadRevision = useRef(0)

  const beginImageLoad = useCallback(() => {
    setLoadingPreset(null)
    setError(null)
    return ++imageLoadRevision.current
  }, [])

  const presetId = image.source === 'preset' ? image.id : ''

  useEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.lang = language
    document.title = copy.metaTitle
    document.querySelector('meta[name="description"]')?.setAttribute('content', copy.metaDescription)
  }, [language, copy])

  // Web Worker lifecycle
  useEffect(() => {
    if (typeof Worker === 'undefined') return
    const worker = new Worker(new URL('./engine/worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<AnalyzeResponse>) => {
      const cb = pending.current.get(event.data.id)
      if (cb) {
        pending.current.delete(event.data.id)
        cb(event.data)
      }
    }
    worker.onerror = () => {
      setBusy(false)
      setError('worker')
    }
    workerRef.current = worker
    return () => worker.terminate()
  }, [])

  // Active comparison inputs
  const activeBeforeImage = compareMode === 'pair' ? pairBeforeImage : image
  const activeAfterImage = compareMode === 'pair' ? pairAfterImage : image
  const activeBeforeCta = compareMode === 'pair' ? pairBeforeCta : cta
  const activeAfterCta = compareMode === 'pair' ? pairAfterCta : cta
  const activePatches = useMemo(
    () => (compareMode === 'patches' ? patches : []),
    [compareMode, patches],
  )

  const autoAlignedPair =
    compareMode === 'pair' &&
    pairBeforeImage.source === 'preset' &&
    pairAfterImage.source === 'preset' &&
    pairBeforeImage.id === pairAfterImage.id

  // Synchronous input revision key prevents even a 1-frame stale heatmap or delta display
  const inputKey = useMemo(
    () =>
      buildInputKey({
        compareMode,
        before: activeBeforeImage,
        after: activeAfterImage,
        beforeCta: activeBeforeCta,
        afterCta: activeAfterCta,
        patches: activePatches,
        stress,
      }),
    [
      compareMode,
      activeBeforeImage,
      activeAfterImage,
      activeBeforeCta,
      activeAfterCta,
      activePatches,
      stress,
    ],
  )
  inputKeyRef.current = inputKey

  const selectedPreset = verification?.inputKey === inputKey
    ? getVerificationPreset(verification.id)
    : undefined
  useEffect(() => {
    if (verification && verification.inputKey !== inputKey) setVerification(null)
  }, [verification, inputKey])

  const currentResults = settled && settled.inputKey === inputKey ? settled.results : null
  const isPending = busy || currentResults === null
  const fixtureChecks = useMemo(() => selectedPreset && currentResults
    ? evaluateVerificationPreset(selectedPreset, currentResults.before, currentResults.after)
    : null, [selectedPreset, currentResults])

  const framing = useMemo(
    () =>
      checkFramingAlignment({
        mode: compareMode,
        beforeDisplaySize: [activeBeforeImage.width, activeBeforeImage.height],
        afterDisplaySize: [activeAfterImage.width, activeAfterImage.height],
        beforeMapSize: currentResults
          ? [currentResults.before.mapWidth, currentResults.before.mapHeight]
          : null,
        afterMapSize: currentResults
          ? [currentResults.after.mapWidth, currentResults.after.mapHeight]
          : null,
        sameFramingConfirmed,
        autoAlignedPair,
        analysisBox: ANALYSIS_BOX,
      }),
    [
      compareMode,
      activeBeforeImage.width,
      activeBeforeImage.height,
      activeAfterImage.width,
      activeAfterImage.height,
      currentResults,
      sameFramingConfirmed,
      autoAlignedPair,
    ],
  )

  // Fall back to Side by side automatically whenever framing alignment is lost
  useEffect(() => {
    if (!framing.aligned && viewMode !== 'side-by-side') {
      setViewMode('side-by-side')
    }
  }, [framing.aligned, viewMode])

  const comparisonMetrics = useMemo(() => {
    if (!currentResults) return null
    return buildComparisonMetrics({
      before: currentResults.before,
      after: currentResults.after,
      beforeCta: activeBeforeCta,
      afterCta: activeAfterCta,
      beforeThiefGrid: currentResults.beforeThiefGrid,
      afterThiefGrid: currentResults.afterThiefGrid,
      aligned: framing.aligned,
    })
  }, [currentResults, activeBeforeCta, activeAfterCta, framing.aligned])

  // Recompute the SHA-256 analysis input digest for each side of the settled
  // revision so the exported report can be re-attached and replayed later.
  useEffect(() => {
    if (!currentResults) {
      setAnalysisDigests(null)
      return
    }
    let cancelled = false
    const run = async () => {
      const [beforePixels, afterPixels] = await Promise.all([
        readAnalysisEngineImage(activeBeforeImage),
        readAnalysisEngineImage(activeAfterImage),
      ])
      const [beforeDigest, afterDigest] = await Promise.all([
        computeAnalysisInputDigest(beforePixels),
        computeAnalysisInputDigest(afterPixels),
      ])
      if (cancelled) return
      setAnalysisDigests({ results: currentResults, before: beforeDigest, after: afterDigest })
    }
    void run().catch(() => {
      if (!cancelled) setAnalysisDigests(null)
    })
    return () => {
      cancelled = true
    }
  }, [currentResults, activeBeforeImage, activeAfterImage])

  // One resolved comparison revision -> one auditable Decision Report snapshot.
  const decisionReport = useMemo<DecisionReportV1 | null>(() => {
    if (!currentResults || !comparisonMetrics || analysisDigests?.results !== currentResults ||
        (selectedPreset && !fixtureChecks)) return null
    try {
      return buildDecisionReport({
        mode: compareMode,
        fixtureId: selectedPreset?.id,
        modelId: 'v2',
        beforeImage: {
          id: activeBeforeImage.id,
          source: activeBeforeImage.source,
          width: activeBeforeImage.width,
          height: activeBeforeImage.height,
        },
        afterImage: {
          id: activeAfterImage.id,
          source: activeAfterImage.source,
          width: activeAfterImage.width,
          height: activeAfterImage.height,
        },
        beforeAnalysisDigest: analysisDigests.before,
        afterAnalysisDigest: analysisDigests.after,
        beforeCta: activeBeforeCta,
        afterCta: activeAfterCta,
        patches: activePatches,
        stress: stress ? 'glare' : null,
        aligned: framing.aligned,
        sameFramingConfirmed,
        autoAlignedPair,
        view: {
          palette,
          opacity,
          mode: viewMode,
          curtainPosition: splitPos,
          showFixations,
        },
        results: currentResults,
        metrics: comparisonMetrics,
        fixtureChecks,
      })
    } catch {
      return null
    }
  }, [
    currentResults,
    comparisonMetrics,
    analysisDigests,
    selectedPreset,
    fixtureChecks,
    compareMode,
    activeBeforeImage,
    activeAfterImage,
    activeBeforeCta,
    activeAfterCta,
    activePatches,
    stress,
    framing.aligned,
    sameFramingConfirmed,
    autoAlignedPair,
    palette,
    opacity,
    viewMode,
    splitPos,
    showFixations,
  ])

  // Display canvases
  const beforePlainCanvas = useMemo(
    () => toDisplayBaseCanvas(activeBeforeImage),
    [activeBeforeImage],
  )
  const afterPlainCanvas = useMemo(
    () =>
      activeAfterImage === activeBeforeImage
        ? beforePlainCanvas
        : toDisplayBaseCanvas(activeAfterImage),
    [activeAfterImage, activeBeforeImage, beforePlainCanvas],
  )
  const beforeCanvas = useMemo(
    () => buildDisplayCanvas(beforePlainCanvas, [], stress),
    [beforePlainCanvas, stress],
  )
  const afterCanvas = useMemo(
    () => buildDisplayCanvas(afterPlainCanvas, activePatches, stress),
    [afterPlainCanvas, activePatches, stress],
  )

  // Worker dispatch with revision + request ID protection and owned ArrayBuffer transfer
  useEffect(() => {
    const worker = workerRef.current
    if (!worker) return
    const ticket = revisionTracker.current.issue(inputKey)
    const callbacks = pending.current
    let cancelled = false
    setBusy(true)

    const stressMode = stress ? 'glare' : null

    const dispatch = async () => {
      if (compareMode === 'pair') {
        const [pixBefore, pixAfter] = await Promise.all([
          readAnalysisPixels(activeBeforeImage),
          readAnalysisPixels(activeAfterImage),
        ])
        if (cancelled) return
        const bufBefore = pixBefore.data.slice().buffer
        const bufAfter = pixAfter.data.slice().buffer
        const req: AnalyzeRequest = {
          id: ticket.id,
          revision: ticket.revision,
          image: { width: pixBefore.width, height: pixBefore.height, buffer: bufBefore },
          secondImage: { width: pixAfter.width, height: pixAfter.height, buffer: bufAfter },
          cta: activeBeforeCta,
          secondCta: activeAfterCta,
          patches: [],
          params: studyModels.v2,
          secondParams: studyModels.v2,
          mapWidth: ANALYSIS_BOX,
          stress: stressMode,
          diagnostics: true,
          namedRois: selectedPreset && verificationRois(selectedPreset),
        }
        callbacks.set(ticket.id, (res) => {
          if (cancelled) return
          if (!revisionTracker.current.accept(res.id, res.revision, inputKeyRef.current)) return
          setSettled({ revision: ticket.revision, inputKey: ticket.inputKey, results: res })
          setBusy(false)
        })
        worker.postMessage(req, [bufBefore, bufAfter])
        return
      }

      const pix = await readAnalysisPixels(activeBeforeImage)
      if (cancelled) return
      const buffer = pix.data.slice().buffer
      const req: AnalyzeRequest =
        compareMode === 'models'
          ? {
              id: ticket.id,
              revision: ticket.revision,
              image: { width: pix.width, height: pix.height, buffer },
              cta: activeBeforeCta,
              patches: [],
              params: studyModels.v1,
              secondParams: studyModels.v2,
              mapWidth: ANALYSIS_BOX,
              stress: stressMode,
              diagnostics: true,
            }
          : {
              id: ticket.id,
              revision: ticket.revision,
              image: { width: pix.width, height: pix.height, buffer },
              cta: activeBeforeCta,
              patches: activePatches,
              params: studyModels.v2,
              mapWidth: ANALYSIS_BOX,
              stress: stressMode,
              diagnostics: true,
            }

      callbacks.set(ticket.id, (res) => {
        if (cancelled) return
        if (!revisionTracker.current.accept(res.id, res.revision, inputKeyRef.current)) return
        setSettled({ revision: ticket.revision, inputKey: ticket.inputKey, results: res })
        setBusy(false)
      })
      worker.postMessage(req, [buffer])
    }

    void dispatch().catch(() => {
      if (cancelled) return
      callbacks.delete(ticket.id)
      setBusy(false)
      setError('analysisImage')
    })

    return () => {
      cancelled = true
      callbacks.delete(ticket.id)
    }
  }, [
    inputKey,
    compareMode,
    activeBeforeImage,
    activeAfterImage,
    activeBeforeCta,
    activeAfterCta,
    activePatches,
    stress,
    selectedPreset,
  ])

  const handleVerificationPreset = useCallback(async (id: string) => {
    const preset = getVerificationPreset(id)
    if (!preset) return
    const revision = beginImageLoad()
    const previousInput = inputKeyRef.current
    setLoadingPreset(id)
    try {
      // The full-resolution screens are the display inputs; the canonical
      // 256 px analysis PNGs are preloaded here so the worker scores exactly the
      // same pixels as the Track B CLI and a missing asset fails fast.
      const [before, after] = await Promise.all([
        loadBundledScreen(preset.before.assetId),
        loadBundledScreen(preset.after.assetId),
        loadAnalysisImage(preset.before.assetId),
        loadAnalysisImage(preset.after.assetId),
      ])
      if (revision !== imageLoadRevision.current || previousInput !== inputKeyRef.current) return
      setPairBeforeImage(before)
      setPairAfterImage(after)
      setPairBeforeCta(preset.before.cta)
      setPairAfterCta(preset.after.cta)
      setPairEditSide('after')
      setCompareMode('pair')
      setViewMode('side-by-side')
      setSameFramingConfirmed(true)
      setSplitPos(0.5)
      setStress(false)
      setPatches([])
      setMode('cta')
      setVerification({
        id,
        inputKey: buildInputKey({
          compareMode: 'pair',
          before,
          after,
          beforeCta: preset.before.cta,
          afterCta: preset.after.cta,
          patches: [],
          stress: false,
        }),
      })
    } catch {
      if (revision === imageLoadRevision.current && previousInput === inputKeyRef.current) {
        setError('verificationPreset')
      }
    } finally {
      if (revision === imageLoadRevision.current) setLoadingPreset(null)
    }
  }, [beginImageLoad])

  const handleFile = useCallback(async (file: File) => {
    const revision = beginImageLoad()
    try {
      const loaded = await loadImageFile(file)
      if (revision !== imageLoadRevision.current) return
      setImage(loaded)
      setCta({ ...DEFAULT_UPLOAD_CTA })
      setPatches([])
      setMode('cta')
      if (compareMode === 'pair') {
        setCompareMode('patches')
      }
    } catch {
      if (revision === imageLoadRevision.current) setError('file')
    }
  }, [beginImageLoad, compareMode])

  const handleLoadBeforeFile = useCallback(async (file: File) => {
    const revision = beginImageLoad()
    try {
      const loaded = await loadImageFile(file)
      if (revision !== imageLoadRevision.current) return
      setPairBeforeImage(loaded)
      setPairBeforeCta({ ...DEFAULT_UPLOAD_CTA })
      setSameFramingConfirmed(false)
      setPairEditSide('before')
    } catch {
      if (revision === imageLoadRevision.current) setError('pairFile')
    }
  }, [beginImageLoad])

  const handleLoadAfterFile = useCallback(async (file: File) => {
    const revision = beginImageLoad()
    try {
      const loaded = await loadImageFile(file)
      if (revision !== imageLoadRevision.current) return
      setPairAfterImage(loaded)
      setPairAfterCta({ ...DEFAULT_UPLOAD_CTA })
      setSameFramingConfirmed(false)
      setPairEditSide('after')
    } catch {
      if (revision === imageLoadRevision.current) setError('pairFile')
    }
  }, [beginImageLoad])

  // Atomic two-file staging: either both decode cleanly or neither side mutates
  const handleLoadPairFiles = useCallback(async (beforeFile: File, afterFile: File) => {
    const revision = beginImageLoad()
    try {
      const [loadedBefore, loadedAfter] = await loadImagePair(beforeFile, afterFile)
      if (revision !== imageLoadRevision.current) return
      setPairBeforeImage(loadedBefore)
      setPairAfterImage(loadedAfter)
      setPairBeforeCta({ ...DEFAULT_UPLOAD_CTA })
      setPairAfterCta({ ...DEFAULT_UPLOAD_CTA })
      setSameFramingConfirmed(false)
      setCompareMode('pair')
    } catch {
      if (revision === imageLoadRevision.current) setError('pairFile')
    }
  }, [beginImageLoad])

  const handleSelectPairPreset = useCallback((side: PairEditSide, id: string) => {
    beginImageLoad()
    const preset = getPreset(id)
    const rendered = renderPreset(preset.id)
    const nextCta = presetCtaRect(preset)
    if (side === 'before') {
      setPairBeforeImage(rendered)
      setPairBeforeCta(nextCta)
    } else {
      setPairAfterImage(rendered)
      setPairAfterCta(nextCta)
    }
    setSameFramingConfirmed(false)
    setPairEditSide(side)
  }, [beginImageLoad])

  // Clipboard paste support
  useEffect(() => {
    if (quickOpen || typeof window === 'undefined') return
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) {
            event.preventDefault()
            if (compareMode === 'pair') {
              if (pairEditSide === 'before') {
                void handleLoadBeforeFile(file)
              } else {
                void handleLoadAfterFile(file)
              }
            } else {
              void handleFile(file)
            }
            return
          }
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [quickOpen, compareMode, pairEditSide, handleFile, handleLoadBeforeFile, handleLoadAfterFile])

  const handlePreset = useCallback((id: string) => {
    beginImageLoad()
    const preset = getPreset(id)
    setImage(renderPreset(preset.id))
    setCta(presetCtaRect(preset))
    setPatches([])
    setMode('cta')
    if (compareMode === 'pair') {
      setCompareMode('patches')
    }
  }, [compareMode, beginImageLoad])

  const handleCompareModeChange = useCallback((nextMode: ComparisonMode) => {
    beginImageLoad()
    if (nextMode !== 'patches') {
      setMode('cta')
    }
    setCompareMode(nextMode)
  }, [beginImageLoad])

  /**
   * Apply a replay-verified Decision Report: the imported configuration is
   * restored and the freshly recomputed results replace the settled snapshot.
   */
  const handleRestoreReport = useCallback((payload: DecisionReportRestorePayload) => {
    beginImageLoad()
    const { report, beforeImage, afterImage, results } = payload
    const nextMode = report.comparison.mode
    const nextStress = report.comparison.stress === 'glare'
    const nextPatches: Patch[] = report.comparison.patches.map((p, index) => ({
      id: `restored-${p.kind}-${index}`,
      kind: p.kind,
      rect: p.rect,
    }))
    const restoredBeforeCta = report.comparison.before.cta ?? DEFAULT_UPLOAD_CTA
    const restoredAfterCta = report.comparison.after.cta ?? DEFAULT_UPLOAD_CTA
    const effectiveAfterCta = nextMode === 'pair' ? restoredAfterCta : restoredBeforeCta

    setCompareMode(nextMode)
    setStress(nextStress)
    setSameFramingConfirmed(report.comparison.aligned)
    setPalette(report.view.palette)
    setOpacity(report.view.opacity)
    setSplitPos(report.view.curtainPosition)
    setShowFixations([
      report.view.showFixations[0],
      report.view.showFixations[1],
      report.view.showFixations[2],
    ])
    setViewMode(report.view.mode)

    if (nextMode === 'pair') {
      setPairBeforeImage(beforeImage)
      setPairAfterImage(afterImage)
      setPairBeforeCta(restoredBeforeCta)
      setPairAfterCta(restoredAfterCta)
    } else {
      setImage(beforeImage)
      setCta(restoredBeforeCta)
      setPatches(nextMode === 'patches' ? nextPatches : [])
    }

    const restoredInputKey = buildInputKey({
      compareMode: nextMode,
      before: beforeImage,
      after: nextMode === 'pair' ? afterImage : beforeImage,
      beforeCta: restoredBeforeCta,
      afterCta: effectiveAfterCta,
      patches: nextMode === 'patches' ? nextPatches : [],
      stress: nextStress,
    })
    const fixture = getVerificationPreset(report.comparison.fixtureId)
    setVerification(fixture ? { id: fixture.id, inputKey: restoredInputKey } : null)
    setSettled({ revision: -1, inputKey: restoredInputKey, results })
  }, [beginImageLoad])

  // Close the Quick Test overlay and return focus to the button that opened it.
  const closeQuickTest = useCallback(() => {
    setQuickOpen(false)
    window.requestAnimationFrame(() => quickStartRef.current?.focus())
  }, [])

  const handleAddPatch = useCallback((kind: PatchKind, rect: NormRect) => {
    setPatches((prev) => [
      ...prev,
      { id: kind + '-' + Date.now().toString(36) + '-' + prev.length, kind, rect },
    ])
  }, [])

  const handleResetCta = useCallback(() => {
    setCta(defaultCtaForImage(image))
  }, [image])

  const handleResetPairBeforeCta = useCallback(() => {
    setPairBeforeCta(defaultCtaForImage(pairBeforeImage))
  }, [pairBeforeImage])

  const handleResetPairAfterCta = useCallback(() => {
    setPairAfterCta(defaultCtaForImage(pairAfterImage))
  }, [pairAfterImage])

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (e.key === 'ArrowRight') next = (index + 1) % TABS.length
    else if (e.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = TABS.length - 1
    else return
    e.preventDefault()
    const target = document.getElementById('tab-' + TABS[next]) as HTMLButtonElement | null
    target?.focus()
    setTab(TABS[next])
  }

  const preset = presetId ? getPreset(presetId) : null
  const ctaLabel = preset
    ? copy.predict.presets[preset.id]?.ctaLabel ?? preset.ctaLabel
    : copy.predict.controls.uploadCta

  return (
    <div className="min-h-full">
      <header className="border-b border-edge bg-ink/70 backdrop-blur">
        <div className={'mx-auto w-full max-w-[1400px] px-4 ' + (quickOpen ? 'py-3' : 'py-5')}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent text-lg font-black text-ink">
                B
              </span>
              <h1 className="text-2xl font-extrabold tracking-tight text-white">BlinkLab</h1>
            </div>
            <div role="group" aria-label={copy.language} className="flex rounded-lg border border-edge bg-panel p-0.5">
              {(['ja', 'en'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  lang={option}
                  aria-pressed={language === option}
                  onClick={() => setLanguage(option)}
                  className={'min-h-10 rounded-md px-2.5 text-sm font-semibold aria-pressed:bg-accent/15 aria-pressed:text-white ' + (language === option ? '' : 'text-slate-400 hover:text-white')}
                >
                  {option === 'ja' ? '日本語' : 'English'}
                </button>
              ))}
            </div>
          </div>
          {!quickOpen && <p className="mt-3 max-w-2xl text-sm text-slate-400">{copy.tagline}</p>}
        </div>
      </header>

      {quickOpen ? (
        <main className="mx-auto w-full max-w-[1400px] px-4 py-4">
          <QuickTest copy={copy} onExit={closeQuickTest} />
        </main>
      ) : (
        <>
          <div className="mx-auto w-full max-w-[1400px] px-4 py-5">
            <section aria-label={copy.quick.title} className="flex flex-col items-start gap-3 rounded-2xl border border-accent/30 bg-panel px-4 py-4 sm:flex-row sm:items-center sm:px-5">
              <button
                type="button"
                ref={quickStartRef}
                onClick={() => setQuickOpen(true)}
                className="min-h-14 w-full rounded-lg bg-accent px-6 py-3.5 text-lg font-bold text-ink hover:bg-sky-300 sm:w-auto"
              >
                {copy.quick.start}
              </button>
              <p className="text-sm font-medium text-slate-300">{copy.quick.about}</p>
            </section>
            <ol className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-400">
              {copy.howTo.map((step, i) => (
                <li key={step}><span className="font-bold text-accent">{i + 1}.</span> {step}</li>
              ))}
            </ol>
          </div>

          <nav className="border-b border-edge bg-ink/40" role="tablist" aria-label={copy.modes}>
            <div className="mx-auto flex w-full max-w-[1400px] flex-wrap gap-1 px-4">
              {TABS.map((id, i) => (
                <button
                  key={id}
                  id={'tab-' + id}
                  role="tab"
                  type="button"
                  aria-selected={tab === id}
                  aria-controls={'panel-' + id}
                  tabIndex={tab === id ? 0 : -1}
                  onClick={() => setTab(id)}
                  onKeyDown={(e) => onTabKeyDown(e, i)}
                  className={
                    'border-b-2 px-3 py-3 text-sm font-semibold transition sm:px-4 ' +
                    (tab === id
                      ? 'border-accent text-white'
                      : 'border-transparent text-slate-400 hover:text-white')
                  }
                >
                  {copy.tabs[id]}
                </button>
              ))}
            </div>
          </nav>

          <main className="mx-auto w-full max-w-[1400px] px-4 py-5">
            {error && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm text-rose-200"
              >
                {copy.errors[error]}
              </div>
            )}

            <div
              id="panel-predict"
              role="tabpanel"
              aria-labelledby="tab-predict"
              hidden={tab !== 'predict'}
              className={tab === 'predict' ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]' : undefined}
            >
              {tab === 'predict' && (
              <>
                <section aria-label={copy.predict.canvasSection} className="min-w-0 space-y-3">
                  <p role="status" className="sr-only">
                    {currentResults
                      ? copy.predict.status.settled(currentResults.after.ctaShare.toFixed(2))
                      : ''}
                  </p>

                  <VerificationPresets
                    copy={copy.predict.verification}
                    selected={selectedPreset}
                    loading={loadingPreset}
                    checks={isPending ? null : fixtureChecks}
                    analysisFailed={error === 'analysisImage' || error === 'worker'}
                    onSelect={(id) => void handleVerificationPreset(id)}
                  />

                  <ComparisonPanel
                    copy={copy.predict}
                    compareMode={compareMode}
                    onCompareModeChange={handleCompareModeChange}
                    viewMode={viewMode}
                    onViewModeChange={setViewMode}
                    framing={framing}
                    sameFramingConfirmed={sameFramingConfirmed}
                    onSameFramingConfirmedChange={setSameFramingConfirmed}
                    beforeImage={activeBeforeImage}
                    afterImage={activeAfterImage}
                    beforeCanvas={beforeCanvas}
                    afterCanvas={afterCanvas}
                    beforeCta={activeBeforeCta}
                    afterCta={activeAfterCta}
                    onBeforeCtaChange={compareMode === 'pair' ? setPairBeforeCta : setCta}
                    onAfterCtaChange={compareMode === 'pair' ? setPairAfterCta : setCta}
                    onResetBeforeCta={compareMode === 'pair' ? handleResetPairBeforeCta : handleResetCta}
                    onResetAfterCta={compareMode === 'pair' ? handleResetPairAfterCta : handleResetCta}
                    pairEditSide={pairEditSide}
                    onPairEditSideChange={setPairEditSide}
                    onLoadBeforeFile={(file) => void handleLoadBeforeFile(file)}
                    onLoadAfterFile={(file) => void handleLoadAfterFile(file)}
                    onLoadPairFiles={(beforeFile, afterFile) => void handleLoadPairFiles(beforeFile, afterFile)}
                    onSelectPairPreset={handleSelectPairPreset}
                    patches={activePatches}
                    toolMode={mode}
                    onAddPatch={handleAddPatch}
                    onSingleFileDrop={(file) => void handleFile(file)}
                    opacity={opacity}
                    showFixations={showFixations}
                    splitPos={splitPos}
                    onSplitPosChange={setSplitPos}
                    results={currentResults}
                    metrics={comparisonMetrics}
                    pending={isPending}
                    palette={palette}
                  />

                  <FactorBreakdown
                    copy={copy.predict.factors}
                    beforeLabel={copy.predict.stage.before}
                    afterLabel={copy.predict.stage.after}
                    results={isPending ? null : currentResults}
                    fixedCell={comparisonMetrics?.fixedThiefCell ?? null}
                  />

                  <DecisionReportExport
                    copy={copy.predict.report}
                    report={decisionReport}
                    pending={isPending}
                    beforeCanvas={beforeCanvas}
                    afterCanvas={afterCanvas}
                    onRestore={handleRestoreReport}
                  />

                  <div className="rounded-2xl border border-edge bg-panel/40 px-4 py-3 text-xs text-slate-400">
                    <h2 className="font-semibold text-slate-200">{copy.predict.howTitle}</h2>
                    <p className="mt-1">{copy.predict.howBody}</p>
                  </div>
                </section>

                <aside
                  aria-label={copy.predict.controlsSection}
                  className="min-w-0 rounded-2xl border border-edge bg-panel/60 lg:sticky lg:top-4 lg:max-h-[calc(100vh-4rem)] lg:self-start lg:overflow-y-auto"
                >
                  <ControlPanel
                    copy={copy.predict}
                    compareMode={compareMode}
                    onSwitchToPatches={() => handleCompareModeChange('patches')}
                    compareTableVisible
                    results={currentResults}
                    cta={cta}
                    ctaLabel={ctaLabel}
                    onCtaChange={setCta}
                    pairBeforeCta={pairBeforeCta}
                    pairAfterCta={pairAfterCta}
                    onPairBeforeCtaChange={setPairBeforeCta}
                    onPairAfterCtaChange={setPairAfterCta}
                    onResetPairBeforeCta={handleResetPairBeforeCta}
                    onResetPairAfterCta={handleResetPairAfterCta}
                    palette={palette}
                    onPaletteChange={setPalette}
                    presetId={presetId}
                    onPresetChange={handlePreset}
                    onUploadClick={() => fileInputRef.current?.click()}
                    onResetCta={handleResetCta}
                    opacity={opacity}
                    onOpacityChange={setOpacity}
                    showFixations={showFixations}
                    onToggleFixation={(i) =>
                      setShowFixations((prev) => prev.map((v, idx) => (idx === i ? !v : v)))
                    }
                    mode={mode}
                    onModeChange={setMode}
                    patches={patches}
                    onAddPatch={handleAddPatch}
                    onRemovePatch={(id) => setPatches((prev) => prev.filter((p) => p.id !== id))}
                    onClearPatches={() => setPatches([])}
                    stress={stress}
                    onStressChange={setStress}
                    split={viewMode === 'curtain'}
                    onSplitChange={(checked) => setViewMode(checked ? 'curtain' : 'side-by-side')}
                    busy={isPending}
                  />
                </aside>
              </>
              )}
            </div>

            <div id="panel-blink" role="tabpanel" aria-labelledby="tab-blink" hidden={tab !== 'blink'}>
              {tab === 'blink' && (
                <BlinkRound key={image.id} image={image} copy={copy} />
              )}
            </div>

            <div id="panel-lab" role="tabpanel" aria-labelledby="tab-lab" hidden={tab !== 'lab'}>
              {tab === 'lab' && (
                <Suspense fallback={<p role="status" className="text-sm text-slate-300">{copy.lab.loading}</p>}>
                  <IterationLabTab copy={copy} />
                </Suspense>
              )}
            </div>
          </main>
          <footer className="mx-auto w-full max-w-[1400px] border-t border-edge px-4 py-4 text-xs text-slate-400">
            {copy.footer}
          </footer>
        </>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files && e.target.files[0]
          if (file) void handleFile(file)
          e.target.value = ''
        }}
      />
    </div>
  )
}
