//! The PDF password-recovery engine: pattern expansion, parallel search, and PDF analysis.
//!
//! This is the reusable core shared by the web server and the legacy desktop binary. It is
//! deliberately free of any I/O policy (no temp files, no sockets) — callers pass PDF **bytes**
//! in and get results back, so the same engine serves a CLI, a TUI and an HTTP handler.
//!
//! ## What changed from the original
//! * **No per-attempt document clone.** We read `/Encrypt` once ([`pdf_crypto::EncInfo`]) and
//!   verify each candidate with pure crypto. The slow lopdf clone+decrypt path survives only as
//!   a correctness fallback for handlers we don't implement.
//! * **Per-job thread pool.** `rayon::ThreadPoolBuilder::build_global()` can succeed only once per
//!   process; calling it per run (as the original did) breaks the 2nd job in a server. We build a
//!   scoped pool with `build()` + `install()` instead.
//! * **Checked combination math.** The original multiplied with `.product()`, silently wrapping
//!   `u64`. We use `u128` with overflow checks and refuse absurd search spaces up front.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use lopdf::{Dictionary, Document, Object};
use serde::Serialize;

use crate::pdf_crypto::{EncInfo, Handler, Verifier};

/// Hard ceiling on the search space we will accept (≈ the original 95^10 would already dwarf this).
/// Beyond this a brute force is hopeless anyway; we reject it with a clear message.
pub const MAX_COMBINATIONS: u128 = 1_000_000_000_000; // 1e12

/// Tunables that come from the UI-editable config (`effort`, `workers`). Kept tiny and `Copy`.
#[derive(Debug, Clone, Copy)]
pub struct Tuning {
    pub threads: usize,
    /// How many parallel chunks per thread — higher = finer load balancing (more "effort").
    pub chunk_mult: usize,
    /// How often (in attempts) a worker flushes its local counter to the shared progress total.
    pub flush_interval: u64,
    /// Force the slow-but-maximally-compatible lopdf path even for handlers the fast verifier
    /// supports (the Settings "Compatibility" engine mode).
    pub safe_mode: bool,
    /// Largest search space to accept before refusing (from the UI config).
    pub max_combinations: u64,
}

impl Default for Tuning {
    fn default() -> Self {
        Self {
            threads: num_cpus::get().max(1),
            chunk_mult: 16,
            flush_interval: 4096,
            safe_mode: false,
            max_combinations: MAX_COMBINATIONS as u64,
        }
    }
}

/// Largest `*N` repeat count accepted on a single blank, and the longest total password the
/// pattern may describe (literals + every blank's count summed) — generous, but enough to catch a
/// typo (an extra zero on a count) with a precise error instead of a hang.
pub const MAX_BLANK_COUNT: u32 = 64;
pub const MAX_PASSWORD_LEN: usize = 128;

/// One of the seven named classes a `[class]` or `[class*N]` blank can search. Names are matched
/// ASCII-case-insensitively (`DIGIT` == `Digit` == `digit`) — never via a Unicode-aware lowercase,
/// so Rust and the TypeScript mirror can never diverge on a non-ASCII class word.
///
/// The set is a clean, disjoint lattice: `letter = lower + upper`, `alnum = letter + digit`,
/// `any = alnum + symbol`. `upper`/`lower` are kept (not just `letter`) because real presets care —
/// an Aadhaar name in CAPS is `upper` (26⁴), not `letter` (52⁴): a 16× difference in search time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    Digit,
    Lower,
    Upper,
    Letter,
    Alnum,
    Symbol,
    Any,
}

impl Class {
    /// Case-insensitive lookup by ASCII bytes (the word inside `[ ... ]`, before any `*N`).
    ///
    /// Each class has its full, self-documenting name AND a short alias — `[d*16]` parses exactly
    /// like `[digit*16]` — so a long, many-blank pattern can be typed compactly without losing the
    /// full word as the canonical, self-explaining form the UI always inserts/renders. The seven
    /// aliases (d, l, up, lo, w, s, x) are each a distinct string with no shared prefix collision
    /// risk: the whole run of letters inside `[ ]` is looked up as one exact word, never matched by
    /// a leading substring, so "up" and "upper" can never be confused with each other.
    pub fn from_word(word: &[u8]) -> Option<Self> {
        // `eq_ignore_ascii_case` folds only ASCII, matching the TS mirror's `toLowerCase` on an
        // already-ASCII-only token — ordinary `str::to_lowercase()` would be Unicode-aware and is
        // deliberately avoided here.
        let eq = |s: &str| word.eq_ignore_ascii_case(s.as_bytes());
        if eq("digit") || eq("d") {
            Some(Class::Digit)
        } else if eq("lower") || eq("lo") {
            Some(Class::Lower)
        } else if eq("upper") || eq("up") {
            Some(Class::Upper)
        } else if eq("letter") || eq("l") {
            Some(Class::Letter)
        } else if eq("alnum") || eq("w") {
            Some(Class::Alnum)
        } else if eq("symbol") || eq("s") {
            Some(Class::Symbol)
        } else if eq("any") || eq("x") {
            Some(Class::Any)
        } else {
            None
        }
    }

