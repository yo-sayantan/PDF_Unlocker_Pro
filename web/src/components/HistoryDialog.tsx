import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { clearHistory, getHistory, historyOriginalUrl, historyProcessedUrl, type HistoryEntry } from '../lib/api'
import { DIALOG, PRESSABLE, SCRIM } from '../lib/motion'
import { pushToast } from '../lib/toast'
import { Chip, hue } from './ui'
import { DownloadIcon, FileIcon, HistoryIcon, KeyIcon, LockIcon, SearchIcon, TrashIcon, XIcon } from './Icons'

type Filter = 'all' | 'unlock' | 'lock'

const UNLOCK = '#6366f1'
const LOCK = '#f97316'
const BRAND = '#0ea5e9'

const FILTERS: { key: Filter; label: string; color: string; icon?: typeof KeyIcon }[] = [
  { key: 'all', label: 'All files', color: BRAND },
  { key: 'unlock', label: 'Unlocked', color: UNLOCK, icon: KeyIcon },
  { key: 'lock', label: 'Locked', color: LOCK, icon: LockIcon },
]

/** Shared by the column headings and every row, so they can never drift apart. */
const COLUMNS = 'lg:grid-cols-[minmax(0,1fr)_84px_100px_150px_236px]'

const WHEN = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

function resultMeta(status: string): { label: string; color: string } {
  switch (status) {
    case 'found':
      return { label: 'Recovered', color: '#22c55e' }
    case 'locked':
      return { label: 'Locked', color: '#22c55e' }
    case 'notfound':
      return { label: 'Not found', color: '#64748b' }
    case 'stopped':
      return { label: 'Stopped', color: '#64748b' }
    default:
      return { label: 'Failed', color: '#ef4444' }
  }
}

/**
 * Download through a HEAD check first: if the entry was cleared or trimmed meanwhile, a plain link
 * would navigate the whole app to a JSON error page. Instead we toast and refresh the list.
 */
