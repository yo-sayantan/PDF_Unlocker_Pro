import type { Transition } from 'motion/react'

/**
 * Motion tokens — every interaction curve/spring in one place, ported from jira-board's
 * `src/lib/motion.ts` (values come from the `apple-design` and `animate` skills).
 *
 * Rules the values encode: never ease-in on UI; feedback (hover/press) is fast and never bouncy;
 * press scales 0.96; exits faster than entrances; dialogs materialize (blur+scale), popovers scale
 * from their trigger. Reduced motion is handled globally in index.css + <MotionConfig>.
 */

export const EASE_OUT = [0.23, 1, 0.32, 1] as const
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const

/** Press/hover feedback — critically damped spring so a reversed hover retargets from where it is. */
export const PRESS: Transition = { type: 'spring', duration: 0.15, bounce: 0 }
export const PRESS_SCALE = 0.96
export const HOVER_SCALE = 1.04

/** Spread onto a motion.button/element: subtle hover, firm press, no bounce. */
export const PRESSABLE = {
  whileHover: { scale: HOVER_SCALE },
  whileTap: { scale: PRESS_SCALE },
  transition: PRESS,
} as const

/** A progress fill chasing a value that keeps updating — a no-bounce spring inside the UI budget. */
export const FILL: Transition = { type: 'spring', duration: 0.3, bounce: 0 }

/** Something moving A→B on screen (layout shifts). */
export const LAYOUT: Transition = { duration: 0.3, ease: EASE_IN_OUT }

/** Dimming scrim behind a modal. */
export const SCRIM = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.2, ease: EASE_OUT } },
  exit: { opacity: 0, transition: { duration: 0.16, ease: EASE_OUT } },
} as const

/** A centred modal panel — it MATERIALIZES (glass arrives out of a soft blur while it grows). */
export const DIALOG = {
  initial: { opacity: 0, scale: 0.96, filter: 'blur(6px)' },
  animate: {
    opacity: 1,
    scale: 1,
    filter: 'blur(0px)',
    transition: { type: 'spring', duration: 0.3, bounce: 0 },
  },
  exit: { opacity: 0, scale: 0.98, filter: 'blur(4px)', transition: { type: 'spring', duration: 0.2, bounce: 0 } },
} as const

/** A card/section arriving from just below. */
export const RISE = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0, transition: { type: 'spring', duration: 0.34, bounce: 0 } },
  exit: { opacity: 0, y: 8, transition: { duration: 0.16, ease: EASE_OUT } },
} as const

/** A notification arriving from below and leaving the way it came. */
export const TOAST = {
  initial: { opacity: 0, y: 16, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1, transition: { type: 'spring', duration: 0.28, bounce: 0 } },
  exit: { opacity: 0, y: 8, scale: 0.97, transition: { type: 'spring', duration: 0.16, bounce: 0 } },
} as const
