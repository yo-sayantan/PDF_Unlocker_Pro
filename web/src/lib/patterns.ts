/**
 * Client-side mirror of the engine's "Bracketed Blanks" pattern grammar (see `src/engine.rs` —
 * that Rust parser is the authority; this is the live preview + validation).
 *
 * GRAMMAR — a pattern is a sequence of two kinds of token, read left to right:
 *   - LITERAL — any bare character, taken 100% verbatim. Every letter, digit and password symbol
 *     (@ # . ! - _ ? & , + = : ; ( ) …) is typed as-is; nothing needs escaping.
 *   - BLANK — `[class]` or `[class*N]`, the ONLY syntax. `class` is one of the 7 names below;
 *     `*N` repeats it (N is 1..=64, no leading zero; omitting it means 1).
 * Exactly three characters are ever special: `[`, `]`, `\`. To use one literally: `\[` `\]` `\\`.
 * A backslash before anything else (or a trailing backslash) is a hard parse error.
 *
 * Class words are matched ASCII-case-insensitively via `toLowerCase()` on an already-ASCII-only
 * token (never on arbitrary Unicode input), matching the Rust side's `eq_ignore_ascii_case`.
 */

export const MAX_BLANK_COUNT = 64
export const MAX_PASSWORD_LEN = 128
/** `u128::MAX` — the ceiling `CompiledPattern::combinations()` overflows past in src/engine.rs. */
const U128_MAX = (1n << 128n) - 1n

export type ClassName = 'digit' | 'lower' | 'upper' | 'letter' | 'alnum' | 'symbol' | 'any'

export const CLASS_SIZE: Record<ClassName, number> = {
  digit: 10,
  lower: 26,
  upper: 26,
  letter: 52,
  alnum: 62,
  symbol: 33,
  any: 95,
}

/**
 * Each class's short alias — `[d]`/`[d*16]` parses exactly like `[digit]`/`[digit*16]` (see
 * `Class::from_word` in src/engine.rs, which accepts the same two spellings). The UI's insert
 * buttons and the case-toggle/count-stepper editors write the ALIAS into the pattern, so a long,
 * many-blank pattern stays short; the breakdown chip still renders the full class name (it reads
 * the parsed, canonical `ClassName`, not the raw text), so the pattern stays self-documenting to
 * read even though it's compact to type.
 */
export const CLASS_ALIAS: Record<ClassName, string> = {
  digit: 'd',
  lower: 'lo',
  upper: 'up',
  letter: 'l',
  alnum: 'w',
  symbol: 's',
  any: 'x',
}

export const LEGEND: { key: ClassName; label: string; example: string; hint: string }[] = [
  { key: 'digit', label: 'Digit', example: '0–9', hint: 'One of 10' },
  { key: 'letter', label: 'Letter', example: 'a–z, A–Z', hint: 'One of 52 — use Upper/lower if you know the case' },
  { key: 'symbol', label: 'Symbol', example: '@ # . ! - _ etc.', hint: 'One of 33 — the special-character class' },
  { key: 'any', label: 'Anything', example: 'digits, letters, symbols', hint: 'One of 95 — the widest, slowest class' },
]

/** Tucked behind the Letter chip's case toggle rather than shown as top-level buttons. */
export const CASE_VARIANTS: { key: ClassName; label: string }[] = [
  { key: 'letter', label: 'Any case' },
  { key: 'upper', label: 'UPPER' },
  { key: 'lower', label: 'lower' },
]

/** Also offered, mainly for presets that need "letters or digits, no symbols". */
export const ALNUM: { key: ClassName; label: string; example: string } = {
  key: 'alnum',
  label: 'Letter or digit',
  example: '0–9, a–z, A–Z — no symbols',
}

export type ParseError = { message: string; column: number }

export type Token = { kind: 'literal'; text: string } | { kind: 'blank'; class: ClassName; count: number; raw: string; start: number; end: number }

export type ParsedPattern = { tokens: Token[]; combinations: bigint; length: number }

/** Reverse of `CLASS_ALIAS` — alias (already lowercased) → canonical class. */
const ALIAS_TO_CLASS: Record<string, ClassName> = Object.fromEntries(
  (Object.entries(CLASS_ALIAS) as [ClassName, string][]).map(([name, alias]) => [alias, name]),
)

/**
 * Resolve a lowercased word inside `[ ]` to its canonical class — either the full name
 * ("digit") or its short alias ("d") — mirroring `Class::from_word` in src/engine.rs exactly.
 * Returns `null` for anything else (an unknown class).
 */
function resolveClassName(lowerWord: string): ClassName | null {
  if (lowerWord in CLASS_SIZE) return lowerWord as ClassName
  return ALIAS_TO_CLASS[lowerWord] ?? null
}

/**
 * Parse a pattern into literal runs + blanks, or the first error found (with a 1-based column so
 * the UI can point at the exact spot). Mirrors `CompiledPattern::compile` in `src/engine.rs`
 * byte-for-byte — same token order, same constraints, same error wording.
 */
