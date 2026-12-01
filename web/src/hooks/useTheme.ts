import { useCallback, useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { switchTheme } from '../lib/themeTransition'

const KEY = 'pu-theme'

/**
 * Dark-by-default theme toggle, persisted to localStorage and reflected on <html class>.
 *
 * The actual flip goes through `switchTheme` (ported from jira-board's `lib/themeTransition.ts`),
 * which reads as the new theme spreading out of (or folding back into) the sun/moon button that
 * was clicked, via the View Transitions API where supported. `flushSync` is required: the API
 * takes its "before" snapshot, runs this callback, then its "after" snapshot — the class toggle
 * has to happen SYNCHRONOUSLY inside that window, which a plain passive effect would miss.
 */
export function useTheme() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light') return false
    if (saved === 'dark') return true
    return true // default dark, like jira-board
  })

  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    root.classList.toggle('light', !dark)
    localStorage.setItem(KEY, dark ? 'dark' : 'light')
  }, [dark])

  const toggle = useCallback(
    (origin?: Element | null) => {
      const toDark = !dark
      switchTheme(origin, toDark, () => {
        flushSync(() => setDark(toDark))
        document.documentElement.classList.toggle('dark', toDark)
        document.documentElement.classList.toggle('light', !toDark)
      })
    },
    [dark],
  )

  return { dark, toggle }
}
