import { useRef } from 'react'
import {
  parseThiefLabel,
  type ComparisonMetrics,
  type ComparisonMode,
  type ComparisonViewMode,
  type FramingCheckResult,
} from '../engine/comparison'
import type { HeatPalette } from '../engine/heatmap'
import type { NormRect, Patch, PatchKind, ThiefInfo } from '../engine/saliency'
import type { LoadedImage } from '../imageUtils'
import { PRESETS } from '../presets/presets'
import type { Copy } from '../strings'
import Stage, { type AnalysisResults, type InteractionMode } from './Stage'

export type PairEditSide = 'before' | 'after'

interface ComparisonPanelProps {
  copy: Copy['predict']
  compareMode: ComparisonMode
  onCompareModeChange: (mode: ComparisonMode) => void
  viewMode: ComparisonViewMode
  onViewModeChange: (view: ComparisonViewMode) => void
  framing: FramingCheckResult
  sameFramingConfirmed: boolean
  onSameFramingConfirmedChange: (confirmed: boolean) => void
  beforeImage: LoadedImage
  afterImage: LoadedImage
  beforeCanvas: HTMLCanvasElement
  afterCanvas: HTMLCanvasElement
  beforeCta: NormRect | null
  afterCta: NormRect | null
  onBeforeCtaChange: (rect: NormRect) => void
  onAfterCtaChange: (rect: NormRect) => void
  onResetBeforeCta: () => void
  onResetAfterCta: () => void
  pairEditSide: PairEditSide
  onPairEditSideChange: (side: PairEditSide) => void
  onLoadBeforeFile: (file: File) => void
  onLoadAfterFile: (file: File) => void
  onLoadPairFiles: (beforeFile: File, afterFile: File) => void
  onSelectPairPreset: (side: PairEditSide, presetId: string) => void
  patches: Patch[]
  toolMode: InteractionMode
  onAddPatch: (kind: PatchKind, rect: NormRect) => void
  onSingleFileDrop: (file: File) => void
  opacity: number
  showFixations: boolean[]
  splitPos: number
  onSplitPosChange: (pos: number) => void
  results: AnalysisResults | null
  metrics: ComparisonMetrics | null
  pending: boolean
  palette?: HeatPalette
}

const COMPARE_MODES: readonly ComparisonMode[] = ['patches', 'pair', 'models']
const VIEW_MODES: readonly ComparisonViewMode[] = ['side-by-side', 'curtain', 'difference']

function formatPct(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return `${value.toFixed(digits)}%`
}

function formatSignedPp(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '—'
  const threshold = 0.5 * Math.pow(10, -digits)
  const clean = Math.abs(value) < threshold ? 0 : value
  if (clean > 0) return `+${clean.toFixed(digits)} pp`
  if (clean < 0) return `${clean.toFixed(digits)} pp`
  return `${(0).toFixed(digits)} pp`
}

function formatSignedNum(value: number, digits = 1): string {
  const threshold = 0.5 * Math.pow(10, -digits)
  const clean = Math.abs(value) < threshold ? 0 : value
  if (clean > 0) return `+${clean.toFixed(digits)}`
  return clean.toFixed(digits)
}

function polarityClass(
  value: number | null,
  favorableDirection: 'positive' | 'negative',
  digits = 2,
): string {
  if (value === null || !Number.isFinite(value)) return 'text-slate-400'
  const threshold = 0.5 * Math.pow(10, -digits)
  if (Math.abs(value) < threshold) return 'text-slate-300'
  const isFavorable = favorableDirection === 'positive' ? value > 0 : value < 0
  return isFavorable ? 'text-emerald-300' : 'text-rose-300'
}

