import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { PRESSABLE } from '../lib/motion'
import { hue } from './ui'
import { GearIcon, HistoryIcon, LockIcon, MoonIcon, PowerIcon, RefreshIcon, SunIcon } from './Icons'

/**
 * The whole top chrome — brand row + action buttons, then (as `children`) the mode toggle and its
 * description — as ONE sticky glass panel. Merging them removes the gap that used to sit between
 * two separately-floating bars, and means only the workspace below ever scrolls; this bar never
 * moves. `header.sticky` (see glass.css) supplies the blur/sheen/rim material automatically.
 */
export function Header({
  dark,
  onToggleTheme,
  onOpenSettings,
  onOpenHistory,
  onReset,
  onKill,
  anyBusy,
  children,
}: {
  dark: boolean
  onToggleTheme: (origin?: Element | null) => void
  onOpenSettings: () => void
  onOpenHistory: () => void
  onReset: () => void
  onKill: () => void
  anyBusy: boolean
  children?: ReactNode
}) {
  return (
    <header className="sticky top-2 z-40 mt-2 overflow-hidden rounded-2xl border border-[var(--line)]">
      <div className="relative flex items-center gap-3 px-4 py-3 md:px-5">
        {/* A soft glow behind the brand mark — decorative only, clipped to the bar's own rounded
            corners so it reads as "graphics" without becoming a busy texture. Nested inside this
            row (not a direct child of <header>) so glass.css's `header.sticky > *` rule — which
            forces direct children to `position: relative` to sit above the rim highlight — can't
            override its own `absolute` positioning and inflate the bar's height. */}
        <div
          aria-hidden
          className="pointer-events-none absolute -left-10 -top-16 h-40 w-40 rounded-full opacity-60 blur-2xl"
          style={{ background: 'radial-gradient(circle, color-mix(in srgb, var(--mode, #6366f1) 55%, transparent), transparent 70%)' }}
        />
        <div
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-white shadow-[0_6px_18px_-6px_rgba(99,102,241,0.6)]"
          style={{ background: 'linear-gradient(135deg, #6366f1, #0ea5e9)' }}
        >
          <LockIcon size={18} />
        </div>
        {/* min-w-0 + one-line text: the bar keeps ONE height at every width, however many buttons. */}
        <div className="hidden min-w-0 leading-tight min-[440px]:block">
          <div className="truncate whitespace-nowrap text-[15px] font-extrabold tracking-[-0.01em]">
            PDF Unlocker <span className="text-[var(--muted)]">Pro</span>
          </div>
          <div className="hidden truncate whitespace-nowrap text-[11.5px] text-[var(--muted)] md:block">Lock &amp; unlock PDFs — pattern-based recovery</div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {/* History — every unlocked and locked file, in one large window. */}
          <motion.button
            {...PRESSABLE}
            onClick={onOpenHistory}
            data-history-trigger
            aria-label="Open history — all unlocked and locked files"
            title="History — all unlocked and locked files"
            className="lift hue-wash inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 text-[12.5px] font-semibold text-[var(--ink-soft)]"
            style={hue('#0ea5e9')}
          >
            <HistoryIcon size={16} />
            <span className="hidden sm:inline">History</span>
          </motion.button>

          {/* Nuclear kill — stops every running job. Pulses red while anything is busy. */}
          <motion.button
            {...PRESSABLE}
            onClick={onKill}
            aria-label="Stop all running processes"
            title="Stop all running processes"
            className="lift relative inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[12.5px] font-bold"
            style={{
              ...hue('#ef4444'),
              color: '#fff',
              borderColor: 'transparent',
              background: anyBusy
                ? 'linear-gradient(140deg, #f87171, #ef4444 55%, #b91c1c)'
                : 'linear-gradient(140deg, color-mix(in srgb,#ef4444 55%,transparent), color-mix(in srgb,#ef4444 40%,transparent))',
              boxShadow: anyBusy ? '0 8px 20px -8px #ef4444' : 'none',
            }}
          >
            <PowerIcon size={16} />
            <span className="hidden sm:inline">Stop all</span>
            {anyBusy && (
              <span className="absolute -right-1 -top-1 flex h-3 w-3">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" />
              </span>
            )}
          </motion.button>

          {/* Reset — clears files/results from the UI for a fresh start. */}
          <motion.button
            {...PRESSABLE}
            onClick={onReset}
            aria-label="Reset — clear all files and results"
            title="Reset — clear all files and results"
            className="lift hue-wash inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 text-[12.5px] font-semibold text-[var(--ink-soft)]"
            style={hue('#14b8a6')}
          >
            <RefreshIcon size={16} />
            <span className="hidden sm:inline">Reset</span>
          </motion.button>

          <motion.button
            {...PRESSABLE}
            onClick={(e) => onToggleTheme(e.currentTarget)}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="lift hue-wash grid h-9 w-9 place-items-center rounded-xl border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-soft)]"
            style={hue('#f59e0b')}
          >
            {dark ? <SunIcon size={17} /> : <MoonIcon size={17} />}
          </motion.button>
          <motion.button
            {...PRESSABLE}
            onClick={onOpenSettings}
            aria-label="Open settings"
            className="lift hue-wash grid h-9 w-9 place-items-center rounded-xl border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-soft)]"
            style={hue('#a855f7')}
          >
            <GearIcon size={17} />
          </motion.button>
        </div>
      </div>

      {children && (
        <div className="relative border-t border-[var(--line)] px-4 py-3 md:px-5">
          {children}
        </div>
      )}
    </header>
  )
}
