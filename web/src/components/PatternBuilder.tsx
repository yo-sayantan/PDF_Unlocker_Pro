import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import {
  blankAtCursor,
  CLASS_ALIAS,
  CLASS_SIZE,
  estimateDuration,
  groupBig,
  humanBig,
  insertBlank,
  isParseError,
  LEGEND,
  MAX_BLANK_COUNT,
  parsePattern,
  replaceBlank,
  type ClassName,
  type Token,
} from '../lib/patterns'
import { PRESSABLE } from '../lib/motion'
import { Field } from './ui'

/** Small caps section label for the sub-sections (insert, blank editor, legend). */
function SubLabel({ children }: { children: ReactNode }) {
  return <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--muted)]">{children}</div>
}

const CASE_OPTIONS: { key: ClassName; label: string }[] = [
  { key: 'letter', label: 'Any case' },
  { key: 'upper', label: 'UPPER' },
  { key: 'lower', label: 'lower' },
]

/**
 * Pattern input + the password-format hint system. The grammar is "Bracketed Blanks": type the
 * part of the password you already know bare — letters, digits, @ # . ! - and the rest, no
 * escaping, ever — and wrap each unknown part in a blank like [digit] or [digit*4]. Three class
 * buttons insert a blank at the cursor; selecting an inserted blank reveals a count stepper and
 * (for letters) a case toggle, so the whole grammar is buildable without typing brackets by hand.
 */
