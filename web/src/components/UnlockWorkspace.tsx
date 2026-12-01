import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import {
  analyze as apiAnalyze,
  createJob,
  downloadUrl,
  getJob,
  stopJob,
  subscribe,
  type AnalyzeResult,
  type AppConfig,
  type ProgressSnapshot,
} from '../lib/api'
import { elapsed, groupNum, humanBytes } from '../lib/format'
import { PRESSABLE } from '../lib/motion'
import { pushToast } from '../lib/toast'
import { Dropzone } from './Dropzone'
import { PatternBuilder } from './PatternBuilder'
import { ProgressBar } from './ProgressBar'
import { SuggestionCenter } from './SuggestionCenter'
import { Button, Chip, Panel, SectionTitle } from './ui'
import { AlertIcon, BoltIcon, CheckIcon, DownloadIcon, KeyIcon, LockIcon, StopIcon } from './Icons'

const MODE = '#6366f1'
const DEFAULT_RATE = 500_000

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2">
      <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</div>
      <div className="tnum mt-0.5 text-[15px] font-extrabold" style={{ color: 'color-mix(in srgb, var(--mode) 80%, var(--ink))' }}>
        {value}
      </div>
    </div>
  )
}

/** The persistent right-hand console — content changes in place; the left form never disappears. */
function Console({
  snap,
  canStart,
  encryption,
  onStart,
  onStop,
  onReset,
}: {
  snap: ProgressSnapshot | null
  canStart: boolean
  encryption: string | null
  onStart: () => void
  onStop: () => void
  onReset: () => void
}) {
  const [revealed, setRevealed] = useState(false)
  const state = snap?.state ?? 'idle'
  const pct = snap ? Math.max(0, Math.min(100, snap.percent)) : 0
  const running = state === 'running'
  const found = state === 'found'

  const statusText =
    state === 'idle'
      ? 'Ready to start'
      : running
        ? 'Cracking in progress…'
        : found
          ? 'Password recovered'
          : state === 'notfound'
            ? 'No match in that pattern'
            : state === 'stopped'
              ? 'Stopped'
              : 'Something went wrong'

  return (
    <Panel className="mode-panel" >
      <div className="flex items-center gap-2.5">
        <div
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-white"
          style={{ background: 'linear-gradient(135deg, var(--mode), var(--mode-2))' }}
        >
          {found ? <CheckIcon size={18} /> : <KeyIcon size={18} />}
        </div>
        <div className="min-w-0">
          <div className="text-[14px] font-bold leading-tight">{statusText}</div>
          <div className="truncate text-[11.5px] text-[var(--muted)]">{encryption ?? 'Recovery console'}</div>
        </div>
        {snap && (
          <span
            className="tnum ml-auto rounded-full px-2.5 py-1 text-[12px] font-extrabold"
            style={{ background: 'color-mix(in srgb, var(--mode) 16%, transparent)', color: 'color-mix(in srgb, var(--mode) 85%, var(--ink))' }}
          >
            {pct.toFixed(found ? 0 : 1)}%
          </span>
        )}
      </div>

      {/* The star of the show — a big, always-alive progress bar. */}
      <div className="mt-4">
        <ProgressBar percent={found ? 100 : pct} active={running} height={16} />
      </div>

      {/* Live stats (dashes when idle). */}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Stat label="Attempts" value={snap ? groupNum(snap.attempts) : '—'} />
        <Stat label="Speed" value={snap && snap.speed ? `${groupNum(snap.speed)}/s` : '—'} />
        <Stat label="Total" value={snap ? groupNum(snap.total) : '—'} />
        <Stat label="Elapsed" value={snap ? elapsed(snap.elapsedMs) : '—'} />
      </div>

      {/* Found → password + download. */}
      {found && (
        <div className="mt-4 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink-soft)]">
            <KeyIcon size={13} /> Password
          </div>
          <div className="flex items-center gap-1.5">
            <code
              className="min-w-0 flex-1 truncate rounded-lg px-2.5 py-1.5 font-mono text-[14px] font-bold"
              style={{ background: 'color-mix(in srgb, var(--mode) 12%, transparent)', color: 'color-mix(in srgb, var(--mode) 85%, var(--ink))' }}
            >
              {revealed ? snap?.foundPassword : '•'.repeat(Math.min(14, snap?.foundPassword?.length ?? 6))}
            </code>
            <motion.button {...PRESSABLE} onClick={() => setRevealed((r) => !r)} className="lift shrink-0 rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] px-2.5 py-1.5 text-[11.5px] font-semibold text-[var(--ink-soft)]">
              {revealed ? 'Hide' : 'Show'}
            </motion.button>
            <motion.button {...PRESSABLE} onClick={() => snap?.foundPassword && navigator.clipboard?.writeText(snap.foundPassword)} className="lift shrink-0 rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] px-2.5 py-1.5 text-[11.5px] font-semibold text-[var(--ink-soft)]">
              Copy
            </motion.button>
          </div>
        </div>
      )}

      {/* Non-terminal message (not found / stopped / error). */}
      {snap && !running && !found && (
        <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--muted)]">
          {snap.message ?? `Tried ${groupNum(snap.attempts)} combinations.`}
        </p>
      )}

      {/* Action row — swaps verb, never the layout. */}
      <div className="mt-4">
        {state === 'idle' && (
          <Button color={MODE} disabled={!canStart} onClick={onStart} className="w-full">
            <BoltIcon size={18} /> Start cracking
          </Button>
        )}
        {running && (
          <Button variant="tinted" color="#ef4444" onClick={onStop} className="w-full">
            <StopIcon size={17} /> Stop
          </Button>
        )}
        {found && (
          <div className="flex gap-2">
            {snap?.outputOk !== false && (
              <a href={downloadUrl(snap!.id)} className="flex-1">
                <Button color="#22c55e" className="w-full">
                  <DownloadIcon size={18} /> Download
                </Button>
              </a>
            )}
            <Button variant="ghost" onClick={onReset} className={snap?.outputOk === false ? 'flex-1' : ''}>
              Again
            </Button>
          </div>
        )}
        {snap && !running && !found && (
          <Button variant="tinted" color={MODE} onClick={onReset} className="w-full">
            Try a different pattern
          </Button>
        )}
      </div>
    </Panel>
  )
}

