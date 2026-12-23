/**
 * Local, auditable Decision Report export for the Predict tab.
 *
 * This is a new file kind that extends (never replaces) the existing
 * ResultExport, which only serves the Blink Test and Quick Test JSON payloads.
 * It produces three local artifacts from one currently resolved comparison
 * revision:
 *
 *   1. Markdown (.md)   — human readable report with the engine revision and
 *                         parameters, the Before / After / signed delta table,
 *                         both detected thief cells, the pre-smoothing factor
 *                         breakdown when real factor vectors exist, the
 *                         statistical caveats and the calibration context.
 *   2. JSON (.json)     — the closed "blinklab-decision-report" schema v1
 *                         snapshot including the SHA-256 analysisInputDigest
 *                         of the working RGBA buffer for each side.
 *   3. PNG (.png)       — a 1200x675 summary card drawn with Canvas 2D from
 *                         the canonical snapshot (no DOM capture package and
 *                         no dependency on a Stage screenshot).
 *
 * Import re-attaches a previously exported report. The JSON is validated
 * fail-closed, every analysis input digest is recomputed from the supplied
 * originals, and the engine is replayed so the recorded snapshot can be
 * compared against fresh results. Any mismatch leaves the existing comparison
 * completely untouched.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DECISION_REPORT_MAX_BYTES,
  buildDecisionReportFilenameStem,
  collectMissingUploadDigests,
  computeAnalysisInputDigest,
  drawDecisionReportCard,
  formatDecisionReportMarkdown,
  parseAndValidateDecisionReport,
  replayAndVerifyDecisionReport,
  serializeDecisionReportJson,
  type DecisionReportV1,
  type MissingUploadDigestSlot,
  type SideInput,
} from '../data/decisionReport'
import type { AnalyzeResponse } from '../engine/worker'
import {
  loadBundledScreen,
  loadImageFile,
  readAnalysisEngineImage,
  renderPreset,
  type LoadedImage,
} from '../imageUtils'
import type { Copy } from '../strings'

export interface DecisionReportRestorePayload {
  report: DecisionReportV1
  beforeImage: LoadedImage
  afterImage: LoadedImage
  results: AnalyzeResponse
}

export interface DecisionReportExportProps {
  copy: Copy['predict']['report']
  report: DecisionReportV1 | null
  pending: boolean
  beforeCanvas: HTMLCanvasElement | null
  afterCanvas: HTMLCanvasElement | null
  onRestore: (payload: DecisionReportRestorePayload) => void
}

type ImportState =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'needs-assets'; message: string }
  | { kind: 'ok'; message: string }
  | { kind: 'error'; message: string }

/** Blob + object URL download, mirroring the ResultExport download fallback. */
function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

function slotLabel(slot: MissingUploadDigestSlot): string {
  if (slot.sides.length > 1) return 'Before + After'
  return slot.sides[0] === 'before' ? 'Before' : 'After'
}

/**
 * Resolve one side of an imported report back to a loadable image. Bundled
 * assets are resolved from the local registry; local uploads must be supplied
 * by the user so their SHA-256 digest can be recomputed.
 */
async function resolveSideImage(
  side: SideInput,
  uploads: Record<string, LoadedImage>,
): Promise<LoadedImage | null> {
  if (side.source === 'local-upload') {
    return uploads[side.analysisInputDigest] ?? null
  }
  const assetId = side.assetId
  if (!assetId) return null
  try {
    if (side.source === 'legacy-preset') return renderPreset(assetId)
    return await loadBundledScreen(assetId)
  } catch {
    return null
  }
}