export function PatternBuilder({
  value,
  onChange,
  estRate,
  disabled,
}: {
  value: string
  onChange: (v: string) => void
  estRate: number
  disabled?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState(value.length)

  const parsed = useMemo(() => parsePattern(value), [value])
  const error = isParseError(parsed) ? parsed : null
  const combos = value && !isParseError(parsed) ? parsed.combinations : null
  const selected = useMemo(() => blankAtCursor(value, cursor), [value, cursor])

  const syncCursor = useCallback(() => {
    const el = inputRef.current
    if (el) setCursor(el.selectionStart ?? value.length)
  }, [value.length])

  const applyChange = useCallback(
    (next: string, nextCursor: number) => {
      onChange(next)
      setCursor(nextCursor)
      // The input re-renders with the new value before React commits the caret move, so set it on
      // the next frame — otherwise the browser leaves the caret at its pre-edit position.
      requestAnimationFrame(() => inputRef.current?.setSelectionRange(nextCursor, nextCursor))
    },
    [onChange],
  )

  const insert = useCallback(
    (cls: ClassName) => {
      if (disabled) return
      const { value: next, cursor: nc } = insertBlank(value, cursor, cls)
      applyChange(next, nc)
      inputRef.current?.focus()
    },
    [applyChange, cursor, disabled, value],
  )

  const setSelectedClass = useCallback(
    (cls: ClassName) => {
      if (!selected || disabled) return
      const { value: next, cursor: nc } = replaceBlank(value, selected.start, selected.end, cls, selected.count)
      applyChange(next, nc)
      inputRef.current?.focus()
    },
    [applyChange, disabled, selected, value],
  )

  const setSelectedCount = useCallback(
    (count: number) => {
      if (!selected || disabled) return
      const clamped = Math.min(MAX_BLANK_COUNT, Math.max(1, count))
      const { value: next, cursor: nc } = replaceBlank(value, selected.start, selected.end, selected.class, clamped)
      applyChange(next, nc)
      inputRef.current?.focus()
    },
    [applyChange, disabled, selected, value],
  )

  const selectToken = useCallback(
    (start: number) => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(start + 1, start + 1)
      setCursor(start + 1)
    },
    [],
  )

  const isCaseClass = selected && (selected.class === 'letter' || selected.class === 'upper' || selected.class === 'lower')

  return (
    <div className="space-y-5">
      {/* 1 — the pattern field */}
      <Field
        label="Password pattern"
        htmlFor="pattern"
        hint={
          <span>
            unknowns go in <code className="rounded bg-[var(--surface-2)] px-1 font-mono">[brackets]</code>
          </span>
        }
      >
        <input
          ref={inputRef}
          id="pattern"
          value={value}
          disabled={disabled}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder="e.g. RAVI[digit*4] · [digit*6] · ABCDE1234F[digit*8]"
          onChange={(e) => {
            onChange(e.target.value)
            requestAnimationFrame(syncCursor)
          }}
          onClick={syncCursor}
          onKeyUp={syncCursor}
          onSelect={syncCursor}
          className="w-full rounded-xl border bg-[var(--field)] px-3.5 py-2.5 font-mono text-[15px] tracking-wide outline-none transition-colors placeholder:font-sans placeholder:text-[13px] placeholder:text-[var(--muted)]"
          style={{
            borderColor: value
              ? error
                ? 'color-mix(in srgb, #ef4444 55%, transparent)'
                : 'color-mix(in srgb, var(--mode) 50%, transparent)'
              : 'var(--line-strong)',
          }}
        />
      </Field>

      {/* 2 — error, or the live breakdown + search-space preview */}
      {error ? (
        <div
          className="rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed"
          style={{ borderColor: 'color-mix(in srgb, #ef4444 40%, transparent)', background: 'color-mix(in srgb, #ef4444 8%, transparent)', color: 'var(--ink-soft)' }}
        >
          {error.message}
        </div>
      ) : (
        value && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2.5">
              {(parsed as { tokens: Token[] }).tokens.map((t, i) =>
                t.kind === 'literal' ? (
                  <span key={i} className="rounded-md bg-[var(--surface-solid)] px-1.5 py-0.5 font-mono text-[12.5px] font-semibold text-[var(--ink-soft)]">
                    {t.text}
                  </span>
                ) : (
                  <BlankChip key={i} token={t} selected={!!selected && selected.start === t.start} onClick={() => selectToken(t.start)} />
                ),
              )}
            </div>

            {combos != null && (
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-4 py-3">
                <div>
                  <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--muted)]">Combinations</div>
                  <div className="tnum mt-0.5 text-[15px] font-extrabold" style={{ color: 'color-mix(in srgb, var(--mode) 82%, var(--ink))' }} title={groupBig(combos)}>
                    {humanBig(combos)}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--muted)]">Worst-case time</div>
                  <div className="tnum mt-0.5 text-[15px] font-extrabold" style={{ color: 'color-mix(in srgb, #f59e0b 82%, var(--ink))' }}>
                    ≤ {estimateDuration(combos, estRate)}
                  </div>
                </div>
              </div>
            )}
          </div>
        )
      )}

      {/* 3 — insert a blank + (when one is selected) edit its class/case/count */}
      <section className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
        <SubLabel>Insert an unknown part</SubLabel>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {LEGEND.map((l) => (
            <motion.button
              key={l.key}
              {...(disabled ? {} : PRESSABLE)}
              type="button"
              disabled={disabled}
              onClick={() => insert(l.key)}
              title={l.hint}
              className="lift flex flex-col items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] px-2 py-2.5 text-center"
            >
              <span className="text-[12.5px] font-bold">{l.label}</span>
              <code
                className="rounded px-1.5 py-[1px] font-mono text-[10.5px] font-bold"
                style={{ background: 'color-mix(in srgb, var(--mode) 16%, transparent)', color: 'color-mix(in srgb, var(--mode) 85%, var(--ink))' }}
              >
                [{CLASS_ALIAS[l.key]}]
              </code>
            </motion.button>
          ))}
        </div>

        {selected && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15 }}
            className="mt-3 space-y-3 rounded-xl border px-3.5 py-3"
            style={{ borderColor: 'color-mix(in srgb, var(--mode) 35%, transparent)', background: 'color-mix(in srgb, var(--mode) 7%, transparent)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] font-bold text-[var(--ink-soft)]">
                Editing <code className="font-mono">{selected.count > 1 ? `[${selected.class}*${selected.count}]` : `[${selected.class}]`}</code>
              </span>
              <span className="text-[11px] text-[var(--muted)]">{CLASS_SIZE[selected.class]} possibilities each</span>
            </div>

            {isCaseClass && (
              <div className="flex gap-1.5">
                {CASE_OPTIONS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedClass(c.key)}
                    className="flex-1 rounded-lg border px-2 py-1.5 text-[12px] font-semibold transition-colors"
                    style={
                      selected.class === c.key
                        ? { borderColor: 'transparent', background: 'var(--mode)', color: '#fff' }
                        : { borderColor: 'var(--line)', background: 'var(--surface-solid)', color: 'var(--ink-soft)' }
                    }
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2">
              <span className="text-[11.5px] font-medium text-[var(--muted)]">How many</span>
              <div className="ml-auto flex items-center gap-1.5">
                <StepButton disabled={disabled || selected.count <= 1} onClick={() => setSelectedCount(selected.count - 1)}>
                  −
                </StepButton>
                <CountInput
                  // Remount with a fresh draft whenever a DIFFERENT blank is selected (not on every
                  // count change — replaceBlank keeps `start` stable, so the draft persists through
                  // the blank's own count edits instead of snapping back each keystroke).
                  key={selected.start}
                  count={selected.count}
                  disabled={disabled}
                  onCommit={setSelectedCount}
                />
                <StepButton disabled={disabled || selected.count >= MAX_BLANK_COUNT} onClick={() => setSelectedCount(selected.count + 1)}>
                  +
                </StepButton>
              </div>
            </div>
          </motion.div>
        )}

        <p className="mt-3 text-[11.5px] leading-relaxed text-[var(--muted)]">
          Everything else is typed exactly as it is — letters, digits, and symbols like{' '}
          <code className="font-mono">@ # . ! -</code> never need escaping. Each blank also has a short form for long
          patterns — <code className="font-mono">[d]</code> works the same as <code className="font-mono">[digit]</code>,{' '}
          <code className="font-mono">[l]</code> same as <code className="font-mono">[letter]</code>. A letter-or-digit blank
          (no symbols) is <code className="font-mono">[alnum]</code> / <code className="font-mono">[w]</code>. Only{' '}
          <code className="font-mono">[</code>, <code className="font-mono">]</code> and <code className="font-mono">\</code> are
          special — to use one of those as a real character, write <code className="font-mono">\[</code>,{' '}
          <code className="font-mono">\]</code> or <code className="font-mono">\\</code>.
        </p>
      </section>
    </div>
  )
}