    /// The short alias shown alongside the full name in help text and error messages.
    pub fn alias(self) -> &'static str {
        match self {
            Class::Digit => "d",
            Class::Lower => "lo",
            Class::Upper => "up",
            Class::Letter => "l",
            Class::Alnum => "w",
            Class::Symbol => "s",
            Class::Any => "x",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Class::Digit => "digit",
            Class::Lower => "lower",
            Class::Upper => "upper",
            Class::Letter => "letter",
            Class::Alnum => "alnum",
            Class::Symbol => "symbol",
            Class::Any => "any",
        }
    }

    /// The concrete byte set this class searches, in ascending order.
    pub fn charset(self) -> Vec<u8> {
        match self {
            Class::Digit => (b'0'..=b'9').collect(),
            Class::Lower => (b'a'..=b'z').collect(),
            Class::Upper => (b'A'..=b'Z').collect(),
            Class::Letter => (b'a'..=b'z').chain(b'A'..=b'Z').collect(),
            Class::Alnum => (b'0'..=b'9').chain(b'a'..=b'z').chain(b'A'..=b'Z').collect(),
            // All printable ASCII (0x20..=0x7E) that is NOT a digit or letter — 33 characters,
            // including space. This is the special-character class the pattern grammar was missing.
            Class::Symbol => (0x20u8..=0x7E).filter(|b| !b.is_ascii_alphanumeric()).collect(),
            Class::Any => (0x20u8..=0x7E).collect(),
        }
    }

    pub fn size(self) -> usize {
        match self {
            Class::Digit => 10,
            Class::Lower | Class::Upper => 26,
            Class::Letter => 52,
            Class::Alnum => 62,
            Class::Symbol => 33,
            Class::Any => 95,
        }
    }
}

/// A pattern compiled into a fixed template plus the variable slots to fill.
///
/// ## Grammar — "Bracketed Blanks"
///
/// A pattern is a sequence of two kinds of token, read left to right:
/// * **Literal** — any bare character, taken 100% verbatim. This is every letter, digit and common
///   password symbol (`@ # . ! - _ ? & , + = : ; ( )` …) — none of them need escaping, and typing a
///   known password character is never ambiguous with a wildcard (the old grammar's `nnnn\ab` class
///   of bug cannot occur here, because a bare `a` or `n` is always literal).
/// * **Blank** — `[class]` or `[class*N]`, the ONLY syntax. `class` is one of the seven names above;
///   `*N` repeats it (`N` is `1..=64`, no leading zero; omitting it means 1, so `[digit]` ==
///   `[digit*1]`).
///
/// Exactly three characters are ever special: `[`, `]` and `\` (the escape character itself). To
/// use one of those literally, escape it: `\[`, `\]`, `\\`. A backslash before anything else — or a
/// trailing backslash — is a hard parse error, never a silent pass-through.
pub struct CompiledPattern {
    /// The literal skeleton; `slot_positions` index the bytes that vary.
    template: Vec<u8>,
    slot_positions: Vec<usize>,
    slot_sets: Vec<Vec<u8>>,
}

