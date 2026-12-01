import type { CSSProperties, ReactNode } from 'react'
import { motion } from 'motion/react'
import { PRESSABLE } from '../lib/motion'

/** Set the local accent hue used by `.lift` hover rings and tinted controls. */
export function hue(color: string): CSSProperties {
  return { ['--hue' as string]: color }
}

/** A flat, tinted chip/badge — thin coloured outline, soft wash, coloured text (jira-board style). */
export function Chip({
  children,
  color = '#64748b',
  filled = false,
  className = '',
  title,
}: {
  children: ReactNode
  color?: string
  filled?: boolean
  className?: string
  title?: string
}) {
  const style: CSSProperties = filled
    ? {
        background: `linear-gradient(135deg, ${color}, color-mix(in srgb, ${color} 72%, #ffffff))`,
        color: '#0b0d12',
        borderColor: 'transparent',
      }
    : {
        color: `color-mix(in srgb, ${color} 82%, var(--ink))`,
        borderColor: `color-mix(in srgb, ${color} 34%, transparent)`,
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
      }
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-[2px] text-[11px] font-semibold leading-none whitespace-nowrap ${className}`}
      style={style}
    >
      {children}
    </span>
  )
}

/** The primary action button — a bright hue-gradient fill that doubles as its own progress fill. */
export function Button({
  children,
  onClick,
  disabled,
  color = '#2f86ff',
  variant = 'solid',
  type = 'button',
  className = '',
  ariaLabel,
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  color?: string
  variant?: 'solid' | 'ghost' | 'tinted'
  type?: 'button' | 'submit'
  className?: string
  ariaLabel?: string
}) {
  const base =
    'lift relative inline-flex h-11 items-center justify-center gap-2 rounded-xl px-5 text-[13.5px] font-bold tracking-[-0.01em] select-none disabled:cursor-not-allowed disabled:opacity-50'
  let style: CSSProperties = hue(color)
  let variantClass = ''
  if (variant === 'solid') {
    // A clean, hue-pure gradient: a touch lighter at the top-left, darker at the bottom-right —
    // derived only from the button's own colour (no fixed tint bleeding other hues toward purple).
    style = {
      ...style,
      background: `linear-gradient(140deg, color-mix(in srgb, ${color} 90%, #fff), ${color} 48%, color-mix(in srgb, ${color} 80%, #000))`,
      color: '#fff',
      boxShadow: `inset 0 1px 0 rgba(255,255,255,0.3), 0 8px 20px -8px color-mix(in srgb, ${color} 70%, transparent)`,
    }
  } else if (variant === 'tinted') {
    style = {
      ...style,
      color: `color-mix(in srgb, ${color} 82%, var(--ink))`,
      borderColor: `color-mix(in srgb, ${color} 34%, transparent)`,
      background: `color-mix(in srgb, ${color} 12%, transparent)`,
    }
    variantClass = 'border'
  } else {
    variantClass = 'border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-soft)]'
  }
  return (
    <motion.button
      {...(disabled ? {} : PRESSABLE)}
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`${base} ${variantClass} ${className}`}
      style={style}
    >
      {children}
    </motion.button>
  )
}

/** A frosted-glass card panel. `tone` tints its left accent + hover ring. */
export function Panel({
  children,
  className = '',
  tone,
}: {
  children: ReactNode
  className?: string
  tone?: string
}) {
  return (
    <div
      className={`glass rounded-2xl border border-[var(--line)] bg-[var(--surface-solid)] p-5 shadow-[var(--shadow)] ${className}`}
      style={tone ? { ...hue(tone), borderColor: `color-mix(in srgb, ${tone} 26%, var(--line))` } : undefined}
    >
      {children}
    </div>
  )
}

/** Section heading with an optional hue dot and trailing content. */
export function SectionTitle({
  children,
  tone,
  step,
  trailing,
}: {
  children: ReactNode
  tone?: string
  step?: number
  trailing?: ReactNode
}) {
  return (
    <div className="mb-3 flex items-center gap-2.5">
      {step != null && (
        <span
          className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-extrabold"
          style={{
            color: tone ? `color-mix(in srgb, ${tone} 85%, var(--ink))` : 'var(--ink)',
            background: tone ? `color-mix(in srgb, ${tone} 16%, transparent)` : 'var(--surface-2)',
            border: `1px solid ${tone ? `color-mix(in srgb, ${tone} 36%, transparent)` : 'var(--line)'}`,
          }}
        >
          {step}
        </span>
      )}
      <h2 className="text-[15px] font-bold tracking-[-0.01em]">{children}</h2>
      <div className="ml-auto">{trailing}</div>
    </div>
  )
}

/** A labelled form field wrapper. */
export function Field({
  label,
  hint,
  children,
  htmlFor,
}: {
  label: string
  hint?: ReactNode
  children: ReactNode
  htmlFor?: string
}) {
  return (
    <label htmlFor={htmlFor} className="block">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-[var(--ink-soft)]">{label}</span>
        {hint && <span className="text-[11.5px] text-[var(--muted)]">{hint}</span>}
      </div>
      {children}
    </label>
  )
}
