import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ControlPanel from './components/ControlPanel'
import Stage, { type AnalysisResults, type InteractionMode } from './components/Stage'
import BlinkRound from './components/BlinkRound'
import QuickTest from './components/QuickTest'
import { applyPatches, applyStress, type EngineImage, type NormRect, type Patch, type PatchKind } from './engine/saliency'
import { getPreset, presetCtaRect } from './presets/presets'
import { cloneCanvas, drawScaled, loadAnalysisImage, loadImageFile, renderPreset, type LoadedImage } from './imageUtils'
import { ANALYSIS_BOX, analysisSize } from './engine/analysis'
import type { AnalyzeRequest, AnalyzeResponse } from './engine/worker'
import { strings, type Language } from './strings'

type TabId = 'predict' | 'blink' | 'lab'

const TABS: TabId[] = ['predict', 'blink', 'lab']

const IterationLabTab = lazy(() => import('./tabs/IterationLabTab'))

const DEFAULT_PRESET = getPreset('saas-landing')
const DEFAULT_UPLOAD_CTA: NormRect = { x: 0.34, y: 0.62, w: 0.32, h: 0.1 }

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

export default function App() {
  const [language, setLanguage] = useState<Language>(() => navigator.language?.startsWith('ja') ? 'ja' : 'en')
  const [quickOpen, setQuickOpen] = useState(false)
  const copy = strings[language]
  const [tab, setTab] = useState<TabId>('predict')
  const [image, setImage] = useState(() => renderPreset(DEFAULT_PRESET.id))
  const [cta, setCta] = useState(() => presetCtaRect(DEFAULT_PRESET))
  const [patches, setPatches] = useState<Patch[]>([])
  const [mode, setMode] = useState<InteractionMode>('cta')
  const [opacity, setOpacity] = useState(0.65)
  const [showFixations, setShowFixations] = useState<boolean[]>([true, true, true])
  const [split, setSplit] = useState(false)
  const [splitPos, setSplitPos] = useState(0.5)
  const [stress, setStress] = useState(false)
  const [results, setResults] = useState<AnalysisResults | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<keyof typeof copy.errors | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const workerRef = useRef<Worker | null>(null)
  const pending = useRef(new Map<number, (res: AnalyzeResponse) => void>())
  const requestId = useRef(0)
  const presetId = image.source === 'preset' ? image.id : ''

  useEffect(() => {
    document.documentElement.lang = language
    document.title = copy.metaTitle
    document.querySelector('meta[name="description"]')?.setAttribute('content', copy.metaDescription)
  }, [language, copy])

  // worker
  useEffect(() => {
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

  // image sources
  const plainCanvas = useMemo(
    () => image.source === 'preset' ? renderPreset(image.id, 'predict').canvas : cloneCanvas(image.canvas),
    [image],
  )
  const beforeCanvas = useMemo(
    () => buildDisplayCanvas(plainCanvas, [], stress),
    [plainCanvas, stress],
  )
  const afterCanvas = useMemo(
    () => buildDisplayCanvas(plainCanvas, patches, stress),
    [plainCanvas, patches, stress],
  )

  // analysis
  useEffect(() => {
    const worker = workerRef.current
    if (!worker) return
    const id = ++requestId.current
    const callbacks = pending.current
    let cancelled = false
    setBusy(true)

    async function readPixels(source: LoadedImage) {
      if (source.source === 'preset') return loadAnalysisImage(source.id)
      const { width, height, canvas } = source
      const target = analysisSize(width, height)
      const small = drawScaled(canvas, target.width, target.height)
      return small.getContext('2d')!.getImageData(0, 0, small.width, small.height)
    }

    void readPixels(image).then(({ width, height, data }) => {
      if (cancelled) return
      const buffer = data.slice().buffer
      const req: AnalyzeRequest = {
        id,
        image: { width, height, buffer },
        cta,
        patches,
        params: {},
        mapWidth: ANALYSIS_BOX,
        stress: stress ? 'glare' : null,
      }
      callbacks.set(id, (res) => {
        setResults(res)
        setBusy(false)
      })
      worker.postMessage(req, [buffer])
    }).catch(() => {
      if (cancelled) return
      callbacks.delete(id)
      setBusy(false)
      setError('analysisImage')
    })
    return () => {
      cancelled = true
      callbacks.delete(id)
    }
  }, [image, cta, patches, stress])

  const handleFile = useCallback(async (file: File) => {
    setError(null)
    try {
      const loaded = await loadImageFile(file)
      setImage(loaded)
      setResults(null)
      setCta(DEFAULT_UPLOAD_CTA)
      setPatches([])
      setMode('cta')
    } catch {
      setError('file')
    }
  }, [])

  // paste support
  useEffect(() => {
    if (quickOpen) return
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) {
            event.preventDefault()
            void handleFile(file)
            return
          }
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  const handlePreset = useCallback((id: string) => {
    setError(null)
    const preset = getPreset(id)
    setImage(renderPreset(preset.id))
    setResults(null)
    setCta(presetCtaRect(preset))
    setPatches([])
    setMode('cta')
  }, [])

  const handleAddPatch = useCallback((kind: PatchKind, rect: NormRect) => {
    setPatches((prev) => [
      ...prev,
      { id: kind + '-' + Date.now().toString(36) + '-' + prev.length, kind, rect },
    ])
  }, [])

  const handleResetCta = useCallback(() => {
    if (presetId) {
      const preset = getPreset(presetId)
      setCta(presetCtaRect(preset))
    } else {
      setCta(DEFAULT_UPLOAD_CTA)
    }
  }, [presetId])

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const dir = e.key === 'ArrowRight' ? 1 : -1
    const next = (index + dir + TABS.length) % TABS.length
    const target = document.getElementById('tab-' + TABS[next]) as HTMLButtonElement | null
    target?.focus()
    setTab(TABS[next])
  }

  const preset = presetId ? getPreset(presetId) : null
  const ctaLabel = preset ? copy.predict.presets[preset.id]?.ctaLabel ?? preset.ctaLabel : copy.predict.controls.uploadCta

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
          <QuickTest copy={copy} onExit={() => setQuickOpen(false)} />
        </main>
      ) : (
        <>
          <div className="mx-auto w-full max-w-[1400px] px-4 py-5">
            <section aria-label={copy.quick.title} className="flex flex-col items-start gap-3 rounded-2xl border border-accent/30 bg-panel px-4 py-4 sm:flex-row sm:items-center sm:px-5">
              <button
                type="button"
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
              <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm text-rose-200">
                {copy.errors[error]}
              </div>
            )}

            {tab === 'predict' && (
              <div id="panel-predict" role="tabpanel" aria-labelledby="tab-predict" className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
                <section aria-label={copy.predict.canvasSection} className="min-w-0 space-y-3">
                  <div className="rounded-2xl border border-edge bg-panel/60 p-3 sm:p-4">
                    <Stage
                      copy={copy.predict.stage}
                      image={image}
                      baseCanvas={beforeCanvas}
                      afterCanvas={afterCanvas}
                      results={results}
                      cta={cta}
                      onCtaChange={setCta}
                      patches={patches}
                      mode={mode}
                      onAddPatch={handleAddPatch}
                      opacity={opacity}
                      showFixations={showFixations}
                      split={split}
                      splitPos={splitPos}
                      onSplitPosChange={setSplitPos}
                      onFileDrop={(file) => void handleFile(file)}
                      busy={busy}
                    />
                    <p className="mt-3 text-xs text-slate-500">{copy.predict.hints[mode]}</p>
                  </div>
                  <div className="rounded-2xl border border-edge bg-panel/40 px-4 py-3 text-xs text-slate-400">
                    <h2 className="font-semibold text-slate-200">{copy.predict.howTitle}</h2>
                    <p className="mt-1">{copy.predict.howBody}</p>
                  </div>
                </section>

                <aside
                  aria-label={copy.predict.controlsSection}
                  className="h-[calc(100vh-13rem)] min-h-[420px] overflow-hidden rounded-2xl border border-edge bg-panel/60 lg:sticky lg:top-4"
                >
                  <ControlPanel
                    copy={copy.predict}
                    results={results}
                    cta={cta}
                    ctaLabel={ctaLabel}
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
                    onRemovePatch={(id) => setPatches((prev) => prev.filter((p) => p.id !== id))}
                    onClearPatches={() => setPatches([])}
                    stress={stress}
                    onStressChange={setStress}
                    split={split}
                    onSplitChange={setSplit}
                    busy={busy}
                  />
                </aside>
              </div>
            )}

            {tab === 'blink' && (
              <div id="panel-blink" role="tabpanel" aria-labelledby="tab-blink">
                <BlinkRound key={image.id} image={image} copy={copy} />
              </div>
            )}

            {tab === 'lab' && (
              <div id="panel-lab" role="tabpanel" aria-labelledby="tab-lab">
                <Suspense fallback={<p role="status" className="text-sm text-slate-300">{copy.lab.loading}</p>}>
                  <IterationLabTab copy={copy} />
                </Suspense>
              </div>
            )}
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