impl CompiledPattern {
    pub fn compile(pattern: &str) -> Result<Self, CrackError> {
        if pattern.is_empty() {
            return Err(CrackError::Pattern("The pattern is empty.".into()));
        }
        if !pattern.is_ascii() {
            return Err(CrackError::Pattern(
                "The pattern must be plain ASCII — class names, counts and brackets are all ASCII.".into(),
            ));
        }
        let bytes = pattern.as_bytes();
        let mut template = Vec::new();
        let mut slot_positions = Vec::new();
        let mut slot_sets = Vec::new();
        let mut password_len: usize = 0;
        let mut i = 0usize;
        while i < bytes.len() {
            match bytes[i] {
                b'\\' => {
                    let Some(&next) = bytes.get(i + 1) else {
                        return Err(CrackError::Pattern(format!(
                            "A '\\' at the end of the pattern (column {}) has nothing to escape. \
                             Remove it, or add '[', ']' or '\\' after it.",
                            i + 1
                        )));
                    };
                    if !matches!(next, b'[' | b']' | b'\\') {
                        return Err(CrackError::Pattern(format!(
                            "A '\\' at column {} must be followed by '[', ']' or '\\'. To search a \
                             digit use [digit], not a backslash.",
                            i + 1
                        )));
                    }
                    template.push(next);
                    password_len += 1;
                    i += 2;
                }
                b']' => {
                    return Err(CrackError::Pattern(format!(
                        "Unexpected ']' at column {} with no matching '['. Delete it, or add the \
                         '[' it belongs to.",
                        i + 1
                    )));
                }
                b'[' => {
                    let open_col = i + 1;
                    let close = bytes[i + 1..].iter().position(|&b| b == b']').map(|p| i + 1 + p);
                    let Some(close) = close else {
                        return Err(CrackError::Pattern(format!(
                            "Unclosed blank: the '[' at column {open_col} is never closed. End it \
                             with ']', e.g. [digit]."
                        )));
                    };
                    let inside = &bytes[i + 1..close];
                    if inside.iter().any(|&b| b == b'[') {
                        return Err(CrackError::Pattern(format!(
                            "A blank cannot contain '[' (column {open_col}). Blanks can't nest — \
                             close the first one with ']' before opening another."
                        )));
                    }
                    if inside.is_empty() {
                        return Err(CrackError::Pattern(format!(
                            "Empty blank at column {open_col}. Put a class name inside, e.g. \
                             [digit] or [upper*5]."
                        )));
                    }
                    if inside.iter().any(u8::is_ascii_whitespace) {
                        return Err(CrackError::Pattern(format!(
                            "No spaces are allowed inside a blank (column {open_col}). Write it as \
                             one word, e.g. [digit*4]."
                        )));
                    }
                    let star = inside.iter().position(|&b| b == b'*');
                    let (word, count_str) = match star {
                        Some(p) => (&inside[..p], Some(&inside[p + 1..])),
                        None => (inside, None),
                    };
                    if word.is_empty() {
                        return Err(CrackError::Pattern(format!(
                            "A blank needs a class name before the count (column {open_col}). \
                             Write the class first, e.g. [digit*4], not [*4]."
                        )));
                    }
                    let Some(class) = Class::from_word(word) else {
                        return Err(CrackError::Pattern(format!(
                            "Unknown class '{}' at column {open_col}. Valid classes: digit (d), \
                             lower (lo), upper (up), letter (l), alnum (w), symbol (s), any (x).",
                            String::from_utf8_lossy(word)
                        )));
                    };
                    let count: u32 = match count_str {
                        None => 1,
                        Some(c) if c.is_empty() => {
                            return Err(CrackError::Pattern(format!(
                                "Add a number after '*' (column {}), e.g. [{}*4].",
                                open_col + word.len() + 2,
                                class.name()
                            )));
                        }
                        Some(c) if c.len() > 1 && c[0] == b'0' => {
                            let trimmed = String::from_utf8_lossy(c).trim_start_matches('0').to_string();
                            let suggested = if trimmed.is_empty() { "1".to_string() } else { trimmed };
                            return Err(CrackError::Pattern(format!(
                                "Remove the leading zero in the count (column {}): write [{}*{}], \
                                 not [{}*{}].",
                                open_col + word.len() + 2,
                                class.name(),
                                suggested,
                                class.name(),
                                String::from_utf8_lossy(c),
                            )));
                        }
                        Some(c) if !c.iter().all(u8::is_ascii_digit) => {
                            return Err(CrackError::Pattern(format!(
                                "The count after '*' (column {}) must be a plain number, e.g. \
                                 [{}*4].",
                                open_col + word.len() + 2,
                                class.name()
                            )));
                        }
                        Some(c) => {
                            let n: u64 = std::str::from_utf8(c).unwrap().parse().unwrap_or(u64::MAX);
                            if n == 0 {
                                return Err(CrackError::Pattern(format!(
                                    "Count must be 1 or more (column {}). To search one, write \
                                     [{}] or [{}*1].",
                                    open_col + word.len() + 2,
                                    class.name(),
                                    class.name()
                                )));
                            }
                            if n > MAX_BLANK_COUNT as u64 {
                                return Err(CrackError::Pattern(format!(
                                    "Count too large (max {MAX_BLANK_COUNT} per blank, column {}). \
                                     Split it into two blanks, or cement the part you know.",
                                    open_col + word.len() + 2
                                )));
                            }
                            n as u32
                        }
                    };
                    let set = class.charset();
                    for _ in 0..count {
                        slot_positions.push(template.len());
                        slot_sets.push(set.clone());
                        template.push(b'?'); // placeholder byte, overwritten per candidate
                    }
                    password_len += count as usize;
                    i = close + 1;
                }
                b => {
                    template.push(b);
                    password_len += 1;
                    i += 1;
                }
            }
        }
        if slot_positions.is_empty() {
            return Err(CrackError::NoVariables);
        }
        if password_len > MAX_PASSWORD_LEN {
            return Err(CrackError::Pattern(format!(
                "That describes a {password_len}-character password — longer than the {MAX_PASSWORD_LEN}-character limit."
            )));
        }
        Ok(Self { template, slot_positions, slot_sets })
    }

