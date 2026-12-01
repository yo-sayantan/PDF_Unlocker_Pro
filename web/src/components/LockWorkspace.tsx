import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { analyze as apiAnalyze, lockPdf, type AnalyzeResult } from '../lib/api'
import { humanBytes } from '../lib/format'
import { PRESSABLE } from '../lib/motion'
import { pushToast } from '../lib/toast'
import { Dropzone } from './Dropzone'
import { ProgressBar } from './ProgressBar'
import { Button, Chip, Field, Panel, SectionTitle } from './ui'
import { AlertIcon, CheckIcon, DownloadIcon, LockIcon, StopIcon } from './Icons'

const LOCK = '#f97316'

function strength(pw: string): { score: number; label: string; color: string } {
  if (!pw) return { score: 0, label: '', color: '#64748b' }
  let score = 0
  if (pw.length >= 8) score++
  if (pw.length >= 12) score++
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++
  if (/\d/.test(pw)) score++
  if (/[^a-zA-Z0-9]/.test(pw)) score++
  score = Math.min(4, score)
  const meta = [
    { label: 'Very weak', color: '#ef4444' },
    { label: 'Weak', color: '#f97316' },
    { label: 'Fair', color: '#f59e0b' },
    { label: 'Strong', color: '#22c55e' },
    { label: 'Very strong', color: '#16a34a' },
  ][score]
  return { score, ...meta }
}

