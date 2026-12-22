import {
  VERIFICATION_PRESETS,
  type evaluateVerificationPreset,
  type getVerificationPreset,
} from '../presets/verificationPresets'
import type { strings } from '../strings'

const OPERATOR = { '<=': '≤', '>=': '≥', '=': '=' }

export default function VerificationPresets({
  copy, selected, loading, checks, analysisFailed, onSelect,
}: {
  copy: typeof strings.en.predict.verification
  selected: ReturnType<typeof getVerificationPreset>
  loading: string | null
  checks: ReturnType<typeof evaluateVerificationPreset>
  analysisFailed: boolean
  onSelect: (id: string) => void
}) {
  const passed = checks?.filter((check) => check.pass).length ?? 0

  return (
    <section aria-labelledby="verification-heading" className="space-y-3 rounded-2xl border border-edge bg-panel/60 p-3 sm:p-4">
      <div>
        <h2 id="verification-heading" className="text-sm font-bold text-white">{copy.heading}</h2>
        <p className="mt-1 text-xs text-slate-300">{copy.intro}</p>
      </div>
      <div role="group" aria-labelledby="verification-heading" className="grid gap-2 sm:grid-cols-2">
        {VERIFICATION_PRESETS.map(({ id }) => {
          const active = selected?.id === id
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(id)}
              className={`min-h-11 rounded-lg border px-3 py-2 text-left text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${active
                ? 'border-sky-400 bg-sky-400/15 text-sky-100'
                : 'border-edge bg-ink/50 text-slate-200 hover:border-slate-400'}`}
            >
              {id} · {copy.presets[id].name}
            </button>
          )
        })}
      </div>
      <p role="status" className="text-xs font-semibold text-slate-100">
        {loading ? copy.loading(loading)
          : selected && checks ? copy.summary(selected.id, passed, checks.length, passed === checks.length)
          : selected ? (analysisFailed ? copy.failed : copy.running(selected.id))
          : copy.custom}
      </p>
      {selected && !loading && (
        <div className="space-y-2 text-xs text-slate-300">
          <p>{copy.presets[selected.id].description}</p>
          <p>{selected.expectedV2Pass ? copy.expectedPass : copy.expectedFailure}</p>
          {checks && (
            <ul className="divide-y divide-edge rounded-lg border border-edge bg-ink/45">
              {checks.map((check) => {
                const digits = check.unit === 'rank' ? 0 : check.unit === 'pp' ? 2 : 4
                const unit = copy.units[check.unit]
                return (
                  <li key={check.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2">
                    <span>{copy.clauses[check.id]}</span>
                    <span className="tabular-nums">
                      {check.actual.toFixed(digits)} {OPERATOR[check.op]} {check.threshold.toFixed(digits)} {unit}
                      <strong className={`ml-2 ${check.pass ? 'text-teal-200' : 'text-rose-200'}`}>
                        {check.pass ? copy.pass : copy.fail}
                      </strong>
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