    /// Total number of candidates, or `None` if it overflows `u128`.
    pub fn combinations(&self) -> Option<u128> {
        let mut total: u128 = 1;
        for set in &self.slot_sets {
            total = total.checked_mul(set.len() as u128)?;
        }
        Some(total)
    }

    /// Decode candidate index `idx` (mixed-radix over the slots) into `out`.
    #[inline]
    fn render_into(&self, mut idx: u64, out: &mut [u8]) {
        out.copy_from_slice(&self.template);
        for (slot_i, &pos) in self.slot_positions.iter().enumerate().rev() {
            let set = &self.slot_sets[slot_i];
            let len = set.len() as u64;
            let ci = (idx % len) as usize;
            out[pos] = set[ci];
            idx /= len;
        }
    }
}

/// Why a crack run ended without a password (or couldn't start).
#[derive(Debug, Clone)]
pub enum CrackError {
    NotEncrypted,
    NoVariables,
    NotFound,
    Stopped,
    SpaceTooLarge(u128),
    Pattern(String),
    Pdf(String),
}

impl std::fmt::Display for CrackError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CrackError::NotEncrypted => write!(f, "This PDF is not password-protected."),
            CrackError::NoVariables => {
                write!(f, "The pattern has no blanks to search — add at least one, e.g. [digit] or [digit*4].")
            }
            CrackError::NotFound => write!(f, "Password not found in the pattern's search space."),
            CrackError::Stopped => write!(f, "Stopped by user."),
            CrackError::SpaceTooLarge(n) => {
                write!(f, "Search space is too large ({n} combinations). Narrow the pattern.")
            }
            CrackError::Pattern(m) => write!(f, "Invalid pattern: {m}"),
            CrackError::Pdf(m) => write!(f, "Could not read PDF: {m}"),
        }
    }
}

/// A successful recovery.
pub struct CrackResult {
    pub password: String,
    /// The decrypted PDF bytes. If `output_ok` is false this is the original (undecrypted) file —
    /// we still found the password but couldn't re-serialise a decrypted copy (rare handler).
    pub unlocked: Vec<u8>,
    pub output_ok: bool,
    pub encryption: String,
    pub attempts: u64,
}

// ── /Encrypt extraction ──────────────────────────────────────────────────────────────────────

fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Object> {
    match obj {
        Object::Reference(id) => doc.get_object(*id).ok(),
        other => Some(other),
    }
}

fn dict_str(d: &Dictionary, key: &[u8]) -> Option<Vec<u8>> {
    d.get(key).ok().and_then(|o| o.as_str().ok()).map(|b| b.to_vec())
}

fn dict_i64(d: &Dictionary, key: &[u8]) -> Option<i64> {
    d.get(key).ok().and_then(|o| o.as_i64().ok())
}

