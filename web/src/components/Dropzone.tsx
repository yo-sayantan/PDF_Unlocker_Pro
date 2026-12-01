import { memo, useCallback, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { humanBytes } from '../lib/format'
import { PRESSABLE } from '../lib/motion'
import { Chip, hue } from './ui'
import { FileIcon, UploadIcon, XIcon } from './Icons'

const BLUE = '#2f86ff'

/**
 * A big, unmistakable drop target — the main point of contact for the whole app, so it has to be
 * obvious at a glance which area to click or drop a file onto (not a thin bar easy to miss). Both
 * states share one fixed height (`h-40`), so picking a file never resizes this element or reflows
 * the page; the space is filled with real, reassuring information either way, never left empty.
 */
export const Dropzone = memo(function Dropzone({
  file,
  onFile,
  onClear,
  disabled,
}: {
  file: File | null
  onFile: (f: File) => void
  onClear: () => void
  disabled?: boolean
}) {
  const [over, setOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const take = useCallback(
    (f: File | undefined | null) => {
      if (!f) return
      onFile(f)
    },
    [onFile],
  )

  if (file) {
    return (
      <div
        className="flex h-40 w-full flex-col items-center justify-center gap-2.5 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)] px-6 text-center"
        style={hue(BLUE)}
      >
        <div
          className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl text-white"
          style={{ background: `linear-gradient(135deg, ${BLUE}, #6366f1)` }}
        >
          <FileIcon size={26} />
        </div>
        <div className="max-w-full">
          <div className="truncate text-[15px] font-bold">{file.name}</div>
          <div className="mt-1 flex items-center justify-center gap-2 text-[12.5px] text-[var(--muted)]">
            <Chip color={BLUE}>{humanBytes(file.size)}</Chip>
            <span>Loaded and ready to process</span>
          </div>
        </div>
        {!disabled && (
          <motion.button
            {...PRESSABLE}
            onClick={onClear}
            className="lift inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface-solid)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ink-soft)]"
            style={hue('#ef4444')}
          >
            <XIcon size={13} />
            Remove &amp; choose a different file
          </motion.button>
        )}
      </div>
    )
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => inputRef.current?.click()}
      onDragEnter={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        take(e.dataTransfer.files?.[0])
      }}
      className="lift flex h-40 w-full flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed px-6 text-center transition-colors"
      style={{
        ...hue(BLUE),
        borderColor: over ? `color-mix(in srgb, ${BLUE} 60%, transparent)` : 'var(--line-strong)',
        background: over ? `color-mix(in srgb, ${BLUE} 10%, transparent)` : 'var(--surface-2)',
      }}
    >
      <div
        className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl text-white"
        style={{ background: `linear-gradient(135deg, ${BLUE}, #6366f1)` }}
      >
        <UploadIcon size={26} />
      </div>
      <div className="text-[16px] font-bold">Drop your protected PDF here</div>
      <div className="text-[13px] text-[var(--muted)]">or click anywhere in this box to browse your files</div>
      <div className="mt-1 text-[11.5px] text-[var(--muted)]">
        PDF files only · stays on this device — never uploaded anywhere else
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => take(e.target.files?.[0])}
      />
    </button>
  )
})