export default function ComparisonPanel(props: ComparisonPanelProps) {
  const {
    copy,
    compareMode,
    onCompareModeChange,
    viewMode,
    onViewModeChange,
    framing,
    sameFramingConfirmed,
    onSameFramingConfirmedChange,
    beforeImage,
    afterImage,
    beforeCanvas,
    afterCanvas,
    beforeCta,
    afterCta,
    onBeforeCtaChange,
    onAfterCtaChange,
    onResetBeforeCta,
    onResetAfterCta,
    pairEditSide,
    onPairEditSideChange,
    onLoadBeforeFile,
    onLoadAfterFile,
    onLoadPairFiles,
    onSelectPairPreset,
    patches,
    toolMode,
    onAddPatch,
    onSingleFileDrop,
    opacity,
    showFixations,
    splitPos,
    onSplitPosChange,
    results,
    metrics,
    pending,
    palette = 'cividis',
  } = props

  const c = copy.compare
  const beforeInputRef = useRef<HTMLInputElement>(null)
  const afterInputRef = useRef<HTMLInputElement>(null)
  const pairInputRef = useRef<HTMLInputElement>(null)

  const effectiveView: ComparisonViewMode =
    !framing.aligned && viewMode !== 'side-by-side' ? 'side-by-side' : viewMode

  const allowPatches = compareMode === 'patches'
  const curtainPct = Math.round(splitPos * 100)

  const formatThiefCell = (thief: ThiefInfo | null): string => {
    if (!thief) return c.table.noThief
    const parsed = parseThiefLabel(thief.label)
    return c.table.thiefFormat(parsed.kind, parsed.position, thief.share.toFixed(1))
  }

  const combinedEditableCta =
    compareMode === 'pair'
      ? pairEditSide === 'before'
        ? beforeCta
        : afterCta
      : afterCta
  const combinedOnCtaChange =
    compareMode === 'pair'
      ? pairEditSide === 'before'
        ? onBeforeCtaChange
        : onAfterCtaChange
      : onAfterCtaChange
  const combinedSecondaryCta =
    compareMode === 'pair'
      ? pairEditSide === 'before'
        ? afterCta
        : beforeCta
      : null
  const combinedCtaLabel =
    compareMode === 'pair'
      ? pairEditSide === 'before'
        ? copy.stage.goalBefore
        : copy.stage.goalAfter
      : copy.stage.goal
  const combinedSecondaryLabel =
    compareMode === 'pair'
      ? pairEditSide === 'before'
        ? copy.stage.goalAfter
        : copy.stage.goalBefore
      : undefined

  return (
    <div className="min-w-0 space-y-3">
      {/* Comparison framing & mode/view controls */}
      <div className="rounded-2xl border border-edge bg-panel/60 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-white">{c.title}</h2>
              <span className="inline-flex items-center rounded-full border border-sky-400/40 bg-sky-400/10 px-2.5 py-0.5 text-[11px] font-semibold text-sky-200">
                {c.upgradedBadge}
              </span>
            </div>
            <p className="max-w-3xl text-xs leading-relaxed text-slate-300">
              {c.upgradedSummary}
            </p>
          </div>
          <p className="rounded-lg border border-edge bg-ink/60 px-2.5 py-1.5 text-[11px] font-medium text-slate-300">
            {c.scope[compareMode]}
          </p>
        </div>

        <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div
            role="group"
            aria-label={c.modeLabel}
            className="flex flex-wrap gap-1.5 rounded-xl border border-edge bg-ink/60 p-1"
          >
            {COMPARE_MODES.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={compareMode === m}
                onClick={() => onCompareModeChange(m)}
                className={
                  'min-h-10 rounded-lg px-3 py-1.5 text-xs font-semibold transition ' +
                  (compareMode === m
                    ? 'bg-accent text-ink shadow-sm'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white')
                }
              >
                {c.modes[m]}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label={c.viewLabel}
            className="flex flex-wrap gap-1.5 rounded-xl border border-edge bg-ink/60 p-1"
          >
            {VIEW_MODES.map((v) => {
              const disabled = v !== 'side-by-side' && !framing.aligned
              const active = effectiveView === v
              return (
                <button
                  key={v}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => onViewModeChange(v)}
                  className={
                    'min-h-10 rounded-lg px-3 py-1.5 text-xs font-semibold transition ' +
                    (disabled
                      ? 'cursor-not-allowed text-slate-600'
                      : active
                        ? 'bg-sky-400/20 text-white ring-1 ring-sky-400/60'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white')
                  }
                >
                  {c.views[v]}
                </button>
              )
            })}
          </div>
        </div>

        {/* Mode-specific controls & disclosures */}
        {compareMode === 'patches' && (
          <div className="mt-3 space-y-1 rounded-xl border border-edge bg-ink/40 px-3 py-2 text-xs text-slate-300">
            <p>{c.patchesHint(patches.length)}</p>
            {beforeImage.source === 'preset' && (
              <p className="text-[11px] text-slate-400">{c.patchesPresetNote}</p>
            )}
          </div>
        )}

        {compareMode === 'models' && (
          <div className="mt-3 rounded-xl border border-sky-400/25 bg-sky-950/30 px-3 py-2 text-xs leading-relaxed text-slate-200">
            {c.modelsNote}
          </div>
        )}

        {compareMode === 'pair' && (
          <div className="mt-3 space-y-2.5 rounded-xl border border-edge bg-ink/45 p-3">
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {/* Before screenshot slot */}
              <div className="min-w-0 space-y-2 rounded-lg border border-edge bg-panel/70 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{c.pairControls.beforeSlot}</span>
                  <span className="truncate font-mono text-[11px] text-slate-400">
                    {c.pairControls.dimensions(
                      beforeImage.width,
                      beforeImage.height,
                      results?.before.mapWidth ?? framing.expectedBeforeMapSize[0],
                      results?.before.mapHeight ?? framing.expectedBeforeMapSize[1],
                    )}
                  </span>
                </div>
                <p className="truncate text-xs text-slate-300" title={beforeImage.label}>
                  {copy.presets[beforeImage.id]?.name ?? beforeImage.label}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => beforeInputRef.current?.click()}
                    className="min-h-10 rounded-lg border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent/25"
                  >
                    {c.pairControls.loadBefore}
                  </button>
                  <button
                    type="button"
                    onClick={onResetBeforeCta}
                    className="min-h-10 rounded-lg border border-edge bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-500 hover:text-white"
                  >
                    {c.pairControls.resetBeforeCta}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="mr-1 text-[11px] text-slate-400">{c.pairControls.usePreset}</span>
                  {PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onSelectPairPreset('before', p.id)}
                      className={
                        'min-h-10 rounded border px-2 py-1 text-[11px] font-medium transition ' +
                        (beforeImage.source === 'preset' && beforeImage.id === p.id
                          ? 'border-accent bg-accent/15 text-white'
                          : 'border-edge bg-white/5 text-slate-300 hover:text-white')
                      }
                    >
                      {copy.presets[p.id]?.name ?? p.name}
                    </button>
                  ))}
                </div>
              </div>

              {/* After screenshot slot */}
              <div className="min-w-0 space-y-2 rounded-lg border border-edge bg-panel/70 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{c.pairControls.afterSlot}</span>
                  <span className="truncate font-mono text-[11px] text-slate-400">
                    {c.pairControls.dimensions(
                      afterImage.width,
                      afterImage.height,
                      results?.after.mapWidth ?? framing.expectedAfterMapSize[0],
                      results?.after.mapHeight ?? framing.expectedAfterMapSize[1],
                    )}
                  </span>
                </div>
                <p className="truncate text-xs text-slate-300" title={afterImage.label}>
                  {copy.presets[afterImage.id]?.name ?? afterImage.label}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => afterInputRef.current?.click()}
                    className="min-h-10 rounded-lg border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent/25"
                  >
                    {c.pairControls.loadAfter}
                  </button>
                  <button
                    type="button"
                    onClick={onResetAfterCta}
                    className="min-h-10 rounded-lg border border-edge bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-500 hover:text-white"
                  >
                    {c.pairControls.resetAfterCta}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="mr-1 text-[11px] text-slate-400">{c.pairControls.usePreset}</span>
                  {PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onSelectPairPreset('after', p.id)}
                      className={
                        'min-h-10 rounded border px-2 py-1 text-[11px] font-medium transition ' +
                        (afterImage.source === 'preset' && afterImage.id === p.id
                          ? 'border-accent bg-accent/15 text-white'
                          : 'border-edge bg-white/5 text-slate-300 hover:text-white')
                      }
                    >
                      {copy.presets[p.id]?.name ?? p.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 border-t border-edge pt-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => pairInputRef.current?.click()}
                  className="min-h-10 rounded-lg border border-edge bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-accent hover:text-white"
                >
                  {c.pairControls.loadPair}
                </button>
                <span className="text-[11px] text-slate-400">{c.pairControls.loadPairHint}</span>
              </div>

              {framing.dimensionsCompatible && framing.requiresConfirmation && (
                <label className="flex min-h-10 items-center gap-2 rounded-lg border border-edge bg-panel/80 px-3 py-1.5 text-xs font-medium text-slate-200">
                  <input
                    type="checkbox"
                    checked={sameFramingConfirmed}
                    onChange={(e) => onSameFramingConfirmedChange(e.target.checked)}
                    className="h-4 w-4 accent-accent"
                  />
                  <span>{c.pairControls.confirmFraming}</span>
                </label>
              )}
            </div>

            {!framing.dimensionsCompatible && (
              <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {c.pairControls.framingMismatch}
              </p>
            )}
            {framing.dimensionsCompatible && framing.requiresConfirmation && !sameFramingConfirmed && (
              <p className="text-[11px] text-slate-400">
                {c.pairControls.framingUnconfirmed}
              </p>
            )}

            {effectiveView !== 'side-by-side' && (
              <div
                role="group"
                aria-label={c.pairControls.activeCtaTarget}
                className="flex flex-wrap items-center gap-2 pt-1"
              >
                <span className="text-xs text-slate-400">{c.pairControls.activeCtaTarget}:</span>
                <button
                  type="button"
                  aria-pressed={pairEditSide === 'before'}
                  onClick={() => onPairEditSideChange('before')}
                  className={
                    'min-h-9 rounded-lg border px-2.5 py-1 text-xs font-semibold ' +
                    (pairEditSide === 'before'
                      ? 'border-accent bg-accent/15 text-white'
                      : 'border-edge bg-white/5 text-slate-300 hover:text-white')
                  }
                >
                  {c.pairControls.editBeforeCta}
                </button>
                <button
                  type="button"
                  aria-pressed={pairEditSide === 'after'}
                  onClick={() => onPairEditSideChange('after')}
                  className={
                    'min-h-9 rounded-lg border px-2.5 py-1 text-xs font-semibold ' +
                    (pairEditSide === 'after'
                      ? 'border-accent bg-accent/15 text-white'
                      : 'border-edge bg-white/5 text-slate-300 hover:text-white')
                  }
                >
                  {c.pairControls.editAfterCta}
                </button>
              </div>
            )}

            <input
              ref={beforeInputRef}
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) onLoadBeforeFile(file)
                e.target.value = ''
              }}
            />
            <input
              ref={afterInputRef}
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) onLoadAfterFile(file)
                e.target.value = ''
              }}
            />
            <input
              ref={pairInputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files
                if (files && files.length >= 2) {
                  onLoadPairFiles(files[0], files[1])
                } else if (files && files.length === 1) {
                  onLoadBeforeFile(files[0])
                }
                e.target.value = ''
              }}
            />
          </div>
        )}

        {/* Stage viewport(s) */}
        <div className="mt-3">
          {effectiveView === 'side-by-side' ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="text-xs font-semibold text-slate-200">
                    {c.paneBefore[compareMode]}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {beforeImage.width}×{beforeImage.height}
                  </span>
                </div>
                <Stage
                  copy={copy.stage}
                  image={beforeImage}
                  baseCanvas={beforeCanvas}
                  afterCanvas={beforeCanvas}
                  results={results}
                  cta={beforeCta}
                  onCtaChange={onBeforeCtaChange}
                  ctaTagLabel={compareMode === 'pair' ? copy.stage.goalBefore : copy.stage.goal}
                  patches={patches}
                  showPatches={false}
                  allowPatchDraw={allowPatches}
                  mode={toolMode}
                  onAddPatch={onAddPatch}
                  opacity={opacity}
                  showFixations={showFixations}
                  renderMode="single"
                  paneSide="before"
                  splitPos={splitPos}
                  onSplitPosChange={onSplitPosChange}
                  canvasLabel={`${c.paneBefore[compareMode]} — ${copy.stage.image}`}
                  resultsSummaryId="compare-results-summary"
                  palette={palette}
                  onFileDrop={compareMode === 'pair' ? onLoadBeforeFile : onSingleFileDrop}
                  onPairFilesDrop={compareMode === 'pair' ? onLoadPairFiles : undefined}
                  busy={pending}
                />
              </div>

              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="text-xs font-semibold text-sky-200">
                    {c.paneAfter[compareMode]}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {afterImage.width}×{afterImage.height}
                  </span>
                </div>
                <Stage
                  copy={copy.stage}
                  image={afterImage}
                  baseCanvas={beforeCanvas}
                  afterCanvas={afterCanvas}
                  results={results}
                  cta={afterCta}
                  onCtaChange={onAfterCtaChange}
                  ctaTagLabel={compareMode === 'pair' ? copy.stage.goalAfter : copy.stage.goal}
                  patches={patches}
                  showPatches={allowPatches}
                  allowPatchDraw={allowPatches}
                  mode={toolMode}
                  onAddPatch={onAddPatch}
                  opacity={opacity}
                  showFixations={showFixations}
                  renderMode="single"
                  paneSide="after"
                  splitPos={splitPos}
                  onSplitPosChange={onSplitPosChange}
                  canvasLabel={`${c.paneAfter[compareMode]} — ${copy.stage.image}`}
                  resultsSummaryId="compare-results-summary"
                  palette={palette}
                  onFileDrop={compareMode === 'pair' ? onLoadAfterFile : onSingleFileDrop}
                  onPairFilesDrop={compareMode === 'pair' ? onLoadPairFiles : undefined}
                  busy={pending}
                />
              </div>
            </div>
          ) : (
            <div className="min-w-0 space-y-2.5">
              <Stage
                copy={copy.stage}
                image={afterImage}
                baseCanvas={beforeCanvas}
                afterCanvas={afterCanvas}
                results={results}
                cta={combinedEditableCta}
                onCtaChange={combinedOnCtaChange}
                secondaryCta={combinedSecondaryCta}
                secondaryCtaLabel={combinedSecondaryLabel}
                ctaTagLabel={combinedCtaLabel}
                patches={patches}
                showPatches={allowPatches}
                allowPatchDraw={allowPatches}
                mode={toolMode}
                onAddPatch={onAddPatch}
                opacity={opacity}
                showFixations={showFixations}
                renderMode={effectiveView}
                splitPos={splitPos}
                onSplitPosChange={onSplitPosChange}
                curtainLabels={c.curtainSides[compareMode]}
                canvasLabel={`${c.views[effectiveView]} — ${copy.stage.image}`}
                resultsSummaryId="compare-results-summary"
                palette={palette}
                onFileDrop={compareMode === 'pair' ? onLoadAfterFile : onSingleFileDrop}
                onPairFilesDrop={compareMode === 'pair' ? onLoadPairFiles : undefined}
                busy={pending}
              />

              {effectiveView === 'curtain' && (
                <div className="rounded-xl border border-edge bg-ink/55 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200">
                    <label htmlFor="curtain-split-range" className="font-semibold">
                      {c.curtainLabel}
                    </label>
                    <span className="font-mono text-[11px] text-slate-300">
                      {c.curtainValue(curtainPct)}
                    </span>
                  </div>
                  <input
                    id="curtain-split-range"
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={curtainPct}
                    aria-label={c.curtainLabel}
                    aria-valuetext={c.curtainValue(curtainPct)}
                    onChange={(e) => onSplitPosChange(Number(e.target.value) / 100)}
                    className="mt-1.5 min-h-11 w-full touch-pan-y accent-accent"
                  />
                </div>
              )}

              {effectiveView === 'difference' && (
                <div className="space-y-1.5 rounded-xl border border-edge bg-ink/55 px-3 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-200">{c.diffLegend.title}</span>
                    {!pending && metrics?.differenceStats && (
                      <span className="font-mono text-[11px] text-slate-300">
                        {c.diffLegend.range(
                          formatSignedNum(metrics.differenceStats.minDelta, 2),
                          formatSignedNum(metrics.differenceStats.maxDelta, 2),
                        )}
                      </span>
                    )}
                  </div>
                  <div
                    aria-hidden="true"
                    className="h-3 w-full rounded-full border border-white/15"
                    style={{
                      background: 'linear-gradient(90deg, #2166AC 0%, #F1F5F9 50%, #B45309 100%)',
                    }}
                  />
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-slate-300">
                    <span>{c.diffLegend.neg}</span>
                    <span>{c.diffLegend.zero}</span>
                    <span>{c.diffLegend.pos}</span>
                  </div>
                  <p className="text-[11px] text-slate-400">{c.diffLegend.note}</p>
                </div>
              )}
            </div>
          )}
        </div>

        <p className="mt-3 text-xs text-slate-400">
          {copy.hints[allowPatches ? toolMode : 'cta']}
        </p>
      </div>

      {/* Quantitative Before / After / Delta table & Predicted-fixation changes */}
      <section
        id="compare-results-summary"
        aria-labelledby="compare-delta-heading"
        className="rounded-2xl border border-edge bg-panel/60 p-3 sm:p-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="compare-delta-heading" className="text-sm font-bold text-white">
            {c.table.heading}
          </h3>
          <span className="text-[11px] text-slate-400">{c.scope[compareMode]}</span>
        </div>

        {pending || !metrics ? (
          <p
            role="status"
            className="mt-3 rounded-xl border border-edge bg-ink/50 px-3 py-4 text-xs text-slate-300"
          >
            {c.pending}
          </p>
        ) : (
          <div className="mt-3 space-y-4">
            <div role="region" aria-labelledby="compare-delta-heading" tabIndex={0} className="overflow-x-auto rounded-xl border border-edge bg-ink/45">
              <table
                aria-labelledby="compare-delta-heading"
                className="w-full min-w-[32rem] text-left text-xs tabular-nums [&_td]:px-3 [&_td]:py-2.5 [&_th]:px-3 [&_th]:py-2.5"
              >
                <thead className="bg-white/5 text-slate-200">
                  <tr>
                    <th scope="col">{c.colMetric}</th>
                    <th scope="col">{c.colBefore[compareMode]}</th>
                    <th scope="col">{c.colAfter[compareMode]}</th>
                    <th scope="col">{c.colDelta}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge text-slate-200">
                  {/* Row 1: Primary Goal CTA Peak Share */}
                  <tr>
                    <th scope="row" className="font-semibold text-white">
                      {c.table.ctaPeakShare}
                      <span className="block text-[11px] font-normal text-slate-400">
                        {c.table.ctaPeakShareSub}
                      </span>
                    </th>
                    <td className="font-medium">{formatPct(metrics.beforeShare)}</td>
                    <td className="font-semibold text-white">{formatPct(metrics.afterShare)}</td>
                    <td className={`font-semibold ${polarityClass(metrics.sharePp, 'positive')}`}>
                      {formatSignedPp(metrics.sharePp)}
                    </td>
                  </tr>

                  {/* Row 2: Secondary Goal CTA Pixel Share */}
                  <tr>
                    <th scope="row" className="font-semibold text-white">
                      {c.table.ctaPixelShare}
                      <span className="block text-[11px] font-normal text-slate-400">
                        {c.table.ctaPixelShareSub}
                      </span>
                    </th>
                    <td>{formatPct(metrics.beforePixelShare)}</td>
                    <td>{formatPct(metrics.afterPixelShare)}</td>
                    <td className={`font-semibold ${polarityClass(metrics.pixelSharePp, 'positive')}`}>
                      {formatSignedPp(metrics.pixelSharePp)}
                    </td>
                  </tr>

                  {/* Row 3: Goal CTA Scanpath Rank */}
                  <tr>
                    <th scope="row" className="font-semibold text-white">
                      {c.table.ctaRank}
                      <span className="block text-[11px] font-normal text-slate-400">
                        {c.table.ctaRankSub}
                      </span>
                    </th>
                    <td>{c.table.rankValue(metrics.beforeRank)}</td>
                    <td className="font-semibold text-white">{c.table.rankValue(metrics.afterRank)}</td>
                    <td className={`font-semibold ${polarityClass(metrics.rankSteps, 'negative', 0)}`}>
                      {c.table.rankDelta(metrics.rankSteps)}
                    </td>
                  </tr>

                  {/* Row 4: Detected Winning Attention Thief */}
                  <tr>
                    <th scope="row" className="font-semibold text-white">
                      {c.table.topThief}
                      <span className="block text-[11px] font-normal text-slate-400">
                        {c.table.topThiefSub}
                      </span>
                    </th>
                    <td>{formatThiefCell(metrics.beforeThief)}</td>
                    <td>{formatThiefCell(metrics.afterThief)}</td>
                    <td className={`font-semibold ${polarityClass(metrics.activeThiefDeltaPp, 'negative')}`}>
                      {formatSignedPp(metrics.activeThiefDeltaPp)}
                      {metrics.fixedThiefCell && (
                        <span className="block text-[11px] font-normal text-slate-400">
                          {metrics.fixedThiefCell.cleared
                            ? c.table.thiefCleared
                            : metrics.fixedThiefCell.switched &&
                                metrics.fixedThiefCell.afterWinnerGridCoord &&
                                metrics.fixedThiefCell.afterWinnerPosition
                              ? c.table.thiefSwitched(
                                  metrics.fixedThiefCell.afterWinnerGridCoord,
                                  metrics.fixedThiefCell.afterWinnerPosition,
                                )
                              : c.table.thiefSameCell}
                        </span>
                      )}
                    </td>
                  </tr>

                  {/* Row 5: Fixed Before-thief 4x4 cell share */}
                  <tr>
                    <th scope="row" className="font-semibold text-white">
                      {c.table.fixedThief(
                        metrics.fixedThiefCell?.gridCoord ?? null,
                        metrics.fixedThiefCell?.position ?? null,
                      )}
                      <span className="block text-[11px] font-normal text-slate-400">
                        {c.table.fixedThiefSub}
                      </span>
                    </th>
                    {metrics.fixedThiefCell ? (
                      <>
                        <td>{formatPct(metrics.fixedThiefCell.beforeShare)}</td>
                        <td>{formatPct(metrics.fixedThiefCell.afterShare)}</td>
                        <td
                          className={`font-semibold ${polarityClass(metrics.fixedThiefCell.deltaPp, 'negative')}`}
                        >
                          {formatSignedPp(metrics.fixedThiefCell.deltaPp)}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="text-slate-400">—</td>
                        <td className="text-slate-400">—</td>
                        <td className="text-slate-400">—</td>
                      </>
                    )}
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Predicted-fixation changes (Scanpath 1 -> 2 -> 3) */}
            <div className="space-y-2">
              <h4 id="compare-fixations-heading" className="text-xs font-bold uppercase tracking-wide text-slate-300">
                {c.fixations.heading}
              </h4>
              <div role="region" aria-labelledby="compare-fixations-heading" tabIndex={0} className="overflow-x-auto rounded-xl border border-edge bg-ink/45">
                <table
                  aria-labelledby="compare-fixations-heading"
                  className="w-full min-w-[30rem] text-left text-xs tabular-nums [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2"
                >
                  <thead className="bg-white/5 text-slate-200">
                    <tr>
                      <th scope="col">{c.fixations.colFixation}</th>
                      <th scope="col">{c.colBefore[compareMode]}</th>
                      <th scope="col">{c.colAfter[compareMode]}</th>
                      <th scope="col">{c.colDelta}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-edge text-slate-200">
                    {metrics.fixationShifts.map((item) => {
                      const moved = (item.shiftDiagPct ?? 0) >= 0.05
                      return (
                        <tr key={item.rank}>
                          <th scope="row" className="font-semibold text-white">
                            {c.fixations.fixationRow(item.rank)}
                          </th>
                          <td>
                            {item.before ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span>
                                  {c.fixations.coords(
                                    (item.before.x * 100).toFixed(1),
                                    (item.before.y * 100).toFixed(1),
                                  )}
                                </span>
                                {item.beforeInCta && (
                                  <span className="rounded bg-sky-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                                    {c.fixations.inCta}
                                  </span>
                                )}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td>
                            {item.after ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-white">
                                  {c.fixations.coords(
                                    (item.after.x * 100).toFixed(1),
                                    (item.after.y * 100).toFixed(1),
                                  )}
                                </span>
                                {item.afterInCta && (
                                  <span className="rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">
                                    {c.fixations.inCta}
                                  </span>
                                )}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className={moved ? 'font-medium text-sky-200' : 'text-slate-400'}>
                            {item.dxPct === null || item.dyPct === null || item.shiftDiagPct === null
                              ? '—'
                              : moved
                                ? c.fixations.moved(
                                    formatSignedNum(item.dxPct, 1),
                                    formatSignedNum(item.dyPct, 1),
                                    item.shiftDiagPct.toFixed(1),
                                  )
                                : c.fixations.unchanged}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