export function parsePattern(pattern: string): ParsedPattern | ParseError {
  if (pattern.length === 0) return { message: 'The pattern is empty.', column: 1 }
  // Mirrors Rust's `str::is_ascii()` exactly — the full 0x00-0x7F byte range (including control
  // characters like tab), NOT just the printable 0x20-0x7E subrange. A literal control character is
  // a legal (if unusual) password byte; only non-ASCII (code point > 0x7F) is rejected here.
  // eslint-disable-next-line no-control-regex
  if (!/^[\x00-\x7F]*$/.test(pattern)) {
    return { message: 'The pattern must be plain ASCII — class names, counts and brackets are all ASCII.', column: 1 }
  }

  const tokens: Token[] = []
  let literalBuf = ''
  let length = 0
  let blankCount = 0
  const flushLiteral = () => {
    if (literalBuf) {
      tokens.push({ kind: 'literal', text: literalBuf })
      literalBuf = ''
    }
  }

  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]
    if (ch === '\\') {
      const next = pattern[i + 1]
      if (next === undefined) {
        return {
          message: `A '\\' at the end of the pattern (column ${i + 1}) has nothing to escape. Remove it, or add '[', ']' or '\\' after it.`,
          column: i + 1,
        }
      }
      if (next !== '[' && next !== ']' && next !== '\\') {
        return {
          message: `A '\\' at column ${i + 1} must be followed by '[', ']' or '\\'. To search a digit use [digit], not a backslash.`,
          column: i + 1,
        }
      }
      literalBuf += next
      length += 1
      i += 2
      continue
    }
    if (ch === ']') {
      return {
        message: `Unexpected ']' at column ${i + 1} with no matching '['. Delete it, or add the '[' it belongs to.`,
        column: i + 1,
      }
    }
    if (ch === '[') {
      const openCol = i + 1
      const close = pattern.indexOf(']', i + 1)
      if (close === -1) {
        return { message: `Unclosed blank: the '[' at column ${openCol} is never closed. End it with ']', e.g. [digit].`, column: openCol }
      }
      const inside = pattern.slice(i + 1, close)
      if (inside.includes('[')) {
        return {
          message: `A blank cannot contain '[' (column ${openCol}). Blanks can't nest — close the first one with ']' before opening another.`,
          column: openCol,
        }
      }
      if (inside.length === 0) {
        return { message: `Empty blank at column ${openCol}. Put a class name inside, e.g. [digit] or [upper*5].`, column: openCol }
      }
      if (/\s/.test(inside)) {
        return { message: `No spaces are allowed inside a blank (column ${openCol}). Write it as one word, e.g. [digit*4].`, column: openCol }
      }
      const starAt = inside.indexOf('*')
      const word = starAt === -1 ? inside : inside.slice(0, starAt)
      const countStr = starAt === -1 ? null : inside.slice(starAt + 1)
      if (word.length === 0) {
        return { message: `A blank needs a class name before the count (column ${openCol}). Write the class first, e.g. [digit*4], not [*4].`, column: openCol }
      }
      const resolved = resolveClassName(word.toLowerCase())
      if (!resolved) {
        return {
          message: `Unknown class '${word}' at column ${openCol}. Valid classes: digit (d), lower (lo), upper (up), letter (l), alnum (w), symbol (s), any (x).`,
          column: openCol,
        }
      }
      // Column of the character right after '*' — the slot where the count digits belong. Matches
      // `open_col + word.len() + 2` in src/engine.rs exactly, for every branch below.
      const starCol = openCol + word.length + 2
      let count = 1
      if (countStr !== null) {
        if (countStr.length === 0) {
          return { message: `Add a number after '*' (column ${starCol}), e.g. [${resolved}*4].`, column: starCol }
        }
        if (countStr.length > 1 && countStr[0] === '0') {
          const trimmed = countStr.replace(/^0+/, '')
          return {
            message: `Remove the leading zero in the count (column ${starCol}): write [${resolved}*${trimmed || '1'}], not [${resolved}*${countStr}].`,
            column: starCol,
          }
        }
        if (!/^[0-9]+$/.test(countStr)) {
          return { message: `The count after '*' (column ${starCol}) must be a plain number, e.g. [${resolved}*4].`, column: starCol }
        }
        const n = Number(countStr)
        if (n === 0) {
          return { message: `Count must be 1 or more (column ${starCol}). To search one, write [${resolved}] or [${resolved}*1].`, column: starCol }
        }
        if (n > MAX_BLANK_COUNT || !Number.isSafeInteger(n)) {
          return {
            message: `Count too large (max ${MAX_BLANK_COUNT} per blank, column ${starCol}). Split it into two blanks, or cement the part you know.`,
            column: starCol,
          }
        }
        count = n
      }
      flushLiteral()
      tokens.push({ kind: 'blank', class: resolved, count, raw: pattern.slice(i, close + 1), start: i, end: close + 1 })
      length += count
      blankCount += 1
      i = close + 1
      continue
    }
    literalBuf += ch
    length += 1
    i += 1
  }
  flushLiteral()

  if (blankCount === 0) {
    return { message: 'The pattern has no blanks to search — add at least one, e.g. [digit] or [digit*4].', column: pattern.length + 1 }
  }
  if (length > MAX_PASSWORD_LEN) {
    return { message: `That describes a ${length}-character password — longer than the ${MAX_PASSWORD_LEN}-character limit.`, column: pattern.length + 1 }
  }

  let combinations = 1n
  for (const t of tokens) {
    if (t.kind === 'blank') combinations *= BigInt(CLASS_SIZE[t.class]) ** BigInt(t.count)
  }
  // The Rust side tallies combinations in a u128 and refuses a pattern whose true count overflows
  // it (`CompiledPattern::combinations()` → `None`, rejected server-side as "search space
  // overflows"). BigInt never overflows, so without this check the client would show a valid-looking
  // number for a pattern the server can never accept. Match that ceiling exactly.
  if (combinations > U128_MAX) {
    return {
      message: 'Search space is too large to even measure — narrow the pattern (fewer or smaller blanks).',
      column: pattern.length + 1,
    }
  }
  return { tokens, combinations, length }
}

