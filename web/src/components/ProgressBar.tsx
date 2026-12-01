import { motion } from 'motion/react'
import { FILL } from '../lib/motion'

/**
 * The one progress bar for both tools. Uses the current `--mode` hue (set by the workspace wrapper),
 * a spring-driven fill, and a barber-pole sheen while `active` so it always reads as "working" —
 * even between the ~7/s SSE ticks, so there's no perceived lag. `indeterminate` shows a sweeping
 * band for operations with no measurable progress (locking).
 */
export function ProgressBar({
  percent = 0,
  active = false,
  indeterminate = false,
  height = 14,
}: {
  percent?: number
  active?: boolean
  indeterminate?: boolean
  height?: number
}) {
  if (indeterminate) {
    return (
      <div
        className="pu-track pu-indeterminate rounded-full"
        style={{ height }}
        role="progressbar"
        aria-label="Working"
      />
    )
  }
  const p = Math.max(0, Math.min(100, percent))
  return (
    <div
      className="pu-track rounded-full"
      style={{ height }}
      role="progressbar"
      aria-valuenow={Math.round(p)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <motion.div
        className={`pu-fill rounded-full ${active ? 'pu-sheen' : ''}`}
        initial={false}
        animate={{ width: `${p}%` }}
        transition={FILL}
      />
    </div>
  )
}
