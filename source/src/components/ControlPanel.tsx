import { useState } from 'react'
import type { ComparisonMode } from '../engine/comparison'
import type { HeatPalette } from '../engine/heatmap'
import type { NormRect, Patch, PatchKind } from '../engine/saliency'
import { PRESETS } from '../presets/presets'
import type { Copy } from '../strings'
import { clampEditableRect, type AnalysisResults, type InteractionMode } from './Stage'

interface ControlPanelProps {
  copy: Copy['predict']
  compareMode: ComparisonMode
  onSwitchToPatches: () => void
  compareTableVisible?: boolean
  results: AnalysisResults | null
  cta: NormRect | null
  ctaLabel: string
  onCtaChange: (rect: NormRect) => void
  pairBeforeCta: NormRect | null
  pairAfterCta: NormRect | null
  onResetPairBeforeCta?: () => void
  onResetPairAfterCta?: () => void
  onPairBeforeCtaChange: (rect: NormRect) => void
  onPairAfterCtaChange: (rect: NormRect) => void
  palette: HeatPalette
  onPaletteChange: (palette: HeatPalette) => void
  presetId: string
  onPresetChange: (id: string) => void
  onUploadClick: () => void
  onResetCta: () => void
  opacity: number
  onOpacityChange: (v: number) => void
  showFixations: boolean[]
  onToggleFixation: (index: number) => void
  mode: InteractionMode
  onModeChange: (mode: InteractionMode) => void
  patches: Patch[]
  onAddPatch: (kind: PatchKind, rect: NormRect) => void
  onRemovePatch: (id: string) => void
  onClearPatches: () => void
  stress: boolean
  onStressChange: (v: boolean) => void
  split: boolean
  onSplitChange: (v: boolean) => void
  busy: boolean
}

function Section(props: { title: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className="border-t border-edge px-4 py-4 first:border-t-0">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{props.title}</h3>
      {props.hint && <p className="mt-1 text-xs text-slate-400">{props.hint}</p>}
      <div className="mt-3 space-y-2">{props.children}</div>
    </section>
  )
}

function RoiPercentInputs({ label, rect, onChange, copy, children }: {
  label: string
  rect: NormRect | null
  onChange: (rect: NormRect) => void
  copy: Copy['predict']['controls']
  children?: React.ReactNode
}) {
  const [edit, setEdit] = useState<{ key: keyof NormRect; value: string } | null>(null)
  if (!rect) return null
  const fields = [
    { key: 'x' as const, label: copy.roiX, value: rect.x },
    { key: 'y' as const, label: copy.roiY, value: rect.y },
    { key: 'w' as const, label: copy.roiW, value: rect.w },
    { key: 'h' as const, label: copy.roiH, value: rect.h },
  ]
  const commit = (key: keyof NormRect, raw: string) => {
    setEdit(null)
    if (raw === '' || !Number.isFinite(Number(raw))) return
    if (Number(raw) === Number((rect[key] * 100).toFixed(2))) return
    onChange(clampEditableRect({ ...rect, [key]: Number(raw) / 100 }))
  }
  return (
    <fieldset className="mt-2 min-w-0 rounded-lg border border-edge bg-ink/40 p-2">
      <legend className="px-1 text-[11px] font-semibold text-slate-200">{label}</legend>
      <p className="text-[11px] text-slate-400">{copy.roiHint}</p>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        {fields.map((field) => (
          <label key={field.key} className="min-w-0 text-[11px] text-slate-300">
            {field.label} (%)
            <input
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              step={0.01}
              value={edit?.key === field.key ? edit.value : Number((field.value * 100).toFixed(2))}
              onChange={(event) => setEdit({ key: field.key, value: event.currentTarget.value })}
              onBlur={(event) => commit(field.key, event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commit(field.key, event.currentTarget.value)
              }}
              className="mt-0.5 min-h-11 w-full rounded-md border border-edge bg-ink px-2 py-1 font-mono text-xs text-white"
            />
          </label>
        ))}
      </div>
      {children}
    </fieldset>
  )
}

