import { useCallback, useEffect, useState } from 'react'
import { getConfig, putConfig, type AppConfig } from '../lib/api'

/** Loads the server config once and exposes a save that persists it (to the server's config file). */
export function useConfig() {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    getConfig()
      .then((c) => alive && setConfig(c))
      .catch((e) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [])

  const save = useCallback(async (next: AppConfig) => {
    setSaving(true)
    setError(null)
    try {
      const saved = await putConfig(next)
      setConfig(saved)
      return saved
    } catch (e) {
      setError((e as Error).message)
      throw e
    } finally {
      setSaving(false)
    }
  }, [])

  return { config, setConfig, save, saving, error }
}
