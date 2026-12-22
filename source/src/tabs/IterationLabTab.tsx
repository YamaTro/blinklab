import { useEffect, useState } from 'react'
import { loadIterationStudy, type IterationStudy, type StudyScreen } from '../data/iterationStudy'
import {
  calibrationDecision, evidenceSources, fixedReplay, groupedLoocv, rejectedCandidates,
  replayDataset, studyModels, trackBHumanLabels, trackBResults, type ReplayMetric, type StudyModel,
} from '../data/iterationEvidence'
import type { Copy } from '../strings'

type LabCopy = Copy['lab']
const MODELS: readonly StudyModel[] = ['v1', 'v2']

function rate(value: number, n: number) {
  return `${(100 * value / n).toFixed(1)}%`
}

function ScorePair({ v1, v2, n }: { v1: number; v2: number; n: number }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      <span className="whitespace-nowrap text-amber-200">{v1}/{n} ({rate(v1, n)})</span>
      <span aria-hidden="true" className="text-slate-400">→</span>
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

const tableClass = 'w-full text-left text-xs tabular-nums sm:text-sm [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2'
const tableFrame = 'rounded-xl border border-edge bg-panel/70'
const tableHead = 'bg-white/5 text-slate-200'
const tableBody = 'divide-y divide-edge text-slate-200'
const evidenceHeading = 'text-lg font-bold text-white'
const evidenceNote = 'max-w-[78ch] text-sm leading-relaxed text-slate-300'
const replayMetrics = [
  ['top3Hit', 'Top-3 Hit'],
  ['capture', 'Top-20% Capture'],
] as const
const replayGroups = [
  ['all', 'All records'],
  ['tuning', 'Historical tuning'],
  ['holdout', 'Historical holdout'],
] as const

const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 })

function EvidenceLink({ source, children }: { source: keyof typeof evidenceSources; children: string }) {
  const { commit, path } = evidenceSources[source]
  return (
    <a href={`https://github.com/YamaTro/blinklab/blob/${commit}/${path}`}
      className="text-xs text-sky-200 underline underline-offset-4">
      {children}
    </a>
  )
}

function ReplayScore({ metric }: { metric: ReplayMetric }) {
  const { successes, n, rate, ci95 } = metric
  return (
    <>
      <span className="whitespace-nowrap font-semibold">{successes}/{n} <span className="font-normal">({percent.format(rate)})</span></span>
      <span className="block whitespace-nowrap text-slate-400">{percent.format(ci95.low)}–{percent.format(ci95.high)}</span>
    </>
  )
}