async function safeDownload(e: ReactMouseEvent<HTMLAnchorElement>, url: string, onGone: () => void) {
  e.preventDefault()
  try {
    const res = await fetch(url, { method: 'HEAD' })
    if (!res.ok) {
      pushToast('That file is no longer kept on the server — the list has been refreshed.', 'error')
      onGone()
      return
    }
  } catch {
    pushToast("Couldn't reach the server to download that file.", 'error')
    return
  }
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Segmented filter — one raised pill slides between the options (iOS segmented-control style). */
function FilterTabs({ value, onChange, counts }: { value: Filter; onChange: (f: Filter) => void; counts: Record<Filter, number> }) {
  return (
    <div role="group" aria-label="Show" className="grid w-full shrink-0 grid-cols-3 gap-1 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-1 sm:inline-grid sm:w-auto">
      {FILTERS.map((f) => {
        const active = f.key === value
        const Icon = f.icon
        return (
          <button
            key={f.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(f.key)}
            className="relative flex h-9 min-w-0 items-center justify-center rounded-lg px-2 text-[12.5px] font-bold sm:px-3.5"
          >
            {active && (
              <motion.span
                layoutId="history-filter-pill"
                className="absolute inset-0 rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] shadow-[0_1px_2px_rgba(0,0,0,0.1),0_6px_14px_-8px_rgba(0,0,0,0.35)]"
                transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
              />
            )}
            <span className="relative z-10 flex min-w-0 items-center gap-1.5 transition-colors duration-200" style={{ color: active ? 'var(--ink)' : 'var(--muted)' }}>
              {Icon && <Icon size={14} className="hidden shrink-0 sm:block" style={{ color: active ? f.color : undefined }} />}
              <span className="truncate">{f.label}</span>
              {/* Fixed width (fits "500", the server's cap) so the control never resizes as counts change.
                  Hidden on phones, where the footer's "Showing X of Y" carries the count. */}
              <span
                className="tnum hidden w-9 shrink-0 rounded-full py-px text-center text-[10.5px] font-bold sm:inline-block"
                style={{ background: `color-mix(in srgb, ${f.color} ${active ? 18 : 10}%, transparent)`, color: `color-mix(in srgb, ${f.color} 80%, var(--ink))` }}
              >
                {counts[f.key]}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** Centred message filling the (fixed-height) list area. */
function Empty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="grid h-full place-items-center text-center">
      <div className="max-w-sm">
        <div
          className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl"
          style={{ background: `color-mix(in srgb, ${BRAND} 14%, transparent)`, color: `color-mix(in srgb, ${BRAND} 85%, var(--ink))` }}
        >
          <HistoryIcon size={22} />
        </div>
        <div className="line-clamp-2 text-[14.5px] font-bold [overflow-wrap:anywhere]">{title}</div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">{body}</p>
        {action && <div className="mt-3">{action}</div>}
      </div>
    </div>
  )
}

function Row({ e, onGone }: { e: HistoryEntry; onGone: () => void }) {
  const isLock = e.kind === 'lock'
  const kindColor = isLock ? LOCK : UNLOCK
  const KindIcon = isLock ? LockIcon : KeyIcon
  const meta = resultMeta(e.status)
  const processedLabel = isLock ? 'Locked PDF' : 'Unlocked PDF'
  const originalUrl = historyOriginalUrl(e.id)
  const processedUrl = historyProcessedUrl(e.id)

  return (
    <div className={`grid shrink-0 items-center gap-x-4 gap-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-4 py-2.5 lg:h-[62px] lg:py-0 ${COLUMNS}`}>
      <div className="flex min-w-0 items-center gap-3">
        <div
          className="grid h-9 w-9 shrink-0 place-items-center rounded-lg"
          style={{ background: `color-mix(in srgb, ${kindColor} 15%, transparent)`, color: `color-mix(in srgb, ${kindColor} 85%, var(--ink))` }}
        >
          <FileIcon size={17} />
        </div>
        <div className="min-w-0 truncate text-[13.5px] font-semibold" title={e.filename}>
          {e.filename}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 lg:contents">
        <div>
          <Chip color={kindColor}>
            <KindIcon size={11} /> {isLock ? 'Lock' : 'Unlock'}
          </Chip>
        </div>
        <div>
          <Chip color={meta.color}>{meta.label}</Chip>
        </div>
        <div className="whitespace-nowrap leading-tight">
          <div className="tnum text-[12px] font-medium text-[var(--ink-soft)]">{WHEN.format(e.createdAt)}</div>
          <div className="text-[11px] text-[var(--muted)]">{ago(e.createdAt)}</div>
        </div>
      </div>

      {/* Two fixed-width slots (92 + 6 + 118 = 216px ≤ the 236px column) — never wraps or spills. */}
      <div className="flex items-center gap-1.5 lg:justify-end">
        {e.hasOriginal ? (
          <a
            href={originalUrl}
            download
            onClick={(ev) => safeDownload(ev, originalUrl, onGone)}
            className="lift inline-flex h-8 w-[92px] shrink-0 items-center justify-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] text-[11.5px] font-semibold text-[var(--ink-soft)]"
            title="Download the file you originally uploaded"
          >
            <DownloadIcon size={13} /> Original
          </a>
        ) : (
          <span className="inline-flex h-8 w-[92px] shrink-0 items-center justify-center whitespace-nowrap text-[11px] text-[var(--muted)]">No original</span>
        )}
        {e.hasProcessed ? (
          <motion.a
            {...PRESSABLE}
            href={processedUrl}
            download
            onClick={(ev) => safeDownload(ev, processedUrl, onGone)}
            className="lift inline-flex h-8 w-[118px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg text-[11.5px] font-bold text-white"
            style={{ ...hue(kindColor), background: `linear-gradient(140deg, color-mix(in srgb, ${kindColor} 88%, #fff), ${kindColor})` }}
            title={`Download the ${processedLabel.toLowerCase()}`}
          >
            <DownloadIcon size={13} /> {processedLabel}
          </motion.a>
        ) : (
          <span
            className="inline-flex h-8 w-[118px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-dashed border-[var(--line)] text-[11px] text-[var(--muted)]"
            title={e.status === 'found' ? 'The password was found, but this encryption type cannot be saved as a decrypted copy.' : undefined}
          >
            No output file
          </span>
        )}
      </div>
    </div>
  )
}

/**
 * One place for every file you've unlocked or locked. Opens from the top bar as a large window
 * (~60% of the screen). Its height is FIXED — filtering or searching only changes what scrolls
 * inside the list, never the window's size.
 */
export function HistoryDialog({
  open,
  onClose,
  refreshKey = 0,
  historyLimit,
}: {
  open: boolean
  onClose: () => void
  refreshKey?: number
  historyLimit?: number
}) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [confirmingClear, setConfirmingClear] = useState(false)
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const pressedScrim = useRef(false)
  const loadSeq = useRef(0)
  const hasEntries = useRef(false)
  hasEntries.current = entries !== null
  // Read through a ref so a parent re-render (new onClose identity) can't re-run the open effect.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const disarmClear = useCallback(() => {
    if (confirmTimer.current) clearTimeout(confirmTimer.current)
    confirmTimer.current = null
    setConfirmingClear(false)
  }, [])

  // Only the newest request may write the list, so a slow response can't overwrite fresher data.
  const load = useCallback(() => {
    const seq = ++loadSeq.current
    setLoading(true)
    setFailed(false)
    getHistory()
      .then((e) => {
        if (seq !== loadSeq.current) return
        setEntries(e)
      })
      .catch(() => {
        if (seq !== loadSeq.current) return
        setFailed(true)
        if (hasEntries.current) pushToast("Couldn't refresh history — showing the last list loaded.", 'error')
      })
      .finally(() => {
        if (seq === loadSeq.current) setLoading(false)
      })
  }, [])

  // Fresh data every time it opens (and if a job finishes while it's open).
  useEffect(() => {
    if (open) load()
  }, [open, refreshKey, load])

  // Focus the search box on open; on close, put focus back on whatever opened the window, and reset
  // filter/search so the next open starts clean. (Resetting on CLOSE, not open, avoids the filter
  // pill visibly sliding back to "All files" every time the window appears.)
  useEffect(() => {
    if (!open) return
    const active = document.activeElement as HTMLElement | null
    returnFocus.current =
      active && active !== document.body ? active : document.querySelector<HTMLElement>('[data-history-trigger]')
    inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCloseRef.current()
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      returnFocus.current?.focus?.()
      setFilter('all')
      setQuery('')
      disarmClear()
    }
  }, [open, disarmClear])

  useEffect(() => () => {
    if (confirmTimer.current) clearTimeout(confirmTimer.current)
  }, [])

  // An armed "Delete …?" must never carry over to a different scope.
  const changeFilter = useCallback(
    (f: Filter) => {
      disarmClear()
      setFilter(f)
    },
    [disarmClear],
  )
  const changeQuery = useCallback(
    (v: string) => {
      disarmClear()
      setQuery(v)
    },
    [disarmClear],
  )

  const all = useMemo(() => entries ?? [], [entries])
  const counts = useMemo<Record<Filter, number>>(
    () => ({ all: all.length, unlock: all.filter((e) => e.kind === 'unlock').length, lock: all.filter((e) => e.kind === 'lock').length }),
    [all],
  )
  const q = query.trim().toLowerCase()
  const shown = useMemo(
    () => all.filter((e) => (filter === 'all' || e.kind === filter) && (!q || e.filename.toLowerCase().includes(q))),
    [all, filter, q],
  )

  const scopeCount = counts[filter]
  const scopeLabel = filter === 'all' ? 'all' : filter === 'unlock' ? 'unlocked' : 'locked'
  const armedLabel = filter === 'all' ? `Delete ${scopeCount} ${scopeCount === 1 ? 'file' : 'files'}?` : `Delete ${scopeCount} ${scopeLabel}?`
  // Clearing works on a whole tool's history, never on search results — so it's off while searching.
  const clearDisabled = scopeCount === 0 || q.length > 0
  const clearTitle = q
    ? 'Clear the search first — Clear removes the whole list, not just the matches'
    : confirmingClear
      ? 'Click again to permanently delete these entries and their files'
      : `Delete ${scopeLabel} history and its stored files`

  const handleClear = useCallback(() => {
    if (!confirmingClear) {
      if (confirmTimer.current) clearTimeout(confirmTimer.current)
      setConfirmingClear(true)
      confirmTimer.current = setTimeout(() => setConfirmingClear(false), 3000)
      return
    }
    disarmClear()
    const scope = filter
    clearHistory(scope === 'all' ? undefined : scope)
      .then(() => {
        setEntries((prev) => (prev ? prev.filter((e) => scope !== 'all' && e.kind !== scope) : prev))
        load()
        pushToast(scope === 'all' ? 'History cleared.' : `${scope === 'unlock' ? 'Unlock' : 'Lock'} history cleared.`, 'info')
      })
      .catch((e) => pushToast((e as Error).message, 'error'))
  }, [confirmingClear, disarmClear, filter, load])

  const clearSearch = useCallback(() => {
    changeQuery('')
    inputRef.current?.focus()
  }, [changeQuery])

  // Keep Tab / Shift+Tab inside the window — the page behind it is covered and must not be reachable.
  const trapTab = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !panelRef.current) return
    const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  const paused = historyLimit === 0
  const shownQuery = query.trim().length > 40 ? `${query.trim().slice(0, 40)}…` : query.trim()

  let body: ReactNode
  if (entries === null) {
    body =
      failed && !loading ? (
        <Empty title="History couldn't load" body="The server didn't respond. Check it's running, then try again." action={<GhostButton onClick={load}>Try again</GhostButton>} />
      ) : (
        <Empty title="Loading history…" body="Fetching your unlocked and locked files." />
      )
  } else if (all.length === 0) {
    body = paused ? (
      <Empty title="History is turned off" body="History size is set to 0 in Settings, so new jobs aren't recorded. Raise it to keep your files here." />
    ) : (
      <Empty title="No history yet" body="Every PDF you unlock or lock appears here, so you can download the original or the processed copy again later." />
    )
  } else if (shown.length === 0 && q) {
    body = (
      <Empty
        title={`No files match “${shownQuery}”`}
        body="Check the spelling, or search for part of the file name."
        action={<GhostButton onClick={clearSearch}>Clear search</GhostButton>}
      />
    )
  } else if (shown.length === 0) {
    body = <Empty title={`No ${scopeLabel} files yet`} body={`Files you ${filter === 'lock' ? 'lock' : 'unlock'} will be listed here.`} />
  } else {
    body = (
      <div className="space-y-2">
        {shown.map((e) => (
          <Row key={e.id} e={e} onGone={load} />
        ))}
      </div>
    )
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 grid place-items-center p-4"
          {...SCRIM}
          style={{ background: 'var(--scrim)' }}
          // Close only on a press that both STARTS and ends on the scrim — a text selection that
          // drifts past the window's edge must not close it.
          onPointerDown={(e) => {
            pressedScrim.current = e.target === e.currentTarget
          }}
          onClick={(e) => {
            if (pressedScrim.current && e.target === e.currentTarget) onClose()
            pressedScrim.current = false
          }}
        >
          <motion.div
            {...DIALOG}
            ref={panelRef}
            onKeyDown={trapTab}
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-title"
            className="flex h-[78vh] w-full max-w-[1280px] flex-col overflow-hidden rounded-3xl border border-[var(--line-strong)] bg-white shadow-[var(--shadow-sheet)] xl:w-[75vw] dark:bg-[#0f1217]"
            style={hue(BRAND)}
          >
            {/* Title bar */}
            <div className="flex shrink-0 items-center gap-3 border-b border-[var(--line)] px-6 py-4">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-white" style={{ background: `linear-gradient(135deg, ${UNLOCK}, ${BRAND})` }}>
                <HistoryIcon size={20} />
              </div>
              <div className="min-w-0">
                <h2 id="history-title" className="text-[17px] font-extrabold tracking-[-0.01em]">
                  History
                </h2>
                <p className="text-[12px] leading-snug text-[var(--muted)]">Every file you've unlocked or locked — download the original or the processed copy any time.</p>
              </div>
              <motion.button
                {...PRESSABLE}
                onClick={onClose}
                aria-label="Close history"
                className="lift ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-[var(--line)] bg-[var(--surface-2)] text-[var(--muted)]"
              >
                <XIcon size={17} />
              </motion.button>
            </div>

            {/* Toolbar — filters, search, clear. Every piece has a constant width, so its wrap
                point never depends on the data. */}
            <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-[var(--line)] px-6 py-3.5">
              <FilterTabs value={filter} onChange={changeFilter} counts={counts} />
              <label className="relative flex min-w-0 flex-1 basis-[220px] items-center">
                <SearchIcon size={16} className="pointer-events-none absolute left-3 text-[var(--muted)]" />
                <input
                  ref={inputRef}
                  type="search"
                  value={query}
                  onChange={(e) => changeQuery(e.target.value)}
                  placeholder="Search by file name…"
                  aria-label="Search history by file name"
                  className="h-11 w-full rounded-xl border border-[var(--line-strong)] bg-[var(--field)] pl-9 pr-9 text-[13.5px] outline-none transition-colors placeholder:text-[var(--muted)] focus:border-[color-mix(in_srgb,#0ea5e9_55%,transparent)] [&::-webkit-search-cancel-button]:hidden"
                />
                {query && (
                  <button
                    type="button"
                    onClick={clearSearch}
                    aria-label="Clear search"
                    className="absolute right-2 grid h-7 w-7 place-items-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-2)]"
                  >
                    <XIcon size={14} />
                  </button>
                )}
              </label>
              <span title={clearTitle} className="shrink-0">
                <motion.button
                  {...(clearDisabled ? {} : PRESSABLE)}
                  onClick={handleClear}
                  disabled={clearDisabled}
                  aria-label={confirmingClear ? `${armedLabel} Click again to confirm` : `Clear ${scopeLabel} history`}
                  className="lift inline-flex h-11 w-[172px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border text-[12.5px] font-semibold transition-colors disabled:pointer-events-none disabled:opacity-40"
                  style={
                    confirmingClear
                      ? { ...hue('#ef4444'), borderColor: 'color-mix(in srgb, #ef4444 50%, transparent)', background: 'color-mix(in srgb, #ef4444 14%, transparent)', color: '#ef4444' }
                      : { ...hue('#ef4444'), borderColor: 'var(--line)', background: 'var(--surface-2)', color: 'var(--ink-soft)' }
                  }
                >
                  <TrashIcon size={14} />
                  {confirmingClear ? armedLabel : `Clear ${scopeLabel}`}
                </motion.button>
              </span>
            </div>

            {/* Column headings — same template, same horizontal inset (24px list padding + 1px row
                border + 16px row padding) and the same scrollbar gutter as the list below. */}
            <div className={`hidden shrink-0 gap-x-4 overflow-hidden px-[41px] pb-1 pt-3 text-[10.5px] font-bold uppercase tracking-[0.05em] text-[var(--muted)] [scrollbar-gutter:stable] lg:grid ${COLUMNS}`}>
              <span>File</span>
              <span>Tool</span>
              <span>Result</span>
              <span>When</span>
              <span className="text-right">Downloads</span>
            </div>

            {/* The list — the only part that changes; it scrolls inside a fixed-height window. */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-4 pt-2 [scrollbar-gutter:stable]">{body}</div>

            {/* Footer */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--line)] px-6 py-3 text-[11.5px] text-[var(--muted)]">
              <span className="tnum whitespace-nowrap">
                {entries === null ? '—' : `Showing ${shown.length} of ${all.length} ${all.length === 1 ? 'file' : 'files'}`}
              </span>
              <span className="truncate">
                {paused
                  ? 'History is paused — set a History size in Settings to record files'
                  : `Kept on this server${historyLimit ? ` · the newest ${historyLimit} files (unlock + lock combined)` : ''}`}
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function GhostButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <motion.button
      {...PRESSABLE}
      type="button"
      onClick={onClick}
      className="lift rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-4 py-1.5 text-[12px] font-semibold text-[var(--ink-soft)]"
    >
      {children}
    </motion.button>
  )
}