export function isParseError(v: ParsedPattern | ParseError): v is ParseError {
  return 'message' in v
}

/** Combination count, or `null` if the pattern doesn't parse (for callers that just want a number). */
export function combinations(pattern: string): bigint | null {
  const r = parsePattern(pattern)
  return isParseError(r) ? null : r.combinations
}

export function isValidPattern(pattern: string): boolean {
  return !isParseError(parsePattern(pattern))
}

/** Group a BigInt with thousands separators. */
export function groupBig(n: bigint): string {
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** A compact human form: 12,000 → "12K", 3,400,000 → "3.4M", etc. */
export function humanBig(n: bigint): string {
  const units = [
    { v: 1_000_000_000_000n, s: 'T' },
    { v: 1_000_000_000n, s: 'B' },
    { v: 1_000_000n, s: 'M' },
    { v: 1_000n, s: 'K' },
  ]
  for (const u of units) {
    if (n >= u.v) {
      const whole = n / u.v
      const frac = (n % u.v) / (u.v / 10n)
      return frac > 0n && whole < 100n ? `${whole}.${frac}${u.s}` : `${whole}${u.s}`
    }
  }
  return n.toString()
}

/** Estimate worst-case time to exhaust the space at `rate` guesses/sec. */
export function estimateDuration(total: bigint, rate: number): string {
  if (rate <= 0) return '—'
  const seconds = Number(total) / rate
  if (!isFinite(seconds)) return 'a very long time'
  return formatDuration(seconds)
}

export function formatDuration(seconds: number): string {
  if (seconds < 1) return '< 1 sec'
  if (seconds < 60) return `${Math.round(seconds)} sec`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)} hr`
  if (seconds < 86400 * 365) return `${(seconds / 86400).toFixed(1)} days`
  const years = seconds / (86400 * 365)
  return years > 1000 ? `${humanBig(BigInt(Math.round(years)))} years` : `${years.toFixed(1)} years`
}

/** Insert a `[class]` (or `[class*N]`) blank at a cursor position, for the chip insert buttons. */
export function insertBlank(value: string, cursor: number, cls: ClassName, count = 1): { value: string; cursor: number } {
  // Write the short ALIAS, not the full class name — so a pattern built entirely from the UI's
  // insert buttons stays compact (`[d*4]`, not `[digit*4]`) however many blanks it has. The
  // breakdown chip still shows the full word, because it renders the parsed, canonical class.
  const alias = CLASS_ALIAS[cls]
  const token = count > 1 ? `[${alias}*${count}]` : `[${alias}]`
  const next = value.slice(0, cursor) + token + value.slice(cursor)
  return { value: next, cursor: cursor + token.length }
}

/**
 * If the cursor sits inside (or right after) a `[class*N]` blank, return that blank's span and
 * parsed class/count — used by the count stepper and the case-toggle to edit "the blank you're
 * standing on" instead of always appending at the end.
 */
export function blankAtCursor(value: string, cursor: number): { start: number; end: number; class: ClassName; count: number } | null {
  // Read the SAME tokens parsePattern() produced — never re-derive spans with an independent
  // regex, which would be blind to escaping (`\[`, `\]`, `\\`) and could "find" a blank inside text
  // the real grammar doesn't parse as one, including while the pattern is a hard ParseError.
  const parsed = parsePattern(value)
  if (isParseError(parsed)) return null
  for (const t of parsed.tokens) {
    if (t.kind === 'blank' && cursor >= t.start && cursor <= t.end) {
      return { start: t.start, end: t.end, class: t.class, count: t.count }
    }
  }
  return null
}

export function replaceBlank(value: string, start: number, end: number, cls: ClassName, count: number): { value: string; cursor: number } {
  const alias = CLASS_ALIAS[cls]
  const token = count > 1 ? `[${alias}*${count}]` : `[${alias}]`
  return { value: value.slice(0, start) + token + value.slice(end), cursor: start + token.length }
}