function FixedReplayTable() {
  const { records, screens, confidenceLevel, hitWidthFraction, capturePercentile } = replayDataset
  return (
    <section className="space-y-3" aria-labelledby="fixed-replay-title">
      <h3 id="fixed-replay-title" className={evidenceHeading}>Track A · Fixed v1/v2 replay</h3>
      <p className={evidenceNote}>
        Both snapshots replay a small sample of {records} first-click records across {screens} screens with zero fits.
        The historical holdout was visible during v2 development.
        The Wilson {percent.format(confidenceLevel)} intervals describe record-level rates.
        Multiple clicks share screens, which limits inference from these intervals.
      </p>
      <div role="region" aria-labelledby="fixed-replay-title" tabIndex={0} className={`overflow-x-auto ${tableFrame}`}>
        <table aria-labelledby="fixed-replay-title" className={tableClass}>
          <thead className={tableHead}>
            <tr>
              <th scope="col">Sample and metric</th>
              {MODELS.map((model) => (
                <th scope="col" key={model} className={model === 'v1' ? 'text-amber-200' : 'text-sky-200'}>
                  {model}
                  <span className="block text-xs font-normal text-slate-300">Wilson {percent.format(confidenceLevel)} CI</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={tableBody}>
            {replayGroups.map(([group, label]) => replayMetrics.map(([metric, title]) => (
              <tr key={`${group}-${metric}`}>
                <th scope="row" className="font-semibold text-white">
                  {title}
                  <span className="block font-normal text-slate-400">{label}</span>
                </th>
                {MODELS.map((model) => <td key={model}><ReplayScore metric={fixedReplay[group][model][metric]} /></td>)}
              </tr>
            )))}
          </tbody>
        </table>
      </div>
      <p className={evidenceNote}>
        Top-3 Hit counts clicks whose distance from any of the first three predicted fixations is at most
        {` ${percent.format(hitWidthFraction)}`} of the image width. Top-20% Capture counts clicks whose heatmap
        value reaches the {capturePercentile * 100}th percentile.
        The calibration changed the inhibition-of-return radius from {studyModels.v1.iorRadius} to {studyModels.v2.iorRadius}.
      </p>
      <EvidenceLink source="replay">Fixed replay benchmark JSON</EvidenceLink>
    </section>
  )
}

function GroupedProcedure() {
  const { screens, top3Hit, capture, macroHit, macroCapture } = groupedLoocv
  return (
    <section className="space-y-3" aria-labelledby="grouped-title">
      <h3 id="grouped-title" className={evidenceHeading}>Track A · Screen-grouped LOOCV procedure check</h3>
      <p className={evidenceNote}>
        Each of the {screens} leave-one-screen-out folds selects on the other {screens - 1} screens, excluding every
        click from its held-out screen. All {screens} screens informed candidate design, so independent
        validation would require new screens.
      </p>
      <div role="region" aria-labelledby="grouped-title" tabIndex={0} className={`overflow-x-auto ${tableFrame}`}>
        <table aria-labelledby="grouped-title" className={tableClass}>
          <thead className={tableHead}>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col">Pooled clicks</th>
              <th scope="col">Screen mean</th>
            </tr>
          </thead>
          <tbody className={tableBody}>
            <tr>
              <th scope="row">Top-3 Hit</th>
              <td>{top3Hit.successes}/{top3Hit.n}</td>
              <td>{macroHit}</td>
            </tr>
            <tr>
              <th scope="row">Top-20% Capture</th>
              <td>{capture.successes}/{capture.n}</td>
              <td>{macroCapture}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

function TrackBTable() {
  const groups = [
    ['directional', 'Directional'],
    ['stability', 'Stability'],
    ['verificationPresets', 'Verification presets'],
  ] as const

  return (
    <section className="space-y-3" aria-labelledby="track-b-title">
      <h3 id="track-b-title" className={evidenceHeading}>Track B · Synthetic pair checks</h3>
      <p className={evidenceNote}>
        These checks measure model response to isolated edits and stability under input transforms.
        Track B has {trackBHumanLabels} human labels for clicks or eye movements. Verification presets are a subset
        of the directional pairs.
      </p>
      <div role="region" aria-labelledby="track-b-title" tabIndex={0} className={`overflow-x-auto ${tableFrame}`}>
        <table aria-labelledby="track-b-title" className={tableClass}>
          <thead className={tableHead}>
            <tr>
              <th scope="col">Pairs passed</th>
              <th scope="col" className="text-amber-200">v1</th>
              <th scope="col" className="text-sky-200">v2</th>
            </tr>
          </thead>
          <tbody className={tableBody}>
            {groups.map(([group, label]) => (
              <tr key={group}>
                <th scope="row">{label}</th>
                {MODELS.map((model) => {
                  const { passed, total } = trackBResults[group][model]
                  return <td key={model}>{passed}/{total}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <EvidenceLink source="trackB">Synthetic pair benchmark JSON</EvidenceLink>
    </section>
  )
}

function GateResult({ pass }: { pass: boolean }) {
  return <span className={pass ? 'text-slate-200' : 'text-rose-200'}>{pass ? 'Pass' : 'Fail'}</span>
}

function CandidateTable() {
  const { fullDataWinner, groupedPass, finalistTrackBEvaluated, directionalMin, directionalMinLiftOverV2,
    maxV2DirectionalPassLosses } = calibrationDecision
  const presets = trackBResults.verificationPresets.v2.total
  const stability = trackBResults.stability.v2.total
  return (
    <section className="space-y-3" aria-labelledby="candidates-title">
      <h3 id="candidates-title" className={evidenceHeading}>Rejected v3 candidates</h3>
      <p className={evidenceNote}>
        G1 selected {fullDataWinner} on the full Track A dataset. G2 checks fixed scores against the v2 floors.
        The shared grouped procedure scored below v2 on pooled and screen-mean Hit (G3 <GateResult pass={groupedPass} />).
        The formal G4 finalist check status is {finalistTrackBEvaluated ? 'evaluated' : 'skipped'}.
        The table shows Track B diagnostics against
        the G4 requirements of at least {directionalMin} directional passes, at least {directionalMinLiftOverV2} gains
        in the directional pass count, {presets}/{presets} verification presets, {stability}/{stability} stability pairs
        and {maxV2DirectionalPassLosses} losses of v2 directional passes.
      </p>
      <p className="text-xs text-slate-300 md:hidden">Scroll the table to see all gate results.</p>
      <div className={`overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-200 ${tableFrame}`}
        role="region" tabIndex={0} aria-labelledby="candidates-title">
        <table aria-labelledby="candidates-title" className={`${tableClass} min-w-[42rem]`}>
          <thead className={tableHead}>
            <tr>
              <th scope="col">Candidate and override</th>
              <th scope="col">Hit</th>
              <th scope="col">Screen mean Hit</th>
              <th scope="col">Capture</th>
              <th scope="col">G2 fixed</th>
              <th scope="col">Directional</th>
              <th scope="col">Presets</th>
              <th scope="col">Stability</th>
              <th scope="col">G4 conditions</th>
            </tr>
          </thead>
          <tbody className={tableBody}>
            {rejectedCandidates.map((candidate) => (
              <tr key={candidate.id}>
                <th scope="row" className="whitespace-nowrap font-semibold text-white">
                  {candidate.id} <span className="block font-normal text-slate-400">{candidate.parameter} = {candidate.value}</span>
                </th>
                <td>{candidate.hit}</td>
                <td>{candidate.macroHit}</td>
                <td>{candidate.capture}</td>
                <td><GateResult pass={candidate.fixedPass} /></td>
                <td>{candidate.directional}</td>
                <td>{candidate.presets}</td>
                <td>{candidate.stability}</td>
                <td><GateResult pass={candidate.trackBPass} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <EvidenceLink source="v3">Grouped folds and candidate gates JSON</EvidenceLink>
    </section>
  )
}

function BenchmarkEvidence() {
  return (
    <div lang="en" className="space-y-7">
      <header className="border-l-2 border-sky-300 pl-4">
        <h3 className="text-2xl font-bold leading-snug tracking-tight text-white sm:text-3xl">
          Calibration decision · Retain {calibrationDecision.adoptedModel}
        </h3>
        <p className={`mt-2 ${evidenceNote}`}>
          The locked tie-break favored v2 when it tied for the best screen-mean Hit and Capture on Track A.
          All {rejectedCandidates.length} challengers fell short of the directional and preset requirements on the synthetic pairs.
        </p>
      </header>
      <FixedReplayTable />
      <div className="grid items-start gap-7 lg:grid-cols-2">
        <GroupedProcedure />
        <TrackBTable />
      </div>
      <CandidateTable />
    </div>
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

  return (
    <section className="space-y-7" aria-labelledby="lab-title">
      <h2 id="lab-title" className="text-sm font-semibold text-sky-200">{copy.tabs.lab}</h2>
      <BenchmarkEvidence />
      <section className="space-y-3" aria-labelledby="lab-screens-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="lab-screens-title" className="text-lg font-bold text-white">{lab.screens}</h3>
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
            <li><span aria-hidden="true" className="mr-1 text-amber-200">●</span>{lab.v1}</li>
            <li><span aria-hidden="true" className="mr-1 text-sky-200">●</span>{lab.v2}</li>
            <li><span aria-hidden="true" className="mr-1 font-black text-fuchsia-300">×</span>{lab.human}</li>
          </ul>
        </div>
        {failed && <p role="alert" className="text-sm text-rose-200">{lab.loadError}</p>}
        {!failed && !study && <p role="status" className="text-sm text-slate-300">{lab.loading}</p>}
        {study && (
          <div className="grid items-start gap-4 md:grid-cols-2">
            {study.map((screen) => (
              <ScreenCard key={screen.id} screen={screen} lab={lab}
                title={copy.predict.presets[screen.id]?.name ?? lab.studyScreens[screen.id] ?? screen.id} />
            ))}
          </div>
        )}
      </section>
    </section>
  )
}
