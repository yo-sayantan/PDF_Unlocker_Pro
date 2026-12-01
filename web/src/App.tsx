import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useTheme } from './hooks/useTheme'
import { useConfig } from './hooks/useConfig'
import { Header } from './components/Header'
import { Footer } from './components/Footer'
import { Toaster } from './components/Toaster'
import { SettingsSheet } from './components/SettingsSheet'
import { HistoryDialog } from './components/HistoryDialog'
import { UnlockWorkspace } from './components/UnlockWorkspace'
import { LockWorkspace } from './components/LockWorkspace'
import { KeyIcon, LockIcon } from './components/Icons'

type Mode = 'unlock' | 'lock'

const TABS = [
  { key: 'unlock', label: 'Unlock', sub: 'Recover a password', icon: KeyIcon, color: '#6366f1' },
  { key: 'lock', label: 'Lock', sub: 'Protect with a password', icon: LockIcon, color: '#f97316' },
] as const

// Each line is a complete sentence on its own row — deliberate, never a ragged mid-sentence wrap.
const DESCRIPTIONS: Record<Mode, { title: string; lines: string[] }> = {
  unlock: {
    title: 'Password recovery',
    lines: [
      'Upload a protected PDF and describe the password format — a date, a PIN, or a known prefix.',
      'The engine tries every matching candidate in parallel and shows live progress.',
      "Download the decrypted file the moment it's found.",
    ],
  },
  lock: {
    title: 'PDF protection',
    lines: [
      'Upload an unprotected PDF and choose a password.',
      "It's encrypted with AES-256, so only someone who knows the password can open it.",
      'Download the protected copy the moment it’s ready.',
    ],
  },
}

/** A colour "wipe" that blooms outward from wherever the toggle was clicked, tinted with the mode
 *  being switched TO — the whole-UI colour-change cue the toggle's click triggers. Purely decorative
 *  (pointer-events disabled) and self-cleans after one run. */
function ModeWipe({ wipe }: { wipe: { id: number; x: number; y: number; color: string } | null }) {
  return (
    <AnimatePresence>
      {wipe && (
        <motion.div
          key={wipe.id}
          aria-hidden
          className="pointer-events-none fixed z-[70] rounded-full"
          style={{
            left: wipe.x,
            top: wipe.y,
            width: 28,
            height: 28,
            marginLeft: -14,
            marginTop: -14,
            background: `radial-gradient(circle, ${wipe.color} 0%, color-mix(in srgb, ${wipe.color} 40%, transparent) 45%, transparent 72%)`,
          }}
          initial={{ scale: 0, opacity: 0.6 }}
          animate={{ scale: 70, opacity: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1] }}
        />
      )}
    </AnimatePresence>
  )
}

function ModeToggle({
  mode,
  onSwitch,
  busy,
}: {
  mode: Mode
  onSwitch: (key: Mode, el: HTMLElement) => void
  busy: Record<Mode, boolean>
}) {
  return (
    <div
      className="grid w-full grid-cols-2 gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)] p-2 sm:w-auto"
      role="tablist"
      aria-label="Tool"
    >
      {TABS.map((t) => {
        const active = mode === t.key
        const Icon = t.icon
        return (
          <motion.button
            key={t.key}
            whileHover={active ? undefined : { scale: 1.015, y: -1 }}
            whileTap={{ scale: 0.97 }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
            role="tab"
            aria-selected={active}
            onClick={(e) => onSwitch(t.key, e.currentTarget)}
            className="group relative flex min-w-0 items-center gap-3 overflow-hidden rounded-xl px-5 py-3.5 text-left sm:min-w-[234px]"
          >
            {/* Hover wash on the INACTIVE tab only — visible the instant the pointer arrives, gone
                the instant it leaves (apple-design §1: feedback lives on contact, not on a delay). */}
            {!active && (
              <span
                aria-hidden
                className="absolute inset-0 rounded-xl opacity-0 transition-opacity duration-150 group-hover:opacity-100"
                style={{ background: `color-mix(in srgb, ${t.color} 10%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${t.color} 28%, transparent)` }}
              />
            )}
            {/* The coloured background is ONE shared element that SLIDES between the two tabs via
                Motion's layout animation, instead of each tab's own background snapping on/off. */}
            {active && (
              <motion.div
                layoutId="mode-toggle-pill"
                className="absolute inset-0"
                style={{
                  background: `linear-gradient(140deg, color-mix(in srgb, ${t.color} 90%, #fff), ${t.color} 50%, color-mix(in srgb, ${t.color} 80%, #000))`,
                  boxShadow: `inset 0 1px 0 rgba(255,255,255,0.35), 0 10px 26px -10px ${t.color}`,
                }}
                transition={{ type: 'spring', duration: 0.45, bounce: 0 }}
              />
            )}
            <span
              className="relative z-10 grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors duration-300"
              style={active ? { background: 'rgba(255,255,255,0.18)', color: '#fff' } : { background: `color-mix(in srgb, ${t.color} 16%, transparent)`, color: `color-mix(in srgb, ${t.color} 85%, var(--ink))` }}
            >
              <Icon size={19} />
            </span>
            <span className="relative z-10 min-w-0 leading-tight">
              <span className={`block text-[15px] font-extrabold transition-colors duration-300 ${active ? 'text-white' : ''}`} style={active ? undefined : { color: 'var(--ink)' }}>
                {t.label}
              </span>
              <span className={`block truncate text-[11.5px] font-medium transition-colors duration-300 ${active ? 'text-white/80' : ''}`} style={active ? undefined : { color: 'var(--muted)' }}>
                {t.sub}
              </span>
            </span>
            {/* A pulsing dot shows a job is running in that tab — even while you're on the other one. */}
            {busy[t.key] && (
              <span className="relative z-10 ml-auto flex h-2.5 w-2.5 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75" style={{ background: active ? '#fff' : t.color }} />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: active ? '#fff' : t.color }} />
              </span>
            )}
          </motion.button>
        )
      })}
    </div>
  )
}

