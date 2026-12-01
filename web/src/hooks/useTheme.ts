import { useCallback, useEffect, useState } from 'react'

const KEY = 'pu-theme'

/** Dark-by-default theme toggle, persisted to localStorage and reflected on <html class>. */
export function useTheme() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light') return false
    if (saved === 'dark') return true
    return true // default dark, like jira-board
  })

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    root.classList.toggle('light', !dark)
    localStorage.setItem(KEY, dark ? 'dark' : 'light')
  }, [dark])

  const toggle = useCallback(() => setDark((d) => !d), [])
  return { dark, toggle }
}
