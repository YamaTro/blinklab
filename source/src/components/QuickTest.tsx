import { useEffect, useRef, useState } from 'react'
import { loadBundledScreen, renderPreset, type LoadedImage } from '../imageUtils'
import type { Copy } from '../strings'
import BlinkRound, { type BlinkRecord } from './BlinkRound'
import ResultExport from './ResultExport'

const SCREENS = [
  { id: 'saas-landing', source: 'preset' },
  { id: 'hackathon-page', source: 'preset' },
  { id: 'mobile-signup', source: 'preset' },
  { id: 'pitch-slide', source: 'preset' },
  { id: 'tune-01-course', source: 'bundled' },
  { id: 'holdout-01-shop', source: 'bundled' },
  { id: 'holdout-02-delivery-mobile', source: 'bundled' },
  { id: 'holdout-03-news', source: 'bundled' },
] as const

type Screen = (typeof SCREENS)[number]
type LoadState = { status: 'loading' | 'error' } | { status: 'ready'; image: LoadedImage }

function QuickTestScreen({ screen, copy, onNext, nextLabel }: {
  screen: Screen
  copy: Copy
  onNext: (record: BlinkRecord) => void
  nextLabel: string
}) {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    const prepare = async () => {
      try {
        const image = screen.source === 'preset' ? renderPreset(screen.id) : await loadBundledScreen(screen.id)
        if (active) setLoad({ status: 'ready', image })
      } catch {
        if (active) setLoad({ status: 'error' })
      }
    }
    void prepare()
    return () => { active = false }
  }, [screen, attempt])

  if (load.status === 'ready') {
    return <BlinkRound image={load.image} copy={copy} quick={{ onNext, nextLabel }} />
  }
  if (load.status === 'loading') return <p role="status" className="py-5 text-slate-300">{copy.quick.loading}</p>
  return (
    <div role="alert" className="space-y-3 py-5 text-rose-200">
      <p>{copy.quick.loadError}</p>
      <button
        type="button"
        onClick={() => {
          setLoad({ status: 'loading' })
          setAttempt((count) => count + 1)
        }}
        className="min-h-12 rounded-lg border border-edge px-5 py-2 font-semibold text-white hover:border-accent"
      >
        {copy.quick.retry}
      </button>
    </div>
  )
}

export default function QuickTest({ copy, onExit }: { copy: Copy; onExit: () => void }) {
  const [records, setRecords] = useState<BlinkRecord[]>([])
  const headingRef = useRef<HTMLHeadingElement>(null)
  const screen = SCREENS[records.length]

  useEffect(() => {
    headingRef.current?.focus()
    window.scrollTo(0, 0)
  }, [records.length])

  return (
    <section className="mx-auto max-w-2xl" aria-labelledby="quick-title">
      {screen ? (
        <>
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 ref={headingRef} id="quick-title" tabIndex={-1} className="text-lg font-bold text-white">
              {copy.quick.title}
            </h2>
            <p role="status" className="font-semibold tabular-nums text-accent">
              {copy.quick.progress(records.length + 1, SCREENS.length)}
            </p>
          </div>
          <QuickTestScreen
            key={screen.id}
            screen={screen}
            copy={copy}
            nextLabel={records.length + 1 === SCREENS.length ? copy.quick.finish : copy.quick.next}
            onNext={(record) => setRecords((previous) => previous.length === records.length ? [...previous, record] : previous)}
          />
        </>
      ) : (
        <div className="space-y-4 rounded-2xl border border-edge bg-panel/70 p-4 sm:p-6">
          <div>
            <h2 ref={headingRef} id="quick-title" tabIndex={-1} className="text-xl font-bold text-white">{copy.quick.thanks}</h2>
            <p className="mt-1 text-sm text-slate-300">{copy.quick.share}</p>
          </div>
          <ResultExport json={JSON.stringify(records, null, 2)} filename="blinklab-test-results.json" copy={copy} all />
          <button type="button" onClick={onExit} className="min-h-12 rounded-lg px-2 text-sm font-semibold text-slate-300 hover:text-white">
            {copy.quick.home}
          </button>
        </div>
      )}
    </section>
  )
}
