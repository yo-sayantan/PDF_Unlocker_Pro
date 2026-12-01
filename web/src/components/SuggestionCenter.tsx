import { memo, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { combinations, humanBig } from '../lib/patterns'
import { PRESSABLE } from '../lib/motion'
import { SectionTitle } from './ui'
import { FileIcon, KeyIcon } from './Icons'

/** One suggested password format for a document type. `pattern` is the searchable template; `note`
 *  explains the real-world convention and how to cement the part you already know. */
type DocFormat = { pattern: string; label: string; note: string }
type DocType = { key: string; name: string; blurb: string; formats: DocFormat[] }

/**
 * Curated catalogue of how common (mostly India-issued) documents are password-protected, with
 * formats you can click to drop into the pattern. These are widespread conventions, not guarantees —
 * and they pair with "cementing": type the part you know (your PAN, name, DOB) and search only the rest.
 */
const DOCUMENT_TYPES: DocType[] = [
  {
    key: 'bank',
    name: 'Bank statement',
    blurb: 'Banks combine name + date of birth, or use an account / customer / mobile number.',
    formats: [
      { pattern: '[letter*4][digit*4]', label: 'First 4 letters of name + DDMM', note: 'e.g. RAVI2503. Type RAVI[digit*4] to search only the date (10,000 tries).' },
      { pattern: '[letter*4][digit*8]', label: 'First 4 letters of name + DOB DDMMYYYY', note: 'e.g. RAVI25031990.' },
      { pattern: '[digit*8]', label: 'Date of birth — DDMMYYYY', note: 'A full 8-digit date, e.g. 25031990.' },
      { pattern: '[digit*10]', label: 'Registered mobile number (10 digits)', note: 'Type the digits you know, e.g. 98[digit*8].' },
      { pattern: '[digit*12]', label: 'Customer ID / account number (12 digits)', note: 'Common for several banks.' },
      { pattern: '[digit*16]', label: 'Full account number (16 digits)', note: 'Huge blind space — type the leading digits you know to cement them.' },
    ],
  },
  {
    key: 'credit',
    name: 'Credit-card statement',
    blurb: 'Usually name initials with the last digits of the card, or your date of birth.',
    formats: [
      { pattern: '[letter*2][digit*4]', label: 'First 2 letters of name + last 4 of card', note: 'e.g. RA4321.' },
      { pattern: '[letter*4][digit*4]', label: 'First 4 letters of name + last 4 of card', note: 'e.g. RAVI4321. Type the name part and search only the digits.' },
      { pattern: '[letter*4][digit*6]', label: 'First 4 letters of name + DOB DDMMYY', note: 'e.g. RAVI250390.' },
      { pattern: '[digit*4]', label: 'Last 4 digits of the card', note: 'Only 10,000 combinations — very fast.' },
      { pattern: '[digit*8]', label: 'Date of birth — DDMMYYYY', note: 'e.g. 25031990.' },
    ],
  },
  {
    key: 'itr',
    name: 'ITR-V / Income-Tax (India)',
    blurb: 'Official format: PAN in lowercase + Date of Birth (DDMMYYYY).',
    formats: [
      { pattern: '[digit*8]', label: 'PAN (lowercase) + DOB — search the date', note: 'Type your PAN first: e.g. abcde1234f[digit*8]. Your PAN is on your PAN card.' },
      { pattern: '[lower*5][digit*4][lower]', label: 'PAN only (5 letters, 4 digits, 1 letter)', note: 'e.g. abcde1234f — in lowercase for ITR-V.' },
      { pattern: '[lower*5]', label: 'First 5 letters of PAN', note: 'The PAN surname block — cement the rest you know.' },
      { pattern: '[lower*5][digit*4][lower][digit*8]', label: 'Full format (PAN + DOB)', note: 'Blind search is impractical — replace the PAN part with your real PAN to make it fast.' },
    ],
  },
  {
    key: 'form16',
    name: 'Form 16 / TDS certificate',
    blurb: 'Often your PAN, or the first letters of your name with your date of birth.',
    formats: [
      { pattern: '[letter*5][digit*4][letter]', label: 'PAN', note: 'e.g. ABCDE1234F — case as issued by your employer.' },
      { pattern: '[letter*4][digit*8]', label: 'First 4 letters of name + DOB DDMMYYYY', note: 'e.g. RAVI25031990.' },
      { pattern: '[digit*8]', label: 'Date of birth — DDMMYYYY', note: 'e.g. 25031990.' },
    ],
  },
  {
    key: 'aadhaar',
    name: 'Aadhaar / e-Aadhaar (UIDAI)',
    blurb: 'First 4 letters of your name in CAPITALS, followed by your year of birth.',
    formats: [
      { pattern: '[upper*4][digit*4]', label: 'Name (CAPS) + birth year YYYY', note: 'e.g. RAVI1990 — [upper] searches CAPS only, 16× faster than any-case. Type RAVI[digit*4] to search only the year.' },
    ],
  },
  {
    key: 'demat',
    name: 'Demat / Mutual-fund (CAS, NSDL, CDSL)',
    blurb: 'Consolidated statements typically use your PAN (uppercase) or date of birth.',
    formats: [
      { pattern: '[upper*5][digit*4][upper]', label: 'PAN (uppercase)', note: 'e.g. ABCDE1234F. Type it directly if you know it.' },
      { pattern: '[digit*8]', label: 'Date of birth — DDMMYYYY', note: 'e.g. 25031990.' },
    ],
  },
  {
    key: 'payroll',
    name: 'Payroll / salary slip',
    blurb: 'Employers use the employee ID, date of birth, or name + DOB.',
    formats: [
      { pattern: '[digit*8]', label: 'Date of birth / employee ID (8 digits)', note: 'e.g. 25031990.' },
      { pattern: '[letter*4][digit*4]', label: 'First 4 letters of name + DDMM', note: 'e.g. RAVI2503.' },
      { pattern: '[digit*6]', label: 'Employee code (6 digits)', note: 'A short numeric code.' },
      { pattern: '[letter*2][digit*6]', label: 'Company prefix + employee no.', note: 'e.g. EX004321 — type the known prefix.' },
    ],
  },
  {
    key: 'insurance',
    name: 'LIC / Insurance policy',
    blurb: 'Insurers commonly use your date of birth or the policy number.',
    formats: [
      { pattern: '[digit*8]', label: 'Date of birth — DDMMYYYY', note: 'e.g. 25031990.' },
      { pattern: '[digit*9]', label: 'Policy number (9 digits)', note: 'Adjust the digit count to your policy.' },
    ],
  },
  {
    key: 'epf',
    name: 'EPF / Provident fund',
    blurb: 'Usually your date of birth, or the first letters of your name with DOB.',
    formats: [
      { pattern: '[digit*8]', label: 'Date of birth — DDMMYYYY', note: 'e.g. 25031990.' },
      { pattern: '[letter*4][digit*4]', label: 'Name + DDMM', note: 'e.g. RAVI2503.' },
    ],
  },
  {
    key: 'ticket',
    name: 'Ticket / boarding pass (PNR)',
    blurb: 'Travel documents are often locked with the booking reference (PNR).',
    formats: [
      { pattern: '[alnum*6]', label: '6-character PNR', note: 'Letters + digits, e.g. 4F7K2Q.' },
      { pattern: '[digit*10]', label: '10-digit PNR (rail)', note: 'Indian Railways PNR.' },
    ],
  },
  {
    key: 'utility',
    name: 'Utility bill (electricity / telecom)',
    blurb: 'Often your account / consumer number or registered mobile number.',
    formats: [
      { pattern: '[digit*10]', label: 'Account / consumer number', note: 'Adjust the number of digits to your account length.' },
      { pattern: '[digit*10]', label: 'Registered mobile number', note: 'A 10-digit mobile number.' },
    ],
  },
  {
    key: 'numeric',
    name: 'Simple numeric lock',
    blurb: 'A plain PIN or date, no letters.',
    formats: [
      { pattern: '[digit*4]', label: '4-digit PIN', note: '10,000 combinations.' },
      { pattern: '[digit*6]', label: '6-digit PIN / OTP', note: '1,000,000 combinations.' },
      { pattern: '[digit*8]', label: '8-digit (date)', note: 'e.g. a DDMMYYYY date.' },
    ],
  },
]

const MODE = '#6366f1'

export const SuggestionCenter = memo(function SuggestionCenter({ onPick, disabled }: { onPick: (pattern: string) => void; disabled?: boolean }) {
  const [typeKey, setTypeKey] = useState(DOCUMENT_TYPES[0].key)
  const docType = useMemo(() => DOCUMENT_TYPES.find((d) => d.key === typeKey) ?? DOCUMENT_TYPES[0], [typeKey])

  return (
    <section className="glass mode-panel rounded-2xl border border-[var(--line)] bg-[var(--surface-solid)] p-5 shadow-[var(--shadow)]">
      <SectionTitle tone={MODE}>
        <span className="inline-flex items-center gap-2">
          <FileIcon size={16} /> Suggestion centre — common document passwords
        </span>
      </SectionTitle>

      <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--muted)]">
        Pick the kind of document you're unlocking to see the password formats those files usually use. Click a
        format to drop it into the pattern, then cement anything you already know.
      </p>

      <div className="grid gap-4 md:grid-cols-[minmax(0,260px)_1fr]">
        {/* Document-type dropdown */}
        <div>
          <label htmlFor="doc-type" className="mb-1.5 block text-[12px] font-semibold text-[var(--ink-soft)]">
            Document type
          </label>
          <div className="relative">
            <select
              id="doc-type"
              value={typeKey}
              onChange={(e) => setTypeKey(e.target.value)}
              className="w-full appearance-none rounded-xl border border-[var(--line-strong)] bg-[var(--field)] py-2.5 pl-3.5 pr-9 text-[13.5px] font-semibold outline-none transition-colors"
              style={{ borderColor: 'color-mix(in srgb, var(--mode) 35%, var(--line-strong))' }}
            >
              {DOCUMENT_TYPES.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.name}
                </option>
              ))}
            </select>
            <svg className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" width="14" height="14" viewBox="0 0 12 12" fill="none">
              <path d="M3 4.5 6 7.5 9 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--muted)]">{docType.blurb}</p>
        </div>

        {/* Formats for the selected type — compact cards (hover/long-press for the full tip). */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
          {docType.formats.map((f, i) => {
            const combos = combinations(f.pattern)
            return (
              <motion.button
                key={`${f.pattern}-${i}`}
                {...(disabled ? {} : PRESSABLE)}
                type="button"
                disabled={disabled}
                onClick={() => onPick(f.pattern)}
                title={f.note}
                className="lift flex flex-col items-start gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-2.5 text-left"
              >
                <div className="flex w-full items-center justify-between gap-1.5">
                  <code
                    className="truncate rounded px-1.5 py-0.5 font-mono text-[11.5px] font-bold"
                    style={{ background: 'color-mix(in srgb, var(--mode) 16%, transparent)', color: 'color-mix(in srgb, var(--mode) 85%, var(--ink))' }}
                  >
                    {f.pattern}
                  </code>
                  {combos != null && <span className="tnum shrink-0 text-[10px] text-[var(--muted)]">{humanBig(combos)}</span>}
                </div>
                <span className="line-clamp-2 text-[11px] leading-snug text-[var(--ink-soft)]">{f.label}</span>
              </motion.button>
            )
          })}
        </div>
      </div>

      {/* Cement-known-characters explainer */}
      <div
        className="mt-4 flex items-start gap-2.5 rounded-xl border px-3.5 py-3"
        style={{ borderColor: 'color-mix(in srgb, var(--mode) 30%, transparent)', background: 'color-mix(in srgb, var(--mode) 8%, transparent)' }}
      >
        <KeyIcon size={16} style={{ color: 'color-mix(in srgb, var(--mode) 85%, var(--ink))', marginTop: 1, flexShrink: 0 }} />
        <p className="text-[12px] leading-relaxed text-[var(--ink-soft)]">
          <b>Know part of the password?</b> Type those exact letters, numbers or symbols into the pattern — they're
          locked in place and <b>not searched</b>, no escaping needed. Only the bracketed blanks are tried.
          Example: if your PAN is <code className="font-mono">ABCDE1234F</code>, use{' '}
          <code className="font-mono">ABCDE1234F[digit*8]</code> to search only the 8-digit date.
        </p>
      </div>
    </section>
  )
})