export default function App() {
  const { dark, toggle } = useTheme()
  const { config, save, saving, error: configError } = useConfig()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('unlock')
  const [busy, setBusy] = useState<Record<Mode, boolean>>({ unlock: false, lock: false })
  // Monotonic signals that fan out to both workspaces (they react on change).
  const [resetSignal, setResetSignal] = useState(0)
  const [killSignal, setKillSignal] = useState(0)
  const [wipe, setWipe] = useState<{ id: number; x: number; y: number; color: string } | null>(null)

  const desc = DESCRIPTIONS[mode]
  const anyBusy = busy.unlock || busy.lock

  // A job finishing (busy → idle, per tool) is the moment History gains an entry — refresh it if open.
  const [historyRefresh, setHistoryRefresh] = useState(0)
  const prevBusy = useRef(busy)
  useEffect(() => {
    const p = prevBusy.current
    if ((p.unlock && !busy.unlock) || (p.lock && !busy.lock)) setHistoryRefresh((n) => n + 1)
    prevBusy.current = busy
  }, [busy])
  const closeHistory = useCallback(() => setHistoryOpen(false), [])

  const handleSwitch = useCallback(
    (key: Mode, el: HTMLElement) => {
      if (key === mode) return
      const rect = el.getBoundingClientRect()
      const color = TABS.find((t) => t.key === key)!.color
      setWipe({ id: Date.now(), x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, color })
      setMode(key)
    },
    [mode],
  )

  return (
    <div className={`min-h-full px-2 ${mode === 'lock' ? 'mode-lock' : 'mode-unlock'}`}>
      <Header
        dark={dark}
        onToggleTheme={toggle}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
        onReset={() => setResetSignal((n) => n + 1)}
        onKill={() => setKillSignal((n) => n + 1)}
        anyBusy={anyBusy}
      >
        {/* Toggle (left) + a short description of the active tool (top-right) — part of the SAME
            sticky bar as the brand row above, so only the workspace below ever scrolls. */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <ModeToggle mode={mode} onSwitch={handleSwitch} busy={busy} />
          <div className="max-w-full sm:max-w-2xl sm:text-right">
            <div className="text-[12.5px] font-bold text-[var(--ink-soft)]">{desc.title}</div>
            {desc.lines.map((line, i) => (
              <p key={i} className="mt-1 text-[11.5px] leading-snug text-[var(--muted)]">
                {line}
              </p>
            ))}
          </div>
        </div>
      </Header>

      <main className="mx-auto max-w-[1700px] px-4 pb-24 pt-5 md:px-6">
        {/* Both workspaces stay MOUNTED — switching tabs only hides one, so a crack/lock in progress
            keeps running and is still there when you come back. */}
        <div className="workspace">
          <div hidden={mode !== 'unlock'}>
            <UnlockWorkspace
              config={config}
              onBusyChange={(b) => setBusy((s) => ({ ...s, unlock: b }))}
              resetSignal={resetSignal}
              killSignal={killSignal}
            />
          </div>
          <div hidden={mode !== 'lock'}>
            <LockWorkspace
              onBusyChange={(b) => setBusy((s) => ({ ...s, lock: b }))}
              resetSignal={resetSignal}
              killSignal={killSignal}
            />
          </div>
        </div>
      </main>

      <Footer />
      <Toaster />
      <ModeWipe wipe={wipe} />

      <HistoryDialog open={historyOpen} onClose={closeHistory} refreshKey={historyRefresh} historyLimit={config?.historyLimit} />

      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={config}
        onSave={save}
        saving={saving}
        error={configError}
      />
    </div>
  )
}