function CtaCoords({ rect }: { rect: NormRect }) {
  return (
    <div className="mt-1 font-mono text-[11px] text-slate-400">
      x {(rect.x * 100).toFixed(1)}%  y {(rect.y * 100).toFixed(1)}%  w {(rect.w * 100).toFixed(1)}%  h{' '}
      {(rect.h * 100).toFixed(1)}%
    </div>
  )
}

export default function ControlPanel(props: ControlPanelProps) {
  const {
    compareMode,
    onSwitchToPatches,
    compareTableVisible = true,
    results,
    cta,
    ctaLabel,
    onCtaChange,
    pairBeforeCta,
    pairAfterCta,
    onPairBeforeCtaChange,
    onPairAfterCtaChange,
    onResetPairBeforeCta,
    onResetPairAfterCta,
    palette,
    onPaletteChange,
    presetId,
    onPresetChange,
    onUploadClick,
    onResetCta,
    opacity,
    onOpacityChange,
    showFixations,
    onToggleFixation,
    mode,
    onModeChange,
    patches,
    onAddPatch,
    onRemovePatch,
    onClearPatches,
    stress,
    onStressChange,
    split,
    onSplitChange,
    busy,
  } = props

  const { controls: t, presets, compare: c } = props.copy
  const [patchRect, setPatchRect] = useState<NormRect>({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 })
  const before = results?.before
  const after = results?.after
  const delta = before && after ? after.ctaShare - before.ctaShare : 0

  return (
    <div className="min-w-0 divide-y divide-edge">
      <Section title={t.source}>
        {compareMode === 'pair' && (
          <p className="rounded-lg border border-sky-400/25 bg-sky-950/30 px-2.5 py-2 text-[11px] leading-relaxed text-slate-200">
            {t.pairSourceHint}
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={compareMode !== 'pair' && presetId === p.id}
              onClick={() => onPresetChange(p.id)}
              className={
                'min-h-11 rounded-lg border px-3 py-2 text-left text-xs transition ' +
                (compareMode !== 'pair' && presetId === p.id
                  ? 'border-accent bg-accent/15 text-white'
                  : 'border-edge bg-white/5 text-slate-300 hover:border-slate-500 hover:text-white')
              }
            >
              <span className="block font-semibold">{presets[p.id]?.name ?? p.name}</span>
              <span className="mt-0.5 block text-[11px] text-slate-400">{presets[p.id]?.caption ?? p.caption}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onUploadClick}
          className="min-h-11 w-full rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent hover:text-white"
        >
          {t.upload}
        </button>
        <p className="text-[11px] text-slate-400">
          {t.uploadHint}
        </p>
      </Section>

      <Section title={t.goal} hint={t.goalHint}>
        {compareMode === 'pair' ? (
          <div className="space-y-2">
            <div className="rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-300">
              <span className="font-semibold text-white">{props.copy.stage.goalBefore}</span>
              {pairBeforeCta && <CtaCoords rect={pairBeforeCta} />}
              <RoiPercentInputs
                label={t.roiBefore}
                rect={pairBeforeCta}
                onChange={onPairBeforeCtaChange}
                copy={t}
              />
              {onResetPairBeforeCta && (
                <button
                  type="button"
                  onClick={onResetPairBeforeCta}
                  className="mt-2 min-h-11 w-full rounded-md border border-edge bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-accent hover:text-white"
                >
                  {c.pairControls.resetBeforeCta}
                </button>
              )}
            </div>
            <div className="rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-300">
              <span className="font-semibold text-white">{props.copy.stage.goalAfter}</span>
              {pairAfterCta && <CtaCoords rect={pairAfterCta} />}
              <RoiPercentInputs
                label={t.roiAfter}
                rect={pairAfterCta}
                onChange={onPairAfterCtaChange}
                copy={t}
              />
              {onResetPairAfterCta && (
                <button
                  type="button"
                  onClick={onResetPairAfterCta}
                  className="mt-2 min-h-11 w-full rounded-md border border-edge bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-accent hover:text-white"
                >
                  {c.pairControls.resetAfterCta}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-300">
              <span className="font-semibold text-white">{ctaLabel}</span>
              {cta && <CtaCoords rect={cta} />}
            </div>
            <RoiPercentInputs
              label={t.roiTitle}
              rect={cta}
              onChange={onCtaChange}
              copy={t}
            />
            <button
              type="button"
              onClick={onResetCta}
              className="min-h-11 w-full rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent hover:text-white"
            >
              {t.reset}
            </button>
          </>
        )}
      </Section>

      <Section title={t.prediction}>
        {!compareTableVisible ? (
          <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
            <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.share}</div>
            <div className="mt-1 text-2xl font-bold text-white">
              {before ? before.ctaShare.toFixed(2) : '--'}%
              <span className="text-slate-400">{t.shareSeparator}</span>
              {after ? after.ctaShare.toFixed(2) : '--'}%
            </div>
            {results && (
              <div
                className={
                  'mt-1 text-xs font-semibold ' +
                  (delta >= 0 ? 'text-emerald-400' : 'text-rose-400')
                }
              >
                {t.patchDelta((delta >= 0 ? '+' : '') + delta.toFixed(1))}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-edge bg-white/5 px-3 py-2.5 text-xs text-slate-300">
            {t.compareMovedNote}
          </div>
        )}

        <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.thiefTitle}</div>
          <p className="mt-1 text-sm text-slate-100">
            {!results
              ? t.warming
              : before?.thief
                ? t.thiefSentence(before.thief.label, before.thief.share.toFixed(0))
                : t.noThief}
          </p>
        </div>

        <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.runtimeTitle}</div>
          <p className="mt-1 text-sm text-slate-100">
            {t.runtime(after ? after.ms.toFixed(1) : '--')}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            {results ? t.total(results.totalMs.toFixed(1)) : t.warming}
            {busy ? t.working : ''}
          </p>
        </div>

        {after && after.fixations.length > 0 && (
          <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
            <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.scanpath}</div>
            <ol className="mt-1 space-y-0.5 text-xs text-slate-300">
              {after.fixations.map((f, i) => (
                <li key={i}>
                  <span className="font-semibold text-accent">{i + 1}.</span>{' '}
                  {t.fixationAt((f.x * 100).toFixed(0), (f.y * 100).toFixed(0))}
                </li>
              ))}
            </ol>
          </div>
        )}
      </Section>

      <Section title={t.overlay}>
        <div className="rounded-lg border border-edge bg-white/5 px-3 py-2.5">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.palette}</div>
          <div role="group" aria-label={t.palette} className="mt-1.5 flex flex-wrap gap-1.5">
            {(['cividis', 'original'] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={palette === key}
                onClick={() => onPaletteChange(key)}
                className={
                  'min-h-11 flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition ' +
                  (palette === key
                    ? 'border-accent bg-accent/15 text-white'
                    : 'border-edge bg-white/5 text-slate-300 hover:border-slate-500 hover:text-white')
                }
              >
                {key === 'cividis' ? t.paletteCividis : t.paletteOriginal}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">{t.paletteHint}</p>
        </div>

        <label className="block text-xs text-slate-300">
          {t.opacity} <span className="font-semibold text-white">{Math.round(opacity * 100)}%</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(opacity * 100)}
            onChange={(e) => onOpacityChange(Number(e.target.value) / 100)}
            className="mt-1 w-full accent-accent"
            aria-label={t.opacity}
          />
        </label>
        <div className="flex gap-2">
          {[0, 1, 2].map((i) => (
            <button
              key={i}
              type="button"
              aria-pressed={showFixations[i]}
              onClick={() => onToggleFixation(i)}
              className={
                'min-h-11 flex-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition ' +
                (showFixations[i]
                  ? 'border-accent bg-accent/15 text-white'
                  : 'border-edge bg-white/5 text-slate-400 hover:text-white')
              }
            >
              {t.fixation(i + 1)}
            </button>
          ))}
        </div>
      </Section>

      <Section title={t.sandbox} hint={t.sandboxHint}>
        {compareMode !== 'patches' ? (
          <div className="space-y-2">
            <p className="text-xs text-slate-300">{t.sandboxInactiveNote}</p>
            <button
              type="button"
              onClick={onSwitchToPatches}
              className="min-h-11 w-full rounded-lg border border-accent/50 bg-accent/15 px-3 py-2 text-xs font-semibold text-white hover:bg-accent/25"
            >
              {t.switchToPatches}
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={mode === 'dim'}
                onClick={() => onModeChange(mode === 'dim' ? 'cta' : 'dim')}
                className={
                  'min-h-11 rounded-lg border px-3 py-2 text-xs font-semibold transition ' +
                  (mode === 'dim'
                    ? 'border-slate-300 bg-slate-300/20 text-white'
                    : 'border-edge bg-white/5 text-slate-300 hover:border-slate-500 hover:text-white')
                }
              >
                {t.patches.dim}
              </button>
              <button
                type="button"
                aria-pressed={mode === 'boost'}
                onClick={() => onModeChange(mode === 'boost' ? 'cta' : 'boost')}
                className={
                  'min-h-11 rounded-lg border px-3 py-2 text-xs font-semibold transition ' +
                  (mode === 'boost'
                    ? 'border-yellow-300 bg-yellow-300/20 text-white'
                    : 'border-edge bg-white/5 text-slate-300 hover:border-slate-500 hover:text-white')
                }
              >
                {t.patches.boost}
              </button>
            </div>
            <details>
              <summary className="min-h-11 cursor-pointer rounded-lg border border-edge px-3 py-3 text-xs font-semibold text-slate-200">
                {t.patchCoordinates}
              </summary>
              <RoiPercentInputs label={t.patchRegion} rect={patchRect} onChange={setPatchRect} copy={t}>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {(['dim', 'boost'] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="min-h-11 rounded-lg border border-edge bg-white/5 px-2 text-xs font-semibold text-slate-200"
                      onClick={() => onAddPatch(kind, patchRect)}
                    >
                      {t.applyPatch(t.patches[kind])}
                    </button>
                  ))}
                </div>
              </RoiPercentInputs>
            </details>
            {patches.length === 0 ? (
              <p className="text-[11px] text-slate-400">{t.noPatches}</p>
            ) : (
              <ul className="space-y-1">
                {patches.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-edge bg-white/5 px-3 py-1.5 text-xs text-slate-200"
                  >
                    <span>
                      {t.patches[p.kind]} ·{' '}
                      <span className="font-mono text-[11px] text-slate-400">
                        {Math.round(p.rect.w * 100)}% x {Math.round(p.rect.h * 100)}%
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemovePatch(p.id)}
                      aria-label={t.removePatch(t.patches[p.kind])}
                      className="min-h-11 rounded px-2 py-0.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20"
                    >
                      {t.remove}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {patches.length > 0 && (
              <button
                type="button"
                onClick={onClearPatches}
                className="min-h-11 w-full rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-rose-400 hover:text-white"
              >
                {t.clear}
              </button>
            )}
            {!compareTableVisible && (
              <label className="flex items-center justify-between rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-200">
                {t.split}
                <input
                  type="checkbox"
                  checked={split}
                  onChange={(e) => onSplitChange(e.target.checked)}
                  className="accent-accent"
                />
              </label>
            )}
          </>
        )}
      </Section>

      <Section title={t.stress} hint={t.stressHint}>
        <label className="flex min-h-11 items-center justify-between rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-200">
          {t.glare}
          <input
            type="checkbox"
            checked={stress}
            onChange={(e) => onStressChange(e.target.checked)}
            className="h-4 w-4 accent-accent"
          />
        </label>
      </Section>
    </div>
  )
}
