/**
 * Typed client for the PDF Unlocker Pro HTTP API. Mirrors the Rust DTOs (serde `camelCase`).
 * The one source of truth for every shape the frontend consumes.
 */

export type PatternSuggestion = {
  pattern: string
  label: string
  combinations: string
}

export type AnalyzeResult = {
  encrypted: boolean
  supported: boolean
  encryption: string | null
  revision: number | null
  version: number | null
  keyBits: number | null
  pages: number | null
  fileSize: number
  opensWithoutPassword: boolean
  suggestions: PatternSuggestion[]
  hint: string
}

export type JobState = 'running' | 'found' | 'notfound' | 'stopped' | 'error'

export type ProgressSnapshot = {
  id: string
  state: JobState
  attempts: number
  total: number
  percent: number
  speed: number
  elapsedMs: number
  encryption: string | null
  foundPassword: string | null
  outputOk: boolean | null
  message: string | null
}

export type JobCreated = {
  id: string
  total: number
  filename: string
}

export type Effort = 'low' | 'balanced' | 'max'
export type EngineMode = 'fast' | 'safe'

export type AppConfig = {
  workers: number
  maxWorkers: number
  effort: Effort
  engineMode: EngineMode
  maxUploadMb: number
  retentionMinutes: number
  maxCombinations: number
  historyLimit: number
}

async function asError(res: Response): Promise<never> {
  let message = `Request failed (${res.status})`
  try {
    const body = await res.json()
    if (body?.error) message = body.error
  } catch {
    /* non-JSON body */
  }
  throw new Error(message)
}

/** Inspect a PDF: encrypted?, handler, and suggested password formats. */
export async function analyze(file: File): Promise<AnalyzeResult> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/analyze', { method: 'POST', body: form })
  if (!res.ok) return asError(res)
  return res.json()
}

/** Start a recovery job. */
export async function createJob(opts: {
  file: File
  pattern: string
  workers?: number
  effort?: Effort
}): Promise<JobCreated> {
  const form = new FormData()
  form.append('file', opts.file)
  form.append('pattern', opts.pattern)
  if (opts.workers != null) form.append('workers', String(opts.workers))
  if (opts.effort) form.append('effort', opts.effort)
  const res = await fetch('/api/jobs', { method: 'POST', body: form })
  if (!res.ok) return asError(res)
  return res.json()
}

export async function getJob(id: string): Promise<ProgressSnapshot> {
  const res = await fetch(`/api/jobs/${id}`)
  if (!res.ok) return asError(res)
  return res.json()
}

export async function stopJob(id: string): Promise<void> {
  const res = await fetch(`/api/jobs/${id}/stop`, { method: 'POST' })
  if (!res.ok) return asError(res)
}

/** The URL to download the decrypted PDF for a finished job. */
export function downloadUrl(id: string): string {
  return `/api/download/${id}`
}

/**
 * Subscribe to a job's progress over Server-Sent Events. Returns an unsubscribe function.
 * Falls back cleanly — on error the caller can poll `getJob`.
 */
export function subscribe(
  id: string,
  onSnapshot: (snap: ProgressSnapshot) => void,
  onError?: () => void,
): () => void {
  const es = new EventSource(`/api/jobs/${id}/events`)
  es.onmessage = (e) => {
    try {
      onSnapshot(JSON.parse(e.data) as ProgressSnapshot)
    } catch {
      /* ignore malformed frame */
    }
  }
  es.onerror = () => {
    es.close()
    onError?.()
  }
  return () => es.close()
}

/**
 * Lock (encrypt) a PDF with a password. On success the server streams back the encrypted PDF, so
 * we return a Blob + the download filename; on failure it returns a JSON error.
 */
export async function lockPdf(
  file: File,
  password: string,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  const form = new FormData()
  form.append('file', file)
  form.append('password', password)
  const res = await fetch('/api/lock', { method: 'POST', body: form, signal })
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const body = await res.json()
      if (body?.error) message = body.error
    } catch {
      /* non-JSON */
    }
    throw new Error(message)
  }
  const blob = await res.blob()
  const cd = res.headers.get('content-disposition') ?? ''
  const match = /filename="?([^"]+)"?/.exec(cd)
  return { blob, filename: match?.[1] ?? 'locked.pdf' }
}

export type HistoryEntry = {
  id: string
  kind: 'unlock' | 'lock'
  filename: string
  createdAt: number
  status: string
  hasOriginal: boolean
  hasProcessed: boolean
}

/** Newest-first history. Omit `kind` for both tools; the server caps `limit` at 500. */
export async function getHistory(kind?: 'unlock' | 'lock', limit = 500): Promise<HistoryEntry[]> {
  const res = await fetch(`/api/history?limit=${limit}${kind ? `&kind=${kind}` : ''}`)
  if (!res.ok) return asError(res)
  return res.json()
}

export function historyOriginalUrl(id: string): string {
  return `/api/history/${id}/original`
}

export function historyProcessedUrl(id: string): string {
  return `/api/history/${id}/processed`
}

/** Clear history — one tool's entries, or everything when `kind` is omitted. */
export async function clearHistory(kind?: 'unlock' | 'lock'): Promise<void> {
  const res = await fetch(kind ? `/api/history?kind=${kind}` : '/api/history', { method: 'DELETE' })
  if (!res.ok) return asError(res)
}

export async function getConfig(): Promise<AppConfig> {
  const res = await fetch('/api/config')
  if (!res.ok) return asError(res)
  return res.json()
}

export async function putConfig(config: AppConfig): Promise<AppConfig> {
  const res = await fetch('/api/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  })
  if (!res.ok) return asError(res)
  return res.json()
}