/// Read the encryption parameters from a parsed document. Returns `None` (→ caller falls back to
/// the lopdf path) if the document isn't encrypted or uses a handler we don't model.
pub fn extract_enc_info(doc: &Document) -> Option<EncInfo> {
    let enc_obj = doc.trailer.get(b"Encrypt").ok()?;
    let enc = resolve(doc, enc_obj)?.as_dict().ok()?;

    // Only the Standard security handler is modelled directly.
    if let Some(filter) = enc.get(b"Filter").ok().and_then(|o| o.as_name().ok()) {
        if filter != b"Standard" {
            return Some(unsupported(enc));
        }
    }

    let revision = dict_i64(enc, b"R").unwrap_or(0);
    let version = dict_i64(enc, b"V").unwrap_or(0);
    let p = dict_i64(enc, b"P").unwrap_or(0);
    let o = dict_str(enc, b"O")?;
    let u = dict_str(enc, b"U")?;
    let encrypt_metadata = enc
        .get(b"EncryptMetadata")
        .ok()
        .and_then(|o| o.as_bool().ok())
        .unwrap_or(true);

    // The first element of the /ID array (empty when absent — valid for some files).
    let id0 = doc
        .trailer
        .get(b"ID")
        .ok()
        .and_then(|o| o.as_array().ok())
        .and_then(|a| a.first())
        .and_then(|o| o.as_str().ok())
        .map(|b| b.to_vec())
        .unwrap_or_default();

    let (handler, key_len) = match revision {
        2 => (Handler::StandardRc4, 5),
        3 | 4 => {
            let bits = dict_i64(enc, b"Length").unwrap_or(128);
            (Handler::StandardRc4, (bits / 8).clamp(5, 16) as usize)
        }
        5 | 6 => (Handler::Aes256, 32),
        _ => (Handler::Unsupported, 0),
    };

    Some(EncInfo { handler, revision, version, key_len, o, u, p, id0, encrypt_metadata })
}

fn unsupported(enc: &Dictionary) -> EncInfo {
    EncInfo {
        handler: Handler::Unsupported,
        revision: dict_i64(enc, b"R").unwrap_or(0),
        version: dict_i64(enc, b"V").unwrap_or(0),
        key_len: 0,
        o: Vec::new(),
        u: Vec::new(),
        p: 0,
        id0: Vec::new(),
        encrypt_metadata: true,
    }
}

// ── The crack ──────────────────────────────────────────────────────────────────────────────

/// Recover a password matching `pattern` for the PDF in `pdf_bytes`.
///
/// `attempts` is shared with the caller so it can render live progress; `stop` lets the caller
/// cancel. The search runs on a private rayon pool of `tuning.threads` threads.
pub fn crack(
    pdf_bytes: &[u8],
    pattern: &str,
    tuning: Tuning,
    stop: Arc<AtomicBool>,
    attempts: Arc<AtomicU64>,
) -> Result<CrackResult, CrackError> {
    let doc = Document::load_mem(pdf_bytes).map_err(|e| CrackError::Pdf(e.to_string()))?;
    if !doc.is_encrypted() {
        return Err(CrackError::NotEncrypted);
    }

    let compiled = CompiledPattern::compile(pattern)?;
    let total = compiled.combinations().ok_or(CrackError::SpaceTooLarge(u128::MAX))?;
    if total == 0 {
        return Err(CrackError::NoVariables);
    }
    if total > tuning.max_combinations as u128 {
        return Err(CrackError::SpaceTooLarge(total));
    }
    let total = total as u64;

    let enc_info = extract_enc_info(&doc);
    let encryption = enc_info
        .as_ref()
        .map(|e| e.describe())
        .unwrap_or_else(|| "Unknown handler".into());

    // Choose the verification strategy once. `safe_mode` (the UI's Compatibility engine) forces the
    // slow lopdf clone+decrypt path — but ONLY for handlers lopdf can actually decrypt.
    let verifier = match &enc_info {
        // AES-256 (R5/R6) can ONLY be verified by our crypto path: lopdf 0.32 cannot decrypt
        // AES-256, so the "safe"/compatibility lopdf path would run to the end of the search space
        // and silently never match — even with the correct password. Always use the fast verifier
        // for AES-256, regardless of safe_mode. (The decrypted-file step has the same lopdf limit,
        // so an AES-256 recovery yields the password but output_ok = false — see produce_output.)
        Some(info) if info.handler == Handler::Aes256 => Some(Verifier::new(info.clone())),
        // Compatibility mode: force the lopdf clone+decrypt path for handlers lopdf can decrypt.
        _ if tuning.safe_mode => None,
        // Fast crypto path for supported handlers; lopdf clone+decrypt fallback for the rest.
        Some(info) if info.handler != Handler::Unsupported => Some(Verifier::new(info.clone())),
        _ => None,
    };

    let found = Arc::new(AtomicBool::new(false));
    let answer: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let template_len = compiled.template.len();

    // Partition the space into chunks: more chunks than threads for load balancing (the "effort").
    let chunks = (tuning.threads.max(1) * tuning.chunk_mult.max(1)) as u64;
    let chunk_size = (total / chunks).max(1);
    let num_chunks = total.div_ceil(chunk_size);

    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(tuning.threads.max(1))
        .build()
        .map_err(|e| CrackError::Pdf(format!("thread pool: {e}")))?;

    pool.install(|| {
        use rayon::prelude::*;
        (0..num_chunks).into_par_iter().for_each(|chunk_idx| {
            if found.load(Ordering::Relaxed) || stop.load(Ordering::Relaxed) {
                return;
            }
            let start = chunk_idx * chunk_size;
            let end = (start + chunk_size).min(total);
            let mut buf = vec![0u8; template_len];
            let mut local: u64 = 0;

            for idx in start..end {
                if found.load(Ordering::Relaxed) || stop.load(Ordering::Relaxed) {
                    break;
                }
                compiled.render_into(idx, &mut buf);

                let hit = match &verifier {
                    Some(v) => v.verify(&buf),
                    None => {
                        // Correctness fallback: clone + decrypt (slow, exotic handlers only).
                        let mut candidate = doc.clone();
                        candidate.decrypt(buf.as_slice()).is_ok()
                    }
                };

                local += 1;
                if local >= tuning.flush_interval {
                    attempts.fetch_add(local, Ordering::Relaxed);
                    local = 0;
                }

                if hit {
                    found.store(true, Ordering::SeqCst);
                    if let Ok(pw) = String::from_utf8(buf.clone()) {
                        *answer.lock().unwrap() = Some(pw);
                    } else {
                        *answer.lock().unwrap() =
                            Some(String::from_utf8_lossy(&buf).into_owned());
                    }
                    break;
                }
            }
            attempts.fetch_add(local, Ordering::Relaxed);
        });
    });

    if let Some(password) = answer.lock().unwrap().clone() {
        let (unlocked, output_ok) = produce_output(pdf_bytes, &password);
        return Ok(CrackResult {
            password,
            unlocked,
            output_ok,
            encryption,
            attempts: attempts.load(Ordering::Relaxed),
        });
    }

    if stop.load(Ordering::Relaxed) {
        Err(CrackError::Stopped)
    } else {
        Err(CrackError::NotFound)
    }
}

