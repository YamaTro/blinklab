import { useEffect, useRef, useState } from 'react'
import type { Copy } from '../strings'

interface ResultExportProps {
  json: string
  filename: string
  copy: Copy
  all?: boolean
  onRestart?: () => void
}

export default function ResultExport({ json, filename, copy, all, onRestart }: ResultExportProps) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const copiedTimer = useRef<number>()
  const results = useRef<HTMLTextAreaElement>(null)

  useEffect(() => () => window.clearTimeout(copiedTimer.current), [])

  const copyJson = async () => {
    let copied = false
    try {
      await navigator.clipboard.writeText(json)
      copied = true
    } catch {
      const area = results.current ?? document.createElement('textarea')
      if (!results.current) {
        area.value = json
        area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
        document.body.appendChild(area)
      }
      area.focus()
      area.select()
      try {
        copied = document.execCommand('copy')
      } catch {
        copied = false
      } finally {
        if (area !== results.current) area.remove()
      }
    }
    window.clearTimeout(copiedTimer.current)
    setCopyStatus(copied ? 'copied' : 'error')
    if (copied) copiedTimer.current = window.setTimeout(() => setCopyStatus('idle'), 2000)
  }

  const downloadJson = () => {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  return (
    <div className="min-w-0 space-y-3">
      {all ? (
        <textarea
          ref={results}
          aria-label={copy.blink.json}
          readOnly
          value={json}
          rows={10}
          spellCheck={false}
          className="block max-h-80 w-full overflow-auto rounded-lg border border-edge bg-ink p-3 font-mono text-sm text-slate-200"
        />
      ) : (
        <pre tabIndex={0} aria-label={copy.blink.json} className="max-h-80 overflow-auto rounded-lg border border-edge bg-ink p-3 text-xs text-slate-200">
          {json}
        </pre>
      )}
      <div className={'flex gap-2 ' + (all ? 'flex-col sm:flex-row' : 'flex-wrap')}>
        <button
          type="button"
          onClick={copyJson}
          className={all
            ? 'min-h-12 rounded-lg bg-accent px-5 py-3 font-bold text-ink hover:bg-sky-300'
            : 'rounded-lg border border-edge bg-white/5 px-4 py-2 text-sm font-semibold text-white hover:border-accent'}
        >
          {copyStatus === 'copied' ? copy.blink.copied : all ? copy.quick.copyAll : copy.blink.copy}
        </button>
        <button
          type="button"
          onClick={downloadJson}
          className="rounded-lg border border-edge bg-white/5 px-4 py-2 text-sm font-semibold text-white hover:border-accent data-[all=true]:min-h-12"
          data-all={all}
        >
          {copy.blink.download}
        </button>
        {onRestart && (
          <button
            type="button"
            onClick={onRestart}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-ink"
          >
            {copy.blink.again}
          </button>
        )}
      </div>
      <p role="status" className={copyStatus === 'error' ? 'text-sm text-rose-200' : 'sr-only'}>
        {copyStatus === 'copied' ? copy.blink.copied : copyStatus === 'error' ? copy.blink.copyError : ''}
      </p>
    </div>
  )
}
