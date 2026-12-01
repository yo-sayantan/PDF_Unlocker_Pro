import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { AppConfig, Effort, EngineMode } from '../lib/api'
import { DIALOG, PRESSABLE, SCRIM } from '../lib/motion'
import { Button, Field, hue } from './ui'
import { GearIcon, XIcon } from './Icons'

const PURPLE = '#a855f7'

const COMBO_PRESETS = [
  { v: 1_000_000, l: '1 million' },
  { v: 100_000_000, l: '100 million' },
  { v: 1_000_000_000, l: '1 billion' },
  { v: 100_000_000_000, l: '100 billion' },
  { v: 1_000_000_000_000, l: '1 trillion (default)' },
  { v: 100_000_000_000_000, l: '100 trillion (max)' },
]

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-3 text-[11px] font-bold uppercase tracking-[0.05em] text-[var(--muted)]">{title}</div>
      <div className="space-y-4">{children}</div>
    </section>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  color = PURPLE,
}: {
  value: T
  options: { value: T; label: string; hint?: string }[]
  onChange: (v: T) => void
  color?: string
}) {
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-1" style={hue(color)}>
      {options.map((o) => {
        const active = o.value === value
        return (
          <motion.button
            key={o.value}
            {...PRESSABLE}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className="min-w-0 rounded-lg px-2 py-2 text-center text-[12.5px] font-bold transition-colors"
            style={
              active
                ? { background: `color-mix(in srgb, ${color} 20%, transparent)`, color: `color-mix(in srgb, ${color} 85%, var(--ink))`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 45%, transparent)` }
                : { color: 'var(--muted)' }
            }
          >
            <div className="truncate">{o.label}</div>
            {o.hint && <div className="mt-0.5 truncate text-[10px] font-medium opacity-80">{o.hint}</div>}
          </motion.button>
        )
      })}
    </div>
  )
}

function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
}: {
  value: number
  onChange: (n: number) => void
  min: number
  max: number
  step?: number
  suffix?: string
}) {
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-2 min-w-0 flex-1 cursor-pointer"
        style={{ accentColor: PURPLE }}
      />
      <div className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--field)] px-2.5 py-1.5">
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="tnum w-16 bg-transparent text-right text-[13px] font-bold outline-none"
        />
        {suffix && <span className="text-[11.5px] text-[var(--muted)]">{suffix}</span>}
      </div>
    </div>
  )
}

export function SettingsSheet({
  open,
  onClose,
  config,
  onSave,
  saving,
  error,
}: {
  open: boolean
  onClose: () => void
  config: AppConfig | null
  onSave: (next: AppConfig) => Promise<unknown>
  saving: boolean
  error: string | null
}) {
  const [draft, setDraft] = useState<AppConfig | null>(config)

  useEffect(() => {
    if (open) setDraft(config)
  }, [open, config])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const comboOptions = draft && COMBO_PRESETS.some((p) => p.v === draft.maxCombinations)
    ? COMBO_PRESETS
    : draft
      ? [{ v: draft.maxCombinations, l: draft.maxCombinations.toLocaleString() }, ...COMBO_PRESETS]
      : COMBO_PRESETS

  return (
    <AnimatePresence>
      {open && draft && (
        <motion.div
          className="fixed inset-0 z-50 grid place-items-center p-4"
          {...SCRIM}
          style={{ background: 'var(--scrim)' }}
          onClick={onClose}
        >
          <motion.div
            {...DIALOG}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Engine settings"
            className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[var(--line-strong)] bg-white shadow-[var(--shadow-sheet)] dark:bg-[#0f1217]"
            style={hue(PURPLE)}
          >
            {/* Header (fixed) */}
            <div className="flex items-center gap-3 border-b border-[var(--line)] px-6 py-5">
              <div className="grid h-9 w-9 place-items-center rounded-xl text-white" style={{ background: `linear-gradient(135deg, ${PURPLE}, #6366f1)` }}>
                <GearIcon size={18} />
              </div>
              <div>
                <h2 className="text-[16px] font-extrabold">Engine settings</h2>
                <p className="text-[12px] text-[var(--muted)]">Saved to the server · applies to new jobs</p>
              </div>
              <motion.button
                {...PRESSABLE}
                onClick={onClose}
                aria-label="Close settings"
                className="lift ml-auto grid h-8 w-8 place-items-center rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-[var(--muted)]"
              >
                <XIcon size={16} />
              </motion.button>
            </div>

            {/* Body (scrolls) */}
            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              <Group title="Performance">
                <Field label="Speed vs. thoroughness (effort)" hint="higher = more cores used">
                  <Segmented<Effort>
                    value={draft.effort}
                    onChange={(effort) => setDraft({ ...draft, effort })}
                    options={[
                      { value: 'low', label: 'Low', hint: 'light' },
                      { value: 'balanced', label: 'Balanced', hint: 'default' },
                      { value: 'max', label: 'Max', hint: 'fastest' },
                    ]}
                  />
                </Field>
                <Field label="Decryption engine (strength)" hint="fast = clone-free verifier">
                  <Segmented<EngineMode>
                    value={draft.engineMode}
                    onChange={(engineMode) => setDraft({ ...draft, engineMode })}
                    color="#0ea5e9"
                    options={[
                      { value: 'fast', label: 'Fast', hint: 'recommended' },
                      { value: 'safe', label: 'Compatibility', hint: 'slower' },
                    ]}
                  />
                </Field>
                <Field label="Worker threads" hint={draft.workers === 0 ? 'auto (all cores)' : `${draft.workers} threads`}>
                  <NumberField value={draft.workers} min={0} max={draft.maxWorkers} onChange={(workers) => setDraft({ ...draft, workers })} suffix={draft.workers === 0 ? 'auto' : ''} />
                </Field>
              </Group>

              <Group title="Limits & history">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Max upload size">
                    <NumberField value={draft.maxUploadMb} min={1} max={500} onChange={(maxUploadMb) => setDraft({ ...draft, maxUploadMb })} suffix="MB" />
                  </Field>
                  <Field label="Keep job files for">
                    <NumberField value={draft.retentionMinutes} min={0} max={1440} step={10} onChange={(retentionMinutes) => setDraft({ ...draft, retentionMinutes })} suffix="min" />
                  </Field>
                </div>
                <Field label="Max search space" hint="refuse patterns bigger than this">
                  <div className="relative">
                    <select
                      value={String(draft.maxCombinations)}
                      onChange={(e) => setDraft({ ...draft, maxCombinations: Number(e.target.value) })}
                      className="w-full appearance-none rounded-xl border border-[var(--line-strong)] bg-[var(--field)] py-2.5 pl-3.5 pr-9 text-[13.5px] font-semibold outline-none"
                    >
                      {comboOptions.map((o) => (
                        <option key={o.v} value={o.v}>
                          {o.l} combinations
                        </option>
                      ))}
                    </select>
                    <svg className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" width="14" height="14" viewBox="0 0 12 12" fill="none">
                      <path d="M3 4.5 6 7.5 9 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                </Field>
                <Field label="History size" hint="recent jobs kept with their files">
                  <NumberField value={draft.historyLimit} min={0} max={200} step={5} onChange={(historyLimit) => setDraft({ ...draft, historyLimit })} suffix="jobs" />
                </Field>
              </Group>

              {error && <p className="text-[12.5px] text-[var(--err)]">{error}</p>}
            </div>

            {/* Footer (fixed) */}
            <div className="flex justify-end gap-2 border-t border-[var(--line)] px-6 py-4">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                color={PURPLE}
                disabled={saving}
                onClick={async () => {
                  await onSave(draft)
                  onClose()
                }}
              >
                {saving ? 'Saving…' : 'Save settings'}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