/// Re-open the file, apply the found password, and serialise a decrypted copy. On any failure we
/// return the original bytes with `output_ok = false` — the password is still valuable to the user.
fn produce_output(pdf_bytes: &[u8], password: &str) -> (Vec<u8>, bool) {
    match Document::load_mem(pdf_bytes) {
        Ok(mut doc) => {
            if doc.decrypt(password.as_bytes()).is_ok() {
                let mut out = Vec::new();
                if doc.save_to(&mut out).is_ok() && !out.is_empty() {
                    return (out, true);
                }
            }
            (pdf_bytes.to_vec(), false)
        }
        Err(_) => (pdf_bytes.to_vec(), false),
    }
}

// ── Analysis & hints ─────────────────────────────────────────────────────────────────────────

/// A suggested pattern surfaced in the UI to guide the user toward a likely format.
#[derive(Debug, Clone, Serialize)]
pub struct PatternSuggestion {
    pub pattern: String,
    pub label: String,
    /// Human-readable size of the search space, e.g. `"1,000,000"`.
    pub combinations: String,
}

/// Result of inspecting an uploaded PDF — drives the "what to type" hint in the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeResult {
    pub encrypted: bool,
    /// True when the engine can verify this handler with the fast crypto path.
    pub supported: bool,
    pub encryption: Option<String>,
    pub revision: Option<i64>,
    pub version: Option<i64>,
    pub key_bits: Option<usize>,
    pub pages: Option<usize>,
    pub file_size: usize,
    /// True when an EMPTY user password already opens the file (it's owner-restricted, not
    /// open-protected) — brute-forcing a user password would run forever against nothing.
    pub opens_without_password: bool,
    pub suggestions: Vec<PatternSuggestion>,
    /// A one-line plain-English hint about the password format.
    pub hint: String,
}

fn human_count(n: u128) -> String {
    // Group with commas without pulling in a formatting crate.
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::new();
    for (i, c) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(*c as char);
    }
    out
}

