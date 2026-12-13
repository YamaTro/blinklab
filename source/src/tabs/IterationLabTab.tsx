import { useEffect, useState } from 'react'
import { loadIterationStudy, type IterationStudy, type StudyScreen } from '../data/iterationStudy'
import type { Copy } from '../strings'

type LabCopy = Copy['lab']
type Model = 'v1' | 'v2'
const MODELS: Model[] = ['v1', 'v2']

function rate(value: number, n: number) {
  return `${(100 * value / n).toFixed(1)}%`
}

function ScorePair({ v1, v2, n }: { v1: number; v2: number; n: number }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      <span className="whitespace-nowrap text-amber-200">{v1}/{n} ({rate(v1, n)})</span>
      <span aria-hidden="true" className="text-slate-500">→</span>
      <span className="whitespace-nowrap text-sky-200">{v2}/{n} ({rate(v2, n)})</span>
    </div>
  )
}

function ScreenCard({ screen, title, lab }: { screen: StudyScreen; title: string; lab: LabCopy }) {
  const { width, height, clicks, fixations, v1, v2, screenshot, holdout } = screen
  return (
    <article className="min-w-0 overflow-hidden rounded-xl border border-edge bg-panel/70">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
        <h4 className="font-semibold text-white">{title}</h4>
        <p className="text-xs text-slate-300">{holdout ? lab.holdout : lab.tuning} · {lab.tests(clicks.length)}</p>
      </header>
      <div className="flex justify-center bg-ink/70 px-3 py-3">
        <div className="relative w-full" style={{ maxWidth: `${Math.round(360 * width / height)}px` }}>
          <img src={screenshot} alt={title} width={width} height={height} className="block h-auto w-full rounded-md" />
          {MODELS.map((model) => fixations[model].map(({ x, y }, index) => (
            <span key={`${model}-${index}`} role="img" aria-label={lab.fixation(lab[model], index + 1)}
              title={lab.fixation(lab[model], index + 1)} className="lab-point"
              style={{ left: `${100 * x}%`, top: `${100 * y}%` }}>
              <span className={`lab-rank lab-rank-${model}`}>{index + 1}</span>
            </span>
          )))}
          {clicks.map(({ clickX, clickY, timestamp }, index) => (
            <span key={`${timestamp}-${index}`} role="img" aria-label={lab.click(clickX, clickY)}
              title={lab.click(clickX, clickY)} className="lab-point"
              style={{ left: `${100 * clickX / width}%`, top: `${100 * clickY / height}%` }}>
              <span className="lab-cross" aria-hidden="true">×</span>
            </span>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 border-t border-edge px-4 py-3 text-xs">
        <div>
          <dt className="mb-1 text-slate-300">{lab.hit}</dt>
          <dd><ScorePair v1={v1.hits} v2={v2.hits} n={clicks.length} /></dd>
        </div>
        <div>
          <dt className="mb-1 text-slate-300">{lab.capture}</dt>
          <dd><ScorePair v1={v1.captured} v2={v2.captured} n={clicks.length} /></dd>
        </div>
      </dl>
    </article>
  )
}

export default function IterationLabTab({ copy }: { copy: Copy }) {
  const { lab } = copy
  const [study, setStudy] = useState<IterationStudy | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void loadIterationStudy().then((result) => {
      if (active) setStudy(result)
    }).catch(() => {
      if (active) setFailed(true)
    })
    return () => { active = false }
  }, [])

  if (failed) return <p role="alert" className="text-sm text-rose-200">{lab.loadError}</p>
  if (!study) return <p role="status" className="text-sm text-slate-300">{lab.loading}</p>

  const { overall, holdout } = study
  const captureV1 = rate(overall.v1.captured, overall.n)
  const captureV2 = rate(overall.v2.captured, overall.n)
  const capture = overall.v1.captured === overall.v2.captured ? lab.unchanged(captureV2) : `${captureV1} → ${captureV2}`

  return (
    <section className="space-y-7" aria-labelledby="lab-title">
      <header>
        <h2 id="lab-title" className="text-sm font-semibold text-sky-200">{copy.tabs.lab}</h2>
        <p className="mt-2 max-w-4xl text-2xl font-bold leading-snug tracking-tight text-white sm:text-3xl">
          {lab.headline(overall.n, rate(overall.v1.hits, overall.n), rate(overall.v2.hits, overall.n), capture)}
        </p>
        <p className="mt-3 max-w-prose text-sm leading-relaxed text-slate-300">{lab.caveat(overall.n, holdout.n)}</p>
      </header>

      <div className="overflow-hidden rounded-xl border border-edge bg-panel/70">
        <table className="w-full table-fixed text-left text-xs sm:text-sm" aria-label={`${lab.hit} / ${lab.capture}`}>
          <thead className="bg-white/5 text-slate-200">
            <tr>
              <th className="w-[30%] p-2 sm:p-3" scope="col">{lab.tests(overall.n)}</th>
              <th className="p-2 sm:p-3" scope="col">{lab.hit}<span className="block font-normal text-slate-400">{lab.v1} → {lab.v2}</span></th>
              <th className="p-2 sm:p-3" scope="col">{lab.capture}<span className="block font-normal text-slate-400">{lab.v1} → {lab.v2}</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-edge">
            {(['overall', 'tuning', 'holdout'] as const).map((group) => {
              const { n, v1, v2 } = study[group]
              return (
                <tr key={group}>
                  <th className="p-2 font-semibold text-white sm:p-3" scope="row">
                    {lab[group]} <span className="block font-normal text-slate-400">{lab.tests(n)}</span>
                  </th>
                  <td className="p-2 sm:p-3"><ScorePair v1={v1.hits} v2={v2.hits} n={n} /></td>
                  <td className="p-2 sm:p-3"><ScorePair v1={v1.captured} v2={v2.captured} n={n} /></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="grid gap-3 text-sm leading-relaxed text-slate-300 lg:grid-cols-3 lg:gap-6">
        <p>{lab.methodology}</p>
        <p>{lab.calibration}</p>
        <p>{lab.observation}</p>
      </div>

      <section className="space-y-3" aria-labelledby="lab-screens-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="lab-screens-title" className="text-lg font-bold text-white">{lab.screens}</h3>
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
            <li><span aria-hidden="true" className="mr-1 text-amber-200">●</span>{lab.v1}</li>
            <li><span aria-hidden="true" className="mr-1 text-sky-200">●</span>{lab.v2}</li>
            <li><span aria-hidden="true" className="mr-1 font-black text-fuchsia-300">×</span>{lab.human}</li>
          </ul>
        </div>
        <div className="grid items-start gap-4 md:grid-cols-2">
          {study.screens.map((screen) => (
            <ScreenCard key={screen.id} screen={screen} lab={lab}
              title={copy.predict.presets[screen.id]?.name ?? lab.studyScreens[screen.id] ?? screen.id} />
          ))}
        </div>
      </section>
    </section>
  )
}