export function UnlockWorkspace({
  config,
  onBusyChange,
  resetSignal = 0,
  killSignal = 0,
}: {
  config: AppConfig | null
  onBusyChange?: (busy: boolean) => void
  resetSignal?: number
  killSignal?: number
}) {
  const [file, setFile] = useState<File | null>(null)
  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [pattern, setPattern] = useState('')
  const [snap, setSnap] = useState<ProgressSnapshot | null>(null)
  const unsubRef = useRef<(() => void) | null>(null)
  // The SSE→polling fallback starts a setInterval; track it so reset/kill/unmount can clear it.
  // Without this the poll leaks and can resurrect a cleared snapshot after the user moves on.
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const onBusyRef = useRef(onBusyChange)
  onBusyRef.current = onBusyChange

  // Tear down BOTH the SSE subscription and any polling-fallback interval.
  const teardownStream = useCallback(() => {
    unsubRef.current?.()
    unsubRef.current = null
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  useEffect(() => () => teardownStream(), [teardownStream])

  // Report "a crack is running" up to App; toast the outcome on terminal states.
  useEffect(() => {
    const st = snap?.state
    onBusyRef.current?.(st === 'running')
    if (st && st !== 'running') {
      if (st === 'found') pushToast('Password recovered.', 'success')
      else if (st === 'notfound') pushToast(snap?.message || 'Password not found in that pattern.', 'error')
      else if (st === 'stopped') pushToast('Cracking stopped.', 'info')
      else if (st === 'error') pushToast(snap?.message || 'Something went wrong.', 'error')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap?.state])

  // Keep a ref to the latest snapshot so the global signal effects can read it without re-subscribing.
  const snapRef = useRef(snap)
  snapRef.current = snap

  // Global RESET — stop any running job and wipe the UI clean for the next file.
  useEffect(() => {
    if (resetSignal === 0) return
    teardownStream()
    const s = snapRef.current
    if (s && s.state === 'running') stopJob(s.id).catch(() => {})
    setFile(null)
    setAnalysis(null)
    setAnalyzing(false)
    setPattern('')
    setSnap(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal])

  // Global KILL — stop every running job (leave results on screen).
  useEffect(() => {
    if (killSignal === 0) return
    const s = snapRef.current
    if (s && s.state === 'running') stopJob(s.id).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [killSignal])

  // A new file (or clearing the current one) supersedes whatever job was running/shown for the
  // PREVIOUS file — stop it and empty the console so a stale result/progress never lingers.
  const stopAndClearConsole = useCallback(() => {
    teardownStream()
    const s = snapRef.current
    if (s && s.state === 'running') stopJob(s.id).catch(() => {})
    setSnap(null)
  }, [teardownStream])

  const onFile = useCallback(async (f: File) => {
    stopAndClearConsole()
    setFile(f)
    setAnalysis(null)
    setAnalyzing(true)
    try {
      const result = await apiAnalyze(f)
      setAnalysis(result)
      if (result.encrypted && result.suggestions[0]) setPattern((p) => p || result.suggestions[0].pattern)
    } catch (e) {
      pushToast((e as Error).message, 'error')
    } finally {
      setAnalyzing(false)
    }
  }, [stopAndClearConsole])

  const clearFile = useCallback(() => {
    stopAndClearConsole()
    setFile(null)
    setAnalysis(null)
    setPattern('')
  }, [stopAndClearConsole])

  const start = useCallback(async () => {
    if (!file) return
    try {
      const created = await createJob({ file, pattern })
      setSnap({
        id: created.id,
        state: 'running',
        attempts: 0,
        total: created.total,
        percent: 0,
        speed: 0,
        elapsedMs: 0,
        encryption: analysis?.encryption ?? null,
        foundPassword: null,
        outputOk: null,
        message: null,
      })
      teardownStream()
      unsubRef.current = subscribe(
        created.id,
        (s) => setSnap(s),
        () => {
          // SSE failed → poll. Track the interval so teardownStream can stop it; self-clear on a
          // terminal state. The pollRef guard stops a late tick from resurrecting a cleared console.
          if (pollRef.current) clearInterval(pollRef.current)
          pollRef.current = setInterval(async () => {
            try {
              const s = await getJob(created.id)
              if (!pollRef.current) return
              setSnap(s)
              if (s.state !== 'running') {
                clearInterval(pollRef.current)
                pollRef.current = null
              }
            } catch {
              if (pollRef.current) {
                clearInterval(pollRef.current)
                pollRef.current = null
              }
            }
          }, 500)
        },
      )
    } catch (e) {
      pushToast((e as Error).message, 'error')
    }
  }, [file, pattern, analysis])

  const stop = useCallback(() => {
    if (snap) stopJob(snap.id).catch(() => {})
  }, [snap])

  const reset = useCallback(() => {
    unsubRef.current?.()
    unsubRef.current = null
    setSnap(null)
  }, [])

  const running = snap?.state === 'running'
  // AES-256 (R5/R6) verification is orders of magnitude slower than RC4 — don't quote a 500k/s
  // estimate for it. Once a job is live, the measured speed takes over.
  const baseRate = analysis && analysis.revision != null && analysis.revision >= 5 ? 3_000 : DEFAULT_RATE
  const estRate = snap?.speed && snap.speed > 1000 ? snap.speed : baseRate
  // Whether the pattern panel is interactive — it stays MOUNTED always (just dimmed/disabled) so
  // the layout never jumps when a file is uploaded; only its enabled state changes.
  const canDescribe = !!file && !analyzing && analysis?.encrypted !== false
  const canStart =
    !!file &&
    pattern.trim().length > 0 &&
    analysis?.encrypted !== false &&
    !analysis?.opensWithoutPassword &&
    (!snap || snap.state !== 'running')

  return (
    <div className="space-y-6">
    <div className="grid items-start gap-5 lg:grid-cols-[1.08fr_0.92fr]">
      {/* LEFT — inputs */}
      <div className="space-y-5">
        <Panel className="mode-panel">
          <SectionTitle step={1}>Upload PDF</SectionTitle>
          <Dropzone file={file} onFile={onFile} onClear={clearFile} disabled={analyzing || running} />
          {/* Reserved-height status area — its content changes, but the panel never resizes abruptly. */}
          {/* Fixed height (not min-height) + internal scroll safety net — this box can NEVER resize
              the panel, however many status blocks stack inside it. */}
          <div className="mt-3 h-12 space-y-2 overflow-y-auto pr-0.5">
            {analyzing && <p className="text-[12.5px] text-[var(--muted)]">Analysing the file…</p>}
            {!analyzing && analysis && !analysis.encrypted && (
              <div className="flex items-center gap-2.5 rounded-xl border px-3.5 py-3" style={{ borderColor: 'color-mix(in srgb, #22c55e 32%, transparent)', background: 'color-mix(in srgb, #22c55e 9%, transparent)' }}>
                <CheckIcon size={18} style={{ color: 'color-mix(in srgb, #22c55e 82%, var(--ink))' }} />
                <span className="text-[13px] text-[var(--ink-soft)]">{analysis.hint}</span>
              </div>
            )}
            {!analyzing && analysis?.encrypted && (
              <div className="flex flex-wrap items-center gap-2">
                <Chip color="#f59e0b" filled><LockIcon size={12} /> Protected</Chip>
                {analysis.encryption && <Chip color={MODE}>{analysis.encryption}</Chip>}
                {analysis.pages != null && <Chip color="#64748b">{analysis.pages} pages</Chip>}
                <Chip color="#64748b">{humanBytes(analysis.fileSize)}</Chip>
              </div>
            )}
            {!analyzing && analysis?.opensWithoutPassword && (
              <div
                className="flex items-start gap-2 rounded-xl border px-3.5 py-3 text-[12.5px]"
                style={{ borderColor: 'color-mix(in srgb, #f59e0b 40%, transparent)', background: 'color-mix(in srgb, #f59e0b 10%, transparent)', color: 'var(--ink-soft)' }}
              >
                <AlertIcon size={16} />
                <span>{analysis.hint}</span>
              </div>
            )}
            {!file && <p className="text-[12.5px] text-[var(--muted)]">No file selected yet.</p>}
          </div>
        </Panel>

        {/* Always mounted — only enabled state changes, so the layout never jumps on upload. */}
        <Panel className="mode-panel">
          <SectionTitle
            step={2}
            trailing={!canDescribe ? <span className="text-[11px] font-medium text-[var(--muted)]">upload a file first</span> : undefined}
          >
            Describe the password
          </SectionTitle>
          <div className={canDescribe ? '' : 'pointer-events-none select-none opacity-40'} aria-disabled={!canDescribe}>
            <PatternBuilder value={pattern} onChange={setPattern} estRate={estRate} disabled={running || !canDescribe} />
          </div>
        </Panel>
      </div>

      {/* RIGHT — persistent console (sticky on desktop, below inputs on mobile) */}
      <div className="lg:sticky lg:top-[198px]">
        <Console
          snap={snap}
          canStart={canStart}
          encryption={analysis?.encryption ?? null}
          onStart={start}
          onStop={stop}
          onReset={reset}
        />
        {config && (
          <p className="mt-2.5 px-1 text-[11px] text-[var(--muted)]">
            Engine: {config.effort} effort · adjust with the ⚙ settings.
          </p>
        )}
      </div>
    </div>

      {/* Bottom — document-type password suggestion centre (full width) */}
      <SuggestionCenter onPick={setPattern} disabled={running} />
    </div>
  )
}