export function LockWorkspace({
  onBusyChange,
  resetSignal = 0,
  killSignal = 0,
}: {
  onBusyChange?: (busy: boolean) => void
  resetSignal?: number
  killSignal?: number
}) {
  const [file, setFile] = useState<File | null>(null)
  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [reveal, setReveal] = useState(false)
  const [locking, setLocking] = useState(false)
  const [result, setResult] = useState<{ url: string; filename: string } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const onBusyRef = useRef(onBusyChange)
  onBusyRef.current = onBusyChange

  useEffect(() => {
    return () => {
      if (result) URL.revokeObjectURL(result.url)
    }
  }, [result])

  // Report "a lock is running" up to App for the tab indicator.
  useEffect(() => {
    onBusyRef.current?.(locking)
  }, [locking])

  // Toast when a lock finishes.
  useEffect(() => {
    if (result) pushToast('PDF locked.', 'success')
  }, [result])

  const resultRef = useRef(result)
  resultRef.current = result

  // Global RESET — abort any in-flight lock and wipe the UI for the next file.
  useEffect(() => {
    if (resetSignal === 0) return
    abortRef.current?.abort()
    if (resultRef.current) URL.revokeObjectURL(resultRef.current.url)
    setResult(null)
    setFile(null)
    setAnalysis(null)
    setPassword('')
    setConfirm('')
    setLocking(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal])

  // Global KILL — abort the in-flight encryption request.
  useEffect(() => {
    if (killSignal === 0) return
    abortRef.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [killSignal])

  const onFile = useCallback(async (f: File) => {
    setFile(f)
    setAnalysis(null)
    setResult(null)
    try {
      setAnalysis(await apiAnalyze(f))
    } catch {
      /* analysis is a nicety */
    }
  }, [])

  const clearFile = useCallback(() => {
    setFile(null)
    setAnalysis(null)
  }, [])

  const alreadyEncrypted = analysis?.encrypted === true
  // You can only set a password once a (non-encrypted) file is loaded — gates the step-2 panel.
  const canSetPassword = !!file && !alreadyEncrypted
  const pwStrength = useMemo(() => strength(password), [password])
  const mismatch = confirm.length > 0 && confirm !== password
  const ready = !!file && password.length > 0 && !mismatch && !alreadyEncrypted
  const canLock = ready && !locking && !result

  const doLock = useCallback(async () => {
    if (!file) return
    setLocking(true)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const { blob, filename } = await lockPdf(file, password, controller.signal)
      setResult({ url: URL.createObjectURL(blob), filename })
    } catch (e) {
      // A user-initiated cancel (kill switch) isn't an error.
      if ((e as Error).name !== 'AbortError') pushToast((e as Error).message, 'error')
    } finally {
      abortRef.current = null
      setLocking(false)
    }
  }, [file, password])

  // Kill switch — abort the in-flight encryption request.
  const cancel = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const reset = useCallback(() => {
    if (result) URL.revokeObjectURL(result.url)
    setResult(null)
    setPassword('')
    setConfirm('')
  }, [result])

  const statusText = result
    ? 'PDF locked'
    : locking
      ? 'Encrypting…'
      : alreadyEncrypted
        ? 'Already protected'
        : ready
          ? 'Ready to lock'
          : 'Set a password'

  return (
    <div className="space-y-6">
    <div className="grid items-start gap-5 lg:grid-cols-[1.08fr_0.92fr]">
      {/* LEFT — inputs */}
      <div className="space-y-5">
        <Panel className="mode-panel">
          <SectionTitle step={1}>Upload PDF to protect</SectionTitle>
          <Dropzone file={file} onFile={onFile} onClear={clearFile} disabled={locking} />
          {/* Reserved-height status area — content changes, but the panel never resizes abruptly. */}
          {/* Fixed height (not min-height) + internal scroll safety net — never resizes the panel. */}
          <div className="mt-3 h-14 space-y-2 overflow-y-auto pr-0.5">
            {alreadyEncrypted && (
              <div className="flex items-start gap-2 rounded-xl border px-3.5 py-3 text-[12.5px]" style={{ borderColor: 'color-mix(in srgb, #f59e0b 40%, transparent)', background: 'color-mix(in srgb, #f59e0b 10%, transparent)', color: 'var(--ink-soft)' }}>
                <AlertIcon size={16} />
                <span>This PDF is already password-protected. Switch to Unlock to remove it first, then lock it anew.</span>
              </div>
            )}
            {file && !alreadyEncrypted && analysis && (
              <div className="flex flex-wrap items-center gap-2">
                <Chip color="#64748b">{humanBytes(analysis.fileSize)}</Chip>
                {analysis.pages != null && <Chip color="#64748b">{analysis.pages} pages</Chip>}
                <Chip color="#22c55e">Not protected — ready</Chip>
              </div>
            )}
            {!file && <p className="text-[12.5px] text-[var(--muted)]">No file selected yet.</p>}
          </div>
        </Panel>

        {/* Always mounted — only enabled state changes, so the layout never jumps on upload. */}
        <Panel className="mode-panel">
          <SectionTitle
            step={2}
            trailing={!canSetPassword ? <span className="text-[11px] font-medium text-[var(--muted)]">upload a file first</span> : undefined}
          >
            Set a password
          </SectionTitle>
          <div className={canSetPassword ? 'space-y-4' : 'space-y-4 pointer-events-none select-none opacity-40'} aria-disabled={!canSetPassword}>
              <Field label="Password" hint={pwStrength.label && <span style={{ color: `color-mix(in srgb, ${pwStrength.color} 82%, var(--ink))` }}>{pwStrength.label}</span>}>
                <div className="flex gap-2">
                  <input
                    type={reveal ? 'text' : 'password'}
                    value={password}
                    disabled={locking || !!result}
                    autoComplete="new-password"
                    placeholder="Choose a password to protect the file"
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-xl border bg-[var(--field)] px-3.5 py-2.5 text-[15px] outline-none transition-colors placeholder:text-[13px] placeholder:text-[var(--muted)]"
                    style={{ borderColor: password ? 'color-mix(in srgb, var(--mode) 45%, transparent)' : 'var(--line-strong)' }}
                  />
                  <motion.button {...PRESSABLE} type="button" onClick={() => setReveal((r) => !r)} className="lift shrink-0 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-[var(--ink-soft)]">
                    {reveal ? 'Hide' : 'Show'}
                  </motion.button>
                </div>
                {password && (
                  <div className="mt-2 flex gap-1">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="h-1.5 flex-1 rounded-full transition-colors" style={{ background: i < pwStrength.score ? pwStrength.color : 'var(--surface-2)' }} />
                    ))}
                  </div>
                )}
              </Field>

              <Field label="Confirm password" hint={mismatch ? <span style={{ color: 'var(--err)' }}>doesn't match</span> : undefined}>
                <input
                  type={reveal ? 'text' : 'password'}
                  value={confirm}
                  disabled={locking || !!result}
                  autoComplete="new-password"
                  placeholder="Re-enter the password"
                  onChange={(e) => setConfirm(e.target.value)}
                  className="w-full rounded-xl border bg-[var(--field)] px-3.5 py-2.5 text-[15px] outline-none transition-colors placeholder:text-[13px] placeholder:text-[var(--muted)]"
                  style={{ borderColor: mismatch ? 'color-mix(in srgb, #ef4444 55%, transparent)' : confirm ? 'color-mix(in srgb, var(--mode) 45%, transparent)' : 'var(--line-strong)' }}
                />
              </Field>
            </div>
          </Panel>
      </div>

      {/* RIGHT — persistent console */}
      <div className="lg:sticky lg:top-[198px]">
        <Panel className="mode-panel">
          <div className="flex items-center gap-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: 'linear-gradient(135deg, var(--mode), var(--mode-2))' }}>
              {result ? <CheckIcon size={18} /> : <LockIcon size={18} />}
            </div>
            <div className="min-w-0">
              <div className="text-[14px] font-bold leading-tight">{statusText}</div>
              <div className="truncate text-[11.5px] text-[var(--muted)]">{result ? 'AES-256 · opens with your password' : 'Protection console'}</div>
            </div>
          </div>

          <div className="mt-4">
            <ProgressBar percent={result ? 100 : 0} indeterminate={locking} active={!!result} height={16} />
          </div>

          <p className="mt-3 text-[12px] leading-relaxed text-[var(--muted)]">
            {result
              ? 'Your file is encrypted. Download it below — keep the password safe; it cannot be recovered unless it matches a searchable pattern.'
              : 'Both the open and owner passwords are set to what you type, so one password fully controls the file.'}
          </p>

          <div className="mt-4">
            {result ? (
              <div className="flex gap-2">
                <a href={result.url} download={result.filename} className="flex-1">
                  <Button color="#22c55e" className="w-full">
                    <DownloadIcon size={18} /> Download
                  </Button>
                </a>
                <Button variant="ghost" onClick={reset}>
                  Again
                </Button>
              </div>
            ) : locking ? (
              <Button variant="tinted" color="#ef4444" onClick={cancel} className="w-full">
                <StopIcon size={17} /> Stop
              </Button>
            ) : (
              <Button color={LOCK} disabled={!canLock} onClick={doLock} className="w-full">
                <LockIcon size={18} /> Lock PDF
              </Button>
            )}
          </div>
        </Panel>
      </div>
    </div>
    </div>
  )
}