/**
 * The count's text field, as a local draft — NOT directly bound to `count`. Clearing the field to
 * retype a number (e.g. 5 → 24) must not snap back to a committed value mid-edit; only a value that
 * actually parses to 1..MAX is pushed up to the pattern, and on blur an invalid/empty draft reverts
 * to the last real count instead of silently becoming 1.
 */
function CountInput({ count, disabled, onCommit }: { count: number; disabled?: boolean; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState(String(count))

  // Re-sync when `count` changes for a reason OTHER than this field's own typing — the ± stepper
  // buttons. A commit this field just made matches `draft` already, so this is a harmless no-op then.
  useEffect(() => setDraft(String(count)), [count])

  return (
    <input
      type="number"
      min={1}
      max={MAX_BLANK_COUNT}
      value={draft}
      disabled={disabled}
      onChange={(e) => {
        const text = e.target.value
        setDraft(text)
        if (/^[0-9]+$/.test(text)) {
          const n = Number(text)
          if (n >= 1 && n <= MAX_BLANK_COUNT) onCommit(n)
        }
      }}
      onBlur={() => setDraft(String(count))}
      className="no-spinner tnum h-8 w-14 rounded-lg border border-[var(--line-strong)] bg-[var(--field)] text-center text-[13px] font-bold outline-none"
    />
  )
}

function StepButton({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <motion.button
      {...(disabled ? {} : PRESSABLE)}
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="lift grid h-8 w-8 place-items-center rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] text-[14px] font-bold text-[var(--ink-soft)] disabled:opacity-40"
    >
      {children}
    </motion.button>
  )
}

function BlankChip({ token, selected, onClick }: { token: Extract<Token, { kind: 'blank' }>; selected: boolean; onClick: () => void }) {
  return (
    <motion.button
      {...PRESSABLE}
      type="button"
      onClick={onClick}
      className="lift rounded-md px-1.5 py-0.5 font-mono text-[12.5px] font-bold transition-colors"
      style={
        selected
          ? { background: 'var(--mode)', color: '#fff' }
          : { background: 'color-mix(in srgb, var(--mode) 16%, transparent)', color: 'color-mix(in srgb, var(--mode) 85%, var(--ink))' }
      }
      title={`${token.count} × ${token.class} (${CLASS_SIZE[token.class]} each) — click to edit`}
    >
      {token.count > 1 ? `[${token.class}×${token.count}]` : `[${token.class}]`}
    </motion.button>
  )
}

