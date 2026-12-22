import { useState } from 'react'
import { comparisonFactors, type FixedThiefCellSummary } from '../engine/comparison'
import type { FactorVector } from '../engine/saliency'
import type { strings } from '../strings'
import type { AnalysisResults } from './Stage'

const FACTORS = ['contrast', 'color', 'edge', 'text', 'center'] as const

function ScoreBar({ value, scale, after }: { value: number; scale: number; after?: boolean }) {
  return (
    <div className="min-w-0 space-y-1">
      <span>{value.toFixed(3)}</span>
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full ${after ? 'bg-teal-300' : 'bg-sky-300'}`}
          style={{ width: `${(value / scale) * 100}%` }}
        />
      </div>
    </div>
  )
}

export default function FactorBreakdown({
  copy, beforeLabel, afterLabel, results, fixedCell,
}: {
  copy: typeof strings.en.predict.factors
  beforeLabel: string
  afterLabel: string
  results: AnalysisResults | null
  fixedCell: FixedThiefCellSummary | null
}) {
  const [region, setRegion] = useState<'cta' | 'fixedThiefCell'>('cta')
  const before = results && comparisonFactors(results.before, fixedCell?.cellIndex)[region]
  const after = results && comparisonFactors(results.after, fixedCell?.cellIndex)[region]
  const values = [before, after].filter((vector): vector is FactorVector => vector !== null)
  const scale = Math.max(0.001, ...values.flatMap((vector) => FACTORS.map((key) => vector[key])))
  const columns = [beforeLabel, afterLabel, copy.delta]

  return (
    <section aria-labelledby="factor-breakdown-heading" className="rounded-2xl border border-edge bg-panel/60 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="factor-breakdown-heading" className="text-sm font-bold text-white">{copy.heading}</h3>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          {copy.region}
          <select
            className="rounded-lg border border-edge bg-ink px-2 py-1.5 text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
            value={region}
            onChange={(event) => setRegion(event.currentTarget.value === 'cta' ? 'cta' : 'fixedThiefCell')}
          >
            <option value="cta">{copy.cta}</option>
            <option value="fixedThiefCell">{copy.thief}</option>
          </select>
        </label>
      </div>
      <p className="mt-2 text-xs text-slate-300">{copy.explanation}</p>
      {region === 'fixedThiefCell' && fixedCell && results && (
        <p className="mt-2 text-xs text-slate-300">{copy.fixedCell(fixedCell.gridCoord)}</p>
      )}
      {before || after ? (
        <table className="mt-3 w-full table-fixed border-collapse text-left text-xs tabular-nums">
          <caption className="pb-2 text-left text-xs text-slate-300">{copy.scale(scale.toFixed(3))}</caption>
          <thead className="text-slate-300">
            <tr className="border-b border-edge">
              <th scope="col" className="w-[38%] pb-2 pr-2">{copy.factor}</th>
              {columns.map((label) => (
                <th key={label} scope="col" className="px-1.5 pb-2 font-semibold sm:px-3">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {FACTORS.map((key) => {
              const delta = before && after ? after[key] - before[key] : null
              const rounded = delta === null ? null : Number(delta.toFixed(3))
              return (
                <tr key={key} className="border-t border-edge/60 text-slate-100">
                  <th scope="row" className="py-2 pr-2 font-medium">{copy.labels[key]}</th>
                  <td className="px-1.5 py-2 sm:px-3">{before ? <ScoreBar value={before[key]} scale={scale} /> : '—'}</td>
                  <td className="px-1.5 py-2 sm:px-3">{after ? <ScoreBar value={after[key]} scale={scale} after /> : '—'}</td>
                  <td className="px-1.5 py-2 sm:px-3">
                    {rounded === null ? '—' : `${rounded > 0 ? '+' : ''}${rounded.toFixed(3)}`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <p className="mt-3 text-xs text-slate-300">
          {results ? (region === 'cta' ? copy.noCta : copy.noThief) : copy.pending}
        </p>
      )}
    </section>
  )
}