export default function DecisionReportExport({
  copy,
  report,
  pending,
  beforeCanvas,
  afterCanvas,
  onRestore,
}: DecisionReportExportProps) {
  const [includeScreenshots, setIncludeScreenshots] = useState(false)
  const [importState, setImportState] = useState<ImportState>({ kind: 'idle' })
  const [pendingSlots, setPendingSlots] = useState<MissingUploadDigestSlot[]>([])
  const [cardError, setCardError] = useState<string | null>(null)
  const cardRef = useRef<HTMLCanvasElement>(null)
  const reportInputRef = useRef<HTMLInputElement>(null)
  const uploadsRef = useRef<Record<string, LoadedImage>>({})
  /** The parsed report awaiting re-attach, so a slot upload can resume it. */
  const importedReportRef = useRef<DecisionReportV1 | null>(null)

  const disabled = pending || report === null

  // Exact preview of the exported PNG summary card.
  useEffect(() => {
    const canvas = cardRef.current
    if (!canvas || !report) return
    let cancelled = false
    const draw = async () => {
      try {
        if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
          await document.fonts.ready
        }
        if (cancelled) return
        drawDecisionReportCard(canvas, report, {
          includeLocalScreenshots: includeScreenshots,
          beforePreview: beforeCanvas,
          afterPreview: afterCanvas,
        })
        if (!cancelled) setCardError(null)
      } catch (error) {
        if (!cancelled) {
          setCardError(error instanceof Error ? error.message : String(error))
        }
      }
    }
    void draw()
    return () => {
      cancelled = true
    }
  }, [report, includeScreenshots, beforeCanvas, afterCanvas])

  const downloadMarkdown = useCallback(() => {
    if (!report) return
    const markdown = formatDecisionReportMarkdown(report)
    triggerDownload(
      new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
      buildDecisionReportFilenameStem(report) + '.md',
    )
  }, [report])

  const downloadJson = useCallback(() => {
    if (!report) return
    const json = serializeDecisionReportJson(report)
    triggerDownload(
      new Blob([json], { type: 'application/json' }),
      buildDecisionReportFilenameStem(report) + '.json',
    )
  }, [report])

  const downloadPng = useCallback(async () => {
    if (!report) return
    const canvas = document.createElement('canvas')
    try {
      if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
        await document.fonts.ready
      }
      drawDecisionReportCard(canvas, report, {
        includeLocalScreenshots: includeScreenshots,
        beforePreview: beforeCanvas,
        afterPreview: afterCanvas,
      })
    } catch (error) {
      setCardError(error instanceof Error ? error.message : String(error))
      return
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        setCardError('The PNG summary card could not be encoded.')
        return
      }
      triggerDownload(blob, buildDecisionReportFilenameStem(report) + '.png')
    }, 'image/png')
  }, [report, includeScreenshots, beforeCanvas, afterCanvas])

  /**
   * Re-attach an imported report: recompute every digest from the supplied
   * originals, replay the exact registered model and compare the recorded
   * snapshot against the fresh results.
   */
  const attemptRestore = useCallback(
    async (candidate: DecisionReportV1): Promise<boolean> => {
      const uploads = uploadsRef.current
      const beforeImage = await resolveSideImage(candidate.comparison.before, uploads)
      if (!beforeImage) {
        setImportState({
          kind: 'error',
          message: copy.needsAssets,
        })
        return false
      }
      const afterImage =
        candidate.comparison.mode === 'pair'
          ? await resolveSideImage(candidate.comparison.after, uploads)
          : beforeImage
      if (!afterImage) {
        setImportState({
          kind: 'error',
          message: copy.needsAssets,
        })
        return false
      }

      let beforePixels
      let afterPixels
      try {
        beforePixels = await readAnalysisEngineImage(beforeImage)
        afterPixels = await readAnalysisEngineImage(afterImage)
      } catch {
        setImportState({ kind: 'error', message: copy.importFailed })
        return false
      }

      const beforeDigest = await computeAnalysisInputDigest(beforePixels)
      if (beforeDigest !== candidate.comparison.before.analysisInputDigest) {
        setImportState({
          kind: 'error',
          message: copy.digestMismatch('Before'),
        })
        return false
      }
      const afterDigest = await computeAnalysisInputDigest(afterPixels)
      if (afterDigest !== candidate.comparison.after.analysisInputDigest) {
        setImportState({
          kind: 'error',
          message: copy.digestMismatch('After'),
        })
        return false
      }

      const replay = await replayAndVerifyDecisionReport(candidate, {
        before: beforePixels,
        after: afterPixels,
      })
      if (!replay.ok) {
        setImportState({ kind: 'error', message: replay.message })
        return false
      }

      onRestore({
        report: replay.replayedReport,
        beforeImage,
        afterImage,
        results: replay.response,
      })
      setPendingSlots([])
      uploadsRef.current = {}
      setImportState({ kind: 'ok', message: copy.importOk })
      return true
    },
    [copy, onRestore],
  )

  const handleImportFile = useCallback(
    async (file: File) => {
      setImportState({ kind: 'busy' })
      uploadsRef.current = {}
      importedReportRef.current = null
      setPendingSlots([])
      try {
        if (file.size > DECISION_REPORT_MAX_BYTES) {
          setImportState({
            kind: 'error',
            message: `Decision Report exceeds the 256 KiB limit (${file.size.toLocaleString('en-US')} bytes).`,
          })
          return
        }
        const parsed = parseAndValidateDecisionReport(await file.text())
        if (!parsed.ok) {
          setImportState({ kind: 'error', message: `${parsed.code}: ${parsed.message}` })
          return
        }
        importedReportRef.current = parsed.report
        const missing = collectMissingUploadDigests(parsed.report)
        if (missing.length > 0) {
          setPendingSlots(missing)
          setImportState({ kind: 'needs-assets', message: copy.needsAssets })
          return
        }
        await attemptRestore(parsed.report)
      } catch {
        setImportState({ kind: 'error', message: copy.importFailed })
      }
    },
    [attemptRestore, copy],
  )

  const handleSlotFile = useCallback(
    async (slot: MissingUploadDigestSlot, file: File) => {
      setImportState({ kind: 'busy' })
      try {
        const loaded = await loadImageFile(file)
        const pixels = await readAnalysisEngineImage(loaded)
        const digest = await computeAnalysisInputDigest(pixels)
        if (digest !== slot.digest) {
          setImportState({
            kind: 'error',
            message: copy.digestMismatch(slotLabel(slot)),
          })
          return
        }
        uploadsRef.current = { ...uploadsRef.current, [slot.digest]: loaded }
        setPendingSlots((prev) => prev.filter((item) => item.digest !== slot.digest))
        const candidate = importedReportRef.current
        if (candidate) await attemptRestore(candidate)
      } catch {
        setImportState({ kind: 'error', message: copy.importFailed })
      }
    },
    [attemptRestore, copy],
  )


  const onReportPicked = useCallback(() => {
    reportInputRef.current?.click()
  }, [])

  const busy = importState.kind === 'busy'

  return (
    <section
      aria-label={copy.title}
      className="min-w-0 space-y-3 rounded-2xl border border-edge bg-panel/60 p-4"
    >
      <div>
        <h2 className="text-base font-bold text-white">{copy.title}</h2>
        <p className="mt-1 text-sm text-slate-400">{copy.intro}</p>
      </div>

      {report ? (
        <dl className="grid gap-1 rounded-lg border border-edge bg-ink/60 p-3 text-xs text-slate-300 sm:grid-cols-2">
          <div className="flex gap-2">
            <dt className="text-slate-400">Engine</dt>
            <dd className="font-mono">
              {report.engine.revision} · {report.engine.modelId} · {report.engine.analysisBox}px
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-slate-400">Mode</dt>
            <dd className="font-mono">
              {report.comparison.mode}
              {report.comparison.fixtureId ? ' · ' + report.comparison.fixtureId : ''}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-slate-400">Before SHA-256</dt>
            <dd className="font-mono">{report.comparison.before.analysisInputDigest.slice(0, 16)}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-slate-400">After SHA-256</dt>
            <dd className="font-mono">{report.comparison.after.analysisInputDigest.slice(0, 16)}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-sm text-slate-400">{pending ? copy.pending : copy.noReport}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          {copy.downloadsLabel}
        </span>
        <button
          type="button"
          onClick={downloadMarkdown}
          disabled={disabled}
          className="min-h-11 rounded-lg border border-edge bg-white/5 px-4 py-2 text-sm font-semibold text-white hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
        >
          {copy.downloadMd}
        </button>
        <button
          type="button"
          onClick={downloadJson}
          disabled={disabled}
          className="min-h-11 rounded-lg border border-edge bg-white/5 px-4 py-2 text-sm font-semibold text-white hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
        >
          {copy.downloadJson}
        </button>
        <button
          type="button"
          onClick={() => void downloadPng()}
          disabled={disabled}
          className="min-h-11 rounded-lg border border-edge bg-white/5 px-4 py-2 text-sm font-semibold text-white hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
        >
          {copy.downloadPng}
        </button>
      </div>

      <label className="flex items-start gap-2 text-sm text-slate-300">
        <input
          type="checkbox"
          checked={includeScreenshots}
          onChange={(event) => setIncludeScreenshots(event.target.checked)}
          className="mt-1 h-4 w-4 accent-sky-400"
        />
        <span>
          {copy.includeScreenshots}
          <span className="block text-xs text-slate-400">{copy.includeScreenshotsHint}</span>
        </span>
      </label>

      <div>
        <h3 className="text-sm font-bold text-slate-200">{copy.previewLabel}</h3>
        <p className="mb-2 text-xs text-slate-400">{copy.previewHint}</p>
        {report ? (
          <canvas
            ref={cardRef}
            width={1200}
            height={675}
            aria-label={copy.previewLabel}
            className="block h-auto w-full rounded-lg border border-edge"
          />
        ) : (
          <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-edge text-xs text-slate-400">
            {copy.noReport}
          </div>
        )}
        {cardError && (
          <p role="alert" className="mt-2 text-sm text-rose-200">
            {cardError}
          </p>
        )}
      </div>

      <div className="border-t border-edge pt-3">
        <h3 className="text-sm font-bold text-slate-200">{copy.importHeading}</h3>
        <p className="mt-1 text-xs text-slate-400">{copy.importHint}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onReportPicked}
            disabled={busy}
            className="min-h-10 rounded-lg border border-accent/50 bg-accent/10 px-4 py-2 text-sm font-semibold text-white hover:bg-accent/20 disabled:opacity-40"
          >
            {copy.importButton}
          </button>
        </div>

        {pendingSlots.length > 0 && (
          <div className="mt-3 space-y-2">
            {pendingSlots.map((slot) => {
              const label = slotLabel(slot)
              return (
                <div key={slot.digest} className="rounded-lg border border-edge bg-ink/60 p-3">
                  <p className="text-sm font-semibold text-slate-200">{copy.assetSlot(label)}</p>
                  <p className="mb-2 break-all font-mono text-[11px] text-slate-400">
                    {slot.digest}
                  </p>
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    aria-label={copy.assetSlot(label)}
                    disabled={busy}
                    onChange={(event) => {
                      const file = event.target.files && event.target.files[0]
                      event.target.value = ''
                      if (file) void handleSlotFile(slot, file)
                    }}
                    className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border file:border-edge file:bg-white/5 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white"
                  />
                </div>
              )
            })}
          </div>
        )}

        <p
          role={importState.kind === 'error' ? 'alert' : 'status'}
          className={
            'mt-2 text-sm ' +
            (importState.kind === 'error'
              ? 'text-rose-200'
              : importState.kind === 'ok'
                ? 'text-emerald-200'
                : 'text-slate-400')
          }
        >
          {importState.kind === 'error' || importState.kind === 'ok' || importState.kind === 'needs-assets'
            ? importState.message
            : ''}
        </p>
      </div>

      <input
        ref={reportInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          if (file) void handleImportFile(file)
        }}
      />
    </section>
  )
}
