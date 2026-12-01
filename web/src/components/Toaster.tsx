import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { dismissToast, subscribeToasts, type Toast } from '../lib/toast'
import { TOAST } from '../lib/motion'
import { AlertIcon, CheckIcon, XIcon } from './Icons'

const META: Record<Toast['kind'], { color: string; icon: typeof AlertIcon }> = {
  error: { color: '#ef4444', icon: AlertIcon },
  success: { color: '#22c55e', icon: CheckIcon },
  info: { color: '#6366f1', icon: AlertIcon },
}

function ToastCard({ toast }: { toast: Toast }) {
  const { color, icon: Icon } = META[toast.kind]
  // Auto-dismiss — errors linger a little longer than info/success.
  useEffect(() => {
    const ms = toast.kind === 'error' ? 6000 : 4000
    const t = setTimeout(() => dismissToast(toast.id), ms)
    return () => clearTimeout(t)
  }, [toast.id, toast.kind])

  return (
    <motion.div
      layout
      {...TOAST}
      className="glass-sheet pointer-events-auto flex items-start gap-2.5 rounded-xl border border-[var(--line-strong)] px-3.5 py-2.5 shadow-[var(--shadow-sheet)]"
      style={{ borderLeft: `3px solid ${color}` }}
    >
      <span className="mt-0.5 shrink-0" style={{ color: `color-mix(in srgb, ${color} 85%, var(--ink))` }}>
        <Icon size={16} />
      </span>
      <span className="flex-1 text-[12.5px] leading-snug text-[var(--ink)]">{toast.message}</span>
      <button
        onClick={() => dismissToast(toast.id)}
        aria-label="Dismiss"
        className="-mr-1 -mt-0.5 shrink-0 rounded p-0.5 text-[var(--muted)] hover:text-[var(--ink)]"
      >
        <XIcon size={14} />
      </button>
    </motion.div>
  )
}

/** Bottom-right toast stack (sits above the fixed footer). Rendered once in App. */
export function Toaster() {
  const [items, setItems] = useState<Toast[]>([])
  useEffect(() => subscribeToasts(setItems), [])

  return (
    <div className="pointer-events-none fixed bottom-14 right-3 z-[60] flex w-[min(92vw,360px)] flex-col gap-2">
      <AnimatePresence initial={false}>
        {items.map((t) => (
          <ToastCard key={t.id} toast={t} />
        ))}
      </AnimatePresence>
    </div>
  )
}