fn suggestion(pattern: &str, label: &str) -> PatternSuggestion {
    let combos = CompiledPattern::compile(pattern)
        .ok()
        .and_then(|c| c.combinations())
        .map(human_count)
        .unwrap_or_else(|| "—".into());
    PatternSuggestion { pattern: pattern.into(), label: label.into(), combinations: combos }
}

/// The curated list of common password formats offered as hints. These are heuristics — we can't
/// know the password, but numeric PINs/dates cover the overwhelming majority of protected PDFs.
pub fn default_suggestions() -> Vec<PatternSuggestion> {
    vec![
        suggestion("[digit*4]", "4-digit PIN"),
        suggestion("[digit*6]", "6-digit PIN / OTP"),
        suggestion("[digit*8]", "Date (DDMMYYYY / YYYYMMDD)"),
        suggestion("[digit*10]", "10-digit phone / account no."),
        suggestion("[letter*4]", "4 letters"),
        suggestion("[alnum*6]", "6 letters or numbers"),
    ]
}

/// Inspect PDF bytes: is it encrypted, which handler, and what password format might fit.
pub fn analyze(pdf_bytes: &[u8]) -> AnalyzeResult {
    let file_size = pdf_bytes.len();
    let doc = match Document::load_mem(pdf_bytes) {
        Ok(d) => d,
        Err(_) => {
            return AnalyzeResult {
                encrypted: false,
                supported: false,
                encryption: None,
                revision: None,
                version: None,
                key_bits: None,
                pages: None,
                file_size,
                opens_without_password: false,
                suggestions: default_suggestions(),
                hint: "This file could not be read as a PDF.".into(),
            }
        }
    };

    if !doc.is_encrypted() {
        return AnalyzeResult {
            encrypted: false,
            supported: false,
            encryption: None,
            revision: None,
            version: None,
            key_bits: None,
            pages: Some(doc.get_pages().len()),
            file_size,
            opens_without_password: false,
            suggestions: Vec::new(),
            hint: "This PDF is not password-protected — no recovery needed.".into(),
        };
    }

    let info = extract_enc_info(&doc);
    let supported = info
        .as_ref()
        .map(|i| i.handler != Handler::Unsupported)
        .unwrap_or(false);
    let encryption = info.as_ref().map(|i| i.describe());

    // If an EMPTY user password already opens the file, it is owner-restricted, not open-protected:
    // there is no open password to recover, so warn instead of letting a search run to nothing.
    let opens_without_password = match &info {
        Some(i) if i.handler != Handler::Unsupported => Verifier::new(i.clone()).verify(b""),
        _ => false,
    };

    let hint = if opens_without_password {
        "This PDF opens without a password — it only carries owner restrictions, so there is no \
         open password to recover."
            .into()
    } else if supported {
        "Protected PDF. Describe the password: type any part you already know as-is, and wrap \
         each unknown part in brackets, e.g. [digit] for a digit or [digit*4] for four. Numeric \
         PINs and dates are by far the most common — start there."
            .into()
    } else {
        "Protected PDF using a handler the fast engine doesn't model; recovery will use the \
         slower compatibility path."
            .into()
    };

    AnalyzeResult {
        encrypted: true,
        supported,
        encryption,
        revision: info.as_ref().map(|i| i.revision),
        version: info.as_ref().map(|i| i.version),
        key_bits: info.as_ref().map(|i| i.key_len * 8),
        pages: Some(doc.get_pages().len()),
        file_size,
        opens_without_password,
        suggestions: default_suggestions(),
        hint,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compile_counts_combinations() {
        let p = CompiledPattern::compile("12[digit*2]").unwrap();
        assert_eq!(p.combinations(), Some(100));
        assert_eq!(p.template, b"12??");
        assert_eq!(p.slot_positions, vec![2, 3]);
    }

    #[test]
    fn renders_mixed_radix() {
        let p = CompiledPattern::compile("[digit*2]").unwrap();
        let mut buf = vec![0u8; 2];
        p.render_into(0, &mut buf);
        assert_eq!(&buf, b"00");
        p.render_into(42, &mut buf);
        assert_eq!(&buf, b"42");
        p.render_into(99, &mut buf);
        assert_eq!(&buf, b"99");
    }

    #[test]
    fn literal_prefix_and_suffix() {
        let p = CompiledPattern::compile("A1[digit*2]Z").unwrap();
        let mut buf = vec![0u8; p.template.len()];
        p.render_into(7, &mut buf);
        assert_eq!(&buf, b"A107Z");
    }

    #[test]
    fn known_symbol_and_letters_are_bare_literals() {
        // The whole point of the grammar: a known character — including one that used to collide
        // with a wildcard letter (n/c/a/x), and a password symbol — needs NO escaping at all.
        let p = CompiledPattern::compile("Ravi@[digit*4]").unwrap();
        assert_eq!(p.combinations(), Some(10_000));
        let mut buf = vec![0u8; p.template.len()];
        p.render_into(0, &mut buf);
        assert_eq!(&buf, b"Ravi@0000");
        p.render_into(1234, &mut buf);
        assert_eq!(&buf, b"Ravi@1234");
    }

    #[test]
    fn known_suffix_needs_no_escape() {
        // The old grammar's headline bug: a known literal "ab" used to require `nnnnb`. Now a
        // bare suffix just works, because letters are never wildcards outside [ ].
        let p = CompiledPattern::compile("[digit*4]ab").unwrap();
        assert_eq!(p.combinations(), Some(10_000));
        let mut buf = vec![0u8; p.template.len()];
        p.render_into(9999, &mut buf);
        assert_eq!(&buf, b"9999ab");
    }

    #[test]
    fn escape_handles_literal_brackets_and_backslash() {
        let p = CompiledPattern::compile("\\[\\]\\\\[digit]").unwrap();
        let mut buf = vec![0u8; p.template.len()];
        p.render_into(5, &mut buf);
        assert_eq!(&buf, b"[]\\5");
    }

    #[test]
    fn class_names_are_ascii_case_insensitive() {
        let p = CompiledPattern::compile("[DIGIT*2]").unwrap();
        assert_eq!(p.combinations(), Some(100));
    }

    #[test]
    fn class_sizes_form_a_clean_lattice() {
        assert_eq!(Class::Digit.size(), 10);
        assert_eq!(Class::Lower.size(), 26);
        assert_eq!(Class::Upper.size(), 26);
        assert_eq!(Class::Letter.size(), Class::Lower.size() + Class::Upper.size());
        assert_eq!(Class::Alnum.size(), Class::Letter.size() + Class::Digit.size());
        assert_eq!(Class::Symbol.size(), 33);
        assert_eq!(Class::Any.size(), Class::Alnum.size() + Class::Symbol.size());
        assert_eq!(Class::Any.size(), 95);
    }

    #[test]
    fn unclosed_blank_is_rejected() {
        assert!(matches!(CompiledPattern::compile("RAVI[digit"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn stray_close_bracket_is_rejected() {
        assert!(matches!(CompiledPattern::compile("[digit*4]]"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn unknown_class_is_rejected() {
        assert!(matches!(CompiledPattern::compile("[digt*4]"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn zero_count_is_rejected() {
        assert!(matches!(CompiledPattern::compile("[digit*0]"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn leading_zero_count_is_rejected() {
        assert!(matches!(CompiledPattern::compile("[digit*08]"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn oversized_count_is_rejected() {
        assert!(matches!(CompiledPattern::compile("[digit*65]"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn missing_count_digits_points_at_the_gap_after_star() {
        // The error column must point where the digits belong (right after '*'), not at '*' itself.
        match CompiledPattern::compile("[digit*]") {
            Err(CrackError::Pattern(msg)) => assert!(msg.contains("column 8"), "got: {msg}"),
            other => panic!("expected a Pattern error, got {other:?}"),
        }
    }

    #[test]
    fn all_zero_count_suggests_one_not_an_empty_count() {
        // [digit*00] must never suggest the invalid [digit*] — it should suggest [digit*1].
        match CompiledPattern::compile("[digit*00]") {
            Err(CrackError::Pattern(msg)) => assert!(msg.contains("[digit*1]"), "got: {msg}"),
            other => panic!("expected a Pattern error, got {other:?}"),
        }
    }

    #[test]
    fn dangling_backslash_is_rejected() {
        assert!(matches!(CompiledPattern::compile("RAVI\\"), Err(CrackError::Pattern(_))));
        assert!(matches!(CompiledPattern::compile("RAVI\\n"), Err(CrackError::Pattern(_))));
    }

    #[test]
    fn no_variables_is_error() {
        assert!(matches!(CompiledPattern::compile("RAVI1234"), Err(CrackError::NoVariables)));
    }

    #[test]
    fn human_count_groups() {
        assert_eq!(human_count(1_000_000), "1,000,000");
        assert_eq!(human_count(100), "100");
    }
}
