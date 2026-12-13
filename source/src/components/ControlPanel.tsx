import { PRESETS } from '../presets/presets'
import type { NormRect, Patch } from '../engine/saliency'
import type { AnalysisResults, InteractionMode } from './Stage'
import type { Copy } from '../strings'

interface ControlPanelProps {
  copy: Copy['predict']
  results: AnalysisResults | null
  cta: NormRect | null
  ctaLabel: string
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
      {props.hint && <p className="mt-1 text-xs text-slate-500">{props.hint}</p>}
      <div className="mt-3 space-y-2">{props.children}</div>
    </section>
  )
}

export default function ControlPanel(props: ControlPanelProps) {
  const {
    results,
    cta,
    ctaLabel,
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
    onRemovePatch,
    onClearPatches,
    stress,
    onStressChange,
    split,
    onSplitChange,
    busy,
  } = props

  const { controls: t, presets } = props.copy
  const before = results?.before
  const after = results?.after
  const delta = before && after ? after.ctaShare - before.ctaShare : 0

  return (
    <div className="flex h-full flex-col divide-y divide-edge overflow-y-auto">
      <Section title={t.source}>
        <div className="grid grid-cols-2 gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={presetId === p.id}
              onClick={() => onPresetChange(p.id)}
              className={
                'rounded-lg border px-3 py-2 text-left text-xs transition ' +
                (presetId === p.id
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
          className="w-full rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent hover:text-white"
        >
          {t.upload}
        </button>
        <p className="text-[11px] text-slate-500">
          {t.uploadHint}
        </p>
      </Section>

      <Section title={t.goal} hint={t.goalHint}>
        <div className="rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-300">
          <span className="font-semibold text-white">{ctaLabel}</span>
          {cta && (
            <div className="mt-1 font-mono text-[11px] text-slate-400">
              x {(cta.x * 100).toFixed(1)}%  y {(cta.y * 100).toFixed(1)}%  w {(cta.w * 100).toFixed(1)}%  h{' '}
              {(cta.h * 100).toFixed(1)}%
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onResetCta}
          className="w-full rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent hover:text-white"
        >
          {t.reset}
        </button>
      </Section>

      <Section title={t.prediction}>
        <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.share}</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {before ? before.ctaShare.toFixed(2) : '--'}%
            <span className="text-slate-500">{t.shareSeparator}</span>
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

        <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.thiefTitle}</div>
          <p className="mt-1 text-sm text-slate-100">
            {before?.thief
              ? t.thiefSentence(before.thief.label, before.thief.share.toFixed(0))
              : t.noThief}
          </p>
        </div>

        <div className="rounded-lg border border-edge bg-white/5 px-3 py-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{t.runtimeTitle}</div>
          <p className="mt-1 text-sm text-slate-100">
            {t.runtime(after ? after.ms.toFixed(1) : '--')}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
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
                'flex-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition ' +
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
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={mode === 'dim'}
            onClick={() => onModeChange('dim')}
            className={
              'rounded-lg border px-3 py-2 text-xs font-semibold transition ' +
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
            onClick={() => onModeChange('boost')}
            className={
              'rounded-lg border px-3 py-2 text-xs font-semibold transition ' +
              (mode === 'boost'
                ? 'border-yellow-300 bg-yellow-300/20 text-white'
                : 'border-edge bg-white/5 text-slate-300 hover:border-slate-500 hover:text-white')
            }
          >
            {t.patches.boost}
          </button>
        </div>
        {patches.length === 0 ? (
          <p className="text-[11px] text-slate-500">{t.noPatches}</p>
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
                  className="rounded px-2 py-0.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20"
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
            className="w-full rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-rose-400 hover:text-white"
          >
            {t.clear}
          </button>
        )}
        <label className="flex items-center justify-between rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-200">
          {t.split}
          <input
            type="checkbox"
            checked={split}
            onChange={(e) => onSplitChange(e.target.checked)}
            className="accent-accent"
          />
        </label>
      </Section>

      <Section title={t.stress} hint={t.stressHint}>
        <label className="flex items-center justify-between rounded-lg border border-edge bg-white/5 px-3 py-2 text-xs text-slate-200">
          {t.glare}
          <input
            type="checkbox"
            checked={stress}
            onChange={(e) => onStressChange(e.target.checked)}
            className="accent-accent"
          />
        </label>
      </Section>
    </div>
  )
}
