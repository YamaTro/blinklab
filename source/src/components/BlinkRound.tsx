import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { LoadedImage } from '../imageUtils'
import type { Copy } from '../strings'
import ResultExport from './ResultExport'

export interface BlinkRecord {
  imageId: string
  clickX: number
  clickY: number
  secondsToClick: number
  sentence: string
  timestamp: string
}

interface BlinkRoundProps {
  image: LoadedImage | null
  copy: Copy
  quick?: { onNext: (record: BlinkRecord) => void; nextLabel: string }
}

type Step = 'idle' | 'exposing' | 'probe' | 'sentence' | 'done'

const EXPOSURE_MS = 5000

export default function BlinkRound({ image, copy, quick }: BlinkRoundProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const probeHintRef = useRef<HTMLParagraphElement>(null)
  const hintId = useId()
  const [step, setStep] = useState<Step>(quick ? 'exposing' : 'idle')
  const [remaining, setRemaining] = useState(EXPOSURE_MS / 1000)
  const [sentence, setSentence] = useState('')
  const [record, setRecord] = useState<BlinkRecord | null>(null)
  const [probeX, setProbeX] = useState(50)
  const [probeY, setProbeY] = useState(50)
  const [showProbePoint, setShowProbePoint] = useState(false)
  const [showHint, setShowHint] = useState(false)
  const exposeStart = useRef(0)
  const blurred = step === 'probe'
  const showCanvas = !quick || step === 'exposing' || blurred

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !image || !showCanvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, image.width, image.height)
    if (blurred) {
      const small = document.createElement('canvas')
      small.width = 24
      small.height = Math.max(1, Math.round((24 * image.height) / image.width))
      const smallCtx = small.getContext('2d')
      if (smallCtx) {
        smallCtx.drawImage(image.canvas, 0, 0, small.width, small.height)
        ctx.drawImage(small, 0, 0, image.width, image.height)
      }
      ctx.fillStyle = 'rgba(7,11,19,0.35)'
      ctx.fillRect(0, 0, image.width, image.height)
    } else {
      ctx.drawImage(image.canvas, 0, 0)
    }
  }, [blurred, image, showCanvas])

  useLayoutEffect(() => {
    if (step !== 'exposing') return
    exposeStart.current = performance.now()
    const countdown = window.setInterval(() => {
      const left = Math.max(0, EXPOSURE_MS - (performance.now() - exposeStart.current))
      setRemaining(Math.ceil(left / 1000))
    }, 100)
    const exposure = window.setTimeout(() => {
      window.clearInterval(countdown)
      setStep('probe')
    }, EXPOSURE_MS)
    return () => {
      window.clearInterval(countdown)
      window.clearTimeout(exposure)
    }
  }, [step])

  useLayoutEffect(() => {
    if (step === 'probe') probeHintRef.current?.focus({ preventScroll: true })
    if (step === 'sentence') fieldRef.current?.focus()
  }, [step])

  const start = () => {
    setSentence('')
    setRecord(null)
    setProbeX(50)
    setProbeY(50)
    setShowProbePoint(false)
    setRemaining(EXPOSURE_MS / 1000)
    setStep('exposing')
  }

  const recordProbe = (nx: number, ny: number) => {
    if (!image) return
    const secondsToClick = (performance.now() - exposeStart.current) / 1000
    setRecord({
      imageId: image.id,
      clickX: Math.round(Math.max(0, Math.min(1, nx)) * image.width),
      clickY: Math.round(Math.max(0, Math.min(1, ny)) * image.height),
      secondsToClick: Number(secondsToClick.toFixed(2)),
      sentence: '',
      timestamp: new Date().toISOString(),
    })
    setStep('sentence')
  }

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (step !== 'probe' || !image) return
    const rect = event.currentTarget.getBoundingClientRect()
    const nx = (event.clientX - rect.left) / rect.width
    const ny = (event.clientY - rect.top) / rect.height
    recordProbe(nx, ny)
  }

  const saveSentence = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!record) return
    const answer = sentence.trim()
    if (quick && !answer && !showHint) {
      setShowHint(true)
      fieldRef.current?.focus()
      return
    }
    const next = { ...record, sentence: answer }
    if (quick) quick.onNext(next)
    else {
      setRecord(next)
      setStep('done')
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl rounded-2xl border border-edge bg-panel/70 p-4 sm:p-5">
      {!quick && (
        <>
          <h2 className="text-lg font-bold text-white">{copy.blink.title}</h2>
          <p className="mt-1 text-sm text-slate-400">{copy.blink.about}</p>
        </>
      )}

      {(step === 'exposing' || blurred) && (
        <div className={'mb-3 flex min-h-10 items-center gap-3 ' + (quick ? '' : 'mt-4')}>
          <p role="status" className={'flex-1 text-sm ' + (blurred ? 'font-semibold text-accent' : 'text-slate-300')}>
            {blurred ? copy.blink.tap : copy.blink.look}
          </p>
          <span
            aria-label={step === 'exposing' ? copy.blink.countdown(remaining) : undefined}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-edge bg-ink font-mono text-lg font-bold text-white"
            style={{ visibility: step === 'exposing' ? 'visible' : 'hidden' }}
          >
            {remaining}
          </span>
        </div>
      )}

      {showCanvas && (
        <div
          className={'relative mx-auto w-full overflow-hidden rounded-xl bg-ink ring-1 ring-edge ' +
            (quick ? 'blink-quick-canvas ' : '') +
            (step === 'idle' || step === 'done' || step === 'sentence' ? 'mt-4' : '')}
          style={quick && image ? { '--screen-aspect': image.width / image.height } as React.CSSProperties : undefined}
        >
          <canvas
            ref={canvasRef}
            width={image?.width}
            height={image?.height}
            onClick={handleCanvasClick}
            role="img"
            aria-label={blurred ? copy.blink.probeImage : image ? copy.blink.exposureImage : copy.predict.stage.noImage}
            className={'block h-auto w-full ' + (blurred ? 'cursor-crosshair' : '')}
          />
          {blurred && showProbePoint && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute z-10 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white ring-2 ring-ink"
              style={{ left: Math.min(98, Math.max(2, probeX)) + '%', top: Math.min(98, Math.max(2, probeY)) + '%' }}
            />
          )}
        </div>
      )}

      {step === 'probe' && image && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            recordProbe(probeX / 100, probeY / 100)
          }}
          className="mt-3 space-y-2 rounded-xl border border-edge bg-ink/60 p-3"
        >
          <p ref={probeHintRef} tabIndex={-1} className="text-xs font-semibold text-slate-200">{copy.blink.probeTitle}</p>
          <p id={hintId} className="text-[11px] text-slate-300">{copy.blink.probeHint}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="text-[11px] text-slate-300">
              {copy.blink.probeX} (%)
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={probeX}
                onFocus={() => setShowProbePoint(true)}
                onChange={(event) => setProbeX(Number(event.target.value))}
                aria-valuetext={probeX + '%'}
                aria-describedby={hintId}
                className="mt-1 min-h-11 w-full accent-accent"
              />
            </label>
            <label className="text-[11px] text-slate-300">
              {copy.blink.probeY} (%)
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={probeY}
                onFocus={() => setShowProbePoint(true)}
                onChange={(event) => setProbeY(Number(event.target.value))}
                aria-valuetext={probeY + '%'}
                aria-describedby={hintId}
                className="mt-1 min-h-11 w-full accent-accent"
              />
            </label>
          </div>
          <button
            type="submit"
            className="min-h-12 w-full rounded-lg bg-accent px-5 py-2 font-bold text-ink hover:bg-sky-300 sm:w-auto"
          >
            {copy.blink.probeSubmit}
          </button>
        </form>
      )}

      {step === 'idle' && (
        <button
          type="button"
          onClick={start}
          disabled={!image}
          className="mt-4 min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-bold text-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          {image ? copy.blink.start : copy.blink.noScreen}
        </button>
      )}

      {step === 'sentence' && record && (
        <form onSubmit={saveSentence} className="space-y-3">
          {!quick && <p className="mt-4 text-sm text-slate-300">{copy.blink.tapped(record.clickX, record.clickY)}</p>}
          <label className="block text-sm font-medium text-slate-200">
            {copy.blink.prompt}
            <textarea
              ref={fieldRef}
              value={sentence}
              onChange={(event) => setSentence(event.target.value)}
              rows={3}
              aria-describedby={showHint && !sentence.trim() ? hintId : undefined}
              className={'mt-2 block w-full rounded-lg border bg-ink px-3 py-2 text-base text-white ' + (showHint && !sentence.trim() ? 'border-amber-300' : 'border-edge')}
              placeholder={copy.blink.placeholder}
            />
          </label>
          {showHint && !sentence.trim() && <p id={hintId} role="status" className="text-sm text-amber-200">{copy.blink.hint}</p>}
          <button
            type="submit"
            className="min-h-12 w-full rounded-lg bg-accent px-5 py-2 font-bold text-ink hover:bg-sky-300 sm:w-auto"
          >
            {quick?.nextLabel ?? copy.blink.save}
          </button>
        </form>
      )}

      {step === 'done' && record && (
        <div className="mt-4">
          <ResultExport
            json={JSON.stringify(record, null, 2)}
            filename={'blinklab-test-' + record.imageId + '.json'}
            copy={copy}
            onRestart={start}
          />
        </div>
      )}
    </div>
  )
}
