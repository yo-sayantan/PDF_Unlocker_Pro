<div align="center">

<img src="assets/logo1.png" alt="PDF Unlocker Pro logo" width="120" />

# 🔓 PDF Unlocker Pro

### A fast, self-hosted web app to **recover** forgotten PDF passwords and **protect** PDFs with AES-256 — all in your browser, all on your own machine.

[![version](https://img.shields.io/badge/version-6.3.0-6366f1)](RELEASE_NOTES.md)
[![engine](https://img.shields.io/badge/engine-Rust%20%2B%20Axum-orange)](#-architecture)
[![ui](https://img.shields.io/badge/UI-React%2019%20%2B%20Vite%20%2B%20Tailwind-blue)](#-architecture)
[![deploy](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED)](#-quick-start-docker)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

</div>

> **Authorised use only.** This tool is for recovering passwords to PDFs **you own or are permitted to access**.
> It is a pattern-based recovery aid — not a tool for defeating protection on files you have no right to open.

---

## 📑 Contents

**[What it does](#-what-it-does)** · **[Why it's powerful](#-why-its-powerful)** · **[Feature highlights](#-feature-highlights)** · **[Quick start](#-quick-start-docker)** · **[How to use](#-how-to-use)** · **[Configuration](#-configuration)** · **[Architecture](#-architecture)** · **[Development](#-local-development)** · **[Security](#-security-and-authorised-use)** · **[Roadmap](#-known-limitations-and-roadmap)**

---

## ✨ What it does

PDF Unlocker Pro is two tools in one polished, single-window interface:

| | 🔓 **Unlock** | 🔒 **Lock** |
|---|---|---|
| **Goal** | Recover a protected PDF's password | Encrypt a PDF with a password |
| **How** | Multi-threaded pattern search with a clone-free crypto engine | AES-256 via `qpdf` |
| **You give** | The password *format* (and anything you already know) | A password |
| **You get** | The password + the decrypted file | The encrypted file |

Everything runs locally — files never leave your machine, and are stored on local disk (cloud-swappable later).

## ⚡ Why it's powerful

Most "PDF crackers" re-open and re-parse the entire document for **every** password they try. PDF Unlocker Pro doesn't:

- **Clone-free verification.** It reads the file's `/Encrypt` dictionary **once**, then tests each candidate with raw cryptography — MD5 + RC4 for revisions 2–4 (and AESV2), SHA-256 + AES for R5/R6. No per-guess document clone means **orders of magnitude** less work per attempt.
- **Every core, all the time.** A per-job thread pool fans the search across all CPU cores with an allocation-free inner loop. On a modern machine, RC4-protected PDFs are tested at **hundreds of thousands of candidates per second**.
- **Overflow-safe sizing.** Combination counts use 128-bit integers, so an enormous pattern is *measured and refused up front* instead of silently wrapping around and "finishing" wrongly.
- **The search you don't run is free.** *Cementing* the characters you already know (your name, PAN, a date prefix) removes them from the search space entirely — turning a ~73-million `[letter*4][digit*4]` into a 10,000-try `RAVI[digit*4]`.

> The result: realistic, same-session recovery for the formats real-world documents actually use — not a theoretical brute-forcer that would run for years.

## 🚀 Feature highlights

**Recovery engine (the core)**
- ⚡ **Clone-free verification** — reads the `/Encrypt` dictionary once and tests each candidate with pure crypto (MD5+RC4 for revisions 2–4 / AESV2, SHA+AES for R5/R6). No per-guess document clone — *orders of magnitude* faster than the naïve approach.
- 🧵 **Multi-threaded** — a per-job thread pool uses every CPU core; allocation-free hot loop.
- 🎯 **Pattern search** — describe the password by typing known characters as-is and wrapping each unknown part in a blank like `[digit]` or `[digit*4]`. Six classes available, including a dedicated **symbol** class for `@ # . ! -` and the rest.
- 🧯 **Owner-only detection** — if a file opens with an empty password (owner-restricted), it tells you instead of searching forever.

**Guidance that makes recovery realistic**
- 💡 **Suggestion Centre** — pick a document type (bank statement, credit-card statement, **ITR-V / Income-Tax**, Aadhaar, Form 16, demat/CAS, payroll, EPF, insurance, utility, ticket/PNR…) and get the password formats those files actually use.
- 🔢 **Live preview** — combination count and a worst-case time estimate as you type.
- 📌 **Cementing** — know part of the password? Type it in, exactly as it is; it's locked and not searched. Letters, digits and symbols are always literal outside `[ ]` — no escaping needed.

**The experience**
- 🖥️ **Single-window, two-column** layout — inputs on the left, a live status console on the right. Nothing ever disappears mid-process.
- 🎨 **Distinct identities** — cool indigo for Unlock, warm orange for Lock, each with its own tinted, lightly-textured workspace (Apple "Liquid Glass" material, dark-mode default).
- 📊 **Smooth progress bar** with live attempts/sec, percentage and elapsed time.
- 🗂️ **History** — every finished job keeps its original **and** processed file for later download (one entry per file; a success is never overwritten by a later failure). Shows the last 5, expandable to 50.
- 🔔 **Toasts** — outcomes and errors appear as unobtrusive bottom-right notifications.
- 🛑 **Nuclear "Stop all"** kill switch and a **Reset** button in the header.
- ⚙️ **UI-editable settings** — workers, speed/effort, engine mode, upload limit, search-space cap, retention, history size — saved server-side.
- 🐳 **One-command Docker deploy.**

---

## 🚀 Quick start (Docker)

```bash
docker compose up --build
```

Open **http://localhost:5080**. Uploads, decrypted/encrypted outputs, your settings and your history live on the
`pdf_storage` Docker volume, so they survive restarts.

> **Behind a TLS-inspecting corporate proxy?** If `cargo` fails to reach crates.io during the build with a
> *"self signed certificate"* error, drop your corporate root CA into `certs/corporate-ca.crt` and rebuild —
> see [`certs/README.md`](certs/README.md). On a normal network, leave `certs/` empty.

---

## 📖 How to use

### 🔓 Unlocking a PDF

1. **Upload** the protected PDF (drag & drop or click). It's analysed instantly — you'll see the encryption type and page count.
2. **Describe the password** using the pattern grammar below, or click a ready-made format from the **Suggestion Centre** at the bottom.
3. **Cement what you know** — type any known characters directly, exactly as they are; only the bracketed blanks are searched.
4. Press **Start cracking**. Watch live progress in the right-hand console.
5. On success, **reveal/copy** the password and **download** the decrypted PDF. It's also kept in **History**.

### 🔒 Locking a PDF

1. Switch to the **Lock** tab.
2. **Upload** an (unprotected) PDF.
3. **Choose a password** (with a strength meter and confirm field).
4. Press **Lock PDF** → **download** the AES-256 encrypted copy. Already-protected files are rejected with guidance.

### 🔑 Pattern guide — "Bracketed Blanks"

Type the password exactly as you know it — every bare letter, digit and symbol (`@ # . ! -` and the
rest) is taken **literally**, with no escaping, ever. For the parts you *don't* know, wrap a class
name in square brackets: `[digit]` searches one digit, `[digit*4]` searches four. `[`, `]` and `\`
are the only special characters; to use one literally, write `\[`, `\]` or `\\`.

| Blank | Means | Set | Size |
|:---:|---|---|:---:|
| `[digit]` | one digit | `0–9` | 10 |
| `[letter]` | one letter, either case | `a–z A–Z` | 52 |
| `[upper]` / `[lower]` | one letter, a known case | `A–Z` / `a–z` | 26 |
| `[alnum]` | one letter or digit (no symbols) | `0–9 a–z A–Z` | 62 |
| `[symbol]` | one special character | `@ # . ! -` and the rest | 33 |
| `[any]` | any printable character | digits, letters, symbols | 95 |

Add `*N` to repeat a blank — `[digit*4]` is four digits, not four separate blanks. Examples:

| You know… | Pattern | Searches |
|---|---|---|
| 4-digit PIN | `[digit*4]` | 10,000 |
| Password starts `1990`, ends in 4 digits | `1990[digit*4]` | 10,000 |
| Name is `RAVI`, then a 4-digit date | `RAVI[digit*4]` | 10,000 |
| Name is `RAVI`, a symbol, then a 4-digit date | `RAVI[symbol][digit*4]` | 330,000 |
| A known suffix (e.g. "ab") | `[digit*4]ab` | 10,000 — no escaping needed |

> 💡 **Cementing is the superpower.** A bank format like "name + DOB" is `[letter*4][digit*4]` (~73
> million). Type your actual initials — `RAVI[digit*4]` — and it collapses to **10,000**. The more
> you know, the faster it finishes.

### 📄 Common document formats (Suggestion Centre)

| Document | Typical formats |
|---|---|
| Bank statement | `[letter*4][digit*4]` · `[letter*4][digit*8]` · `[digit*8]` · 12/16-digit account · mobile |
| Credit-card statement | `[letter*2][digit*4]` · `[letter*4][digit*4]` · `[letter*4][digit*6]` · last-4 · DOB |
| ITR-V / Income-Tax | PAN lowercase (`[lower*5][digit*4][lower]`) + DOB (`[digit*8]`) |
| Aadhaar / e-Aadhaar | Name in CAPS + birth year — `[upper*4][digit*4]` |
| Demat / Mutual-fund (CAS) | PAN (uppercase) · DOB |
| Form 16 / payroll / EPF | PAN · name + DOB · employee code |
| Ticket / boarding pass | PNR — `[alnum*6]` · 10-digit rail PNR |

---

## 🔧 Configuration

Everything is editable from the **⚙ Settings** panel and saved to `${STORAGE_DIR}/config.json`:

| Setting | Meaning |
|---|---|
| **Effort** (low / balanced / max) | Speed ⇄ CPU-utilisation trade-off |
| **Engine** (fast / compatibility) | Clone-free crypto verifier, or the slower lopdf fallback |
| **Worker threads** | `0` = auto (all cores), or a fixed count |
| **Max upload size** | Rejects larger files |
| **Max search space** | Refuses patterns bigger than this (never-finishing guard) |
| **History size** | How many recent jobs (per tool) to keep with their files |
| **Keep job files for** | Auto-cleanup window for finished job working files |

Tracked defaults live in [`config/pdf-unlocker.config.json`](config/pdf-unlocker.config.json).

**Server env vars (performance):** `MAX_ACTIVE_JOBS` caps concurrent recovery jobs (default `1` — one
job already uses every core, so raising it only helps with many spare cores). On **ARM** (Apple
Silicon, Graviton) the build auto-enables hardware AES for a 5–10× faster AES-256 path. See
**[`docs/PERFORMANCE.md`](docs/PERFORMANCE.md)** for the full tuning guide and the `target-cpu` option.

## 🧱 Architecture

```
Browser — React 19 · Vite · Tailwind v4 · Motion (Liquid-Glass UI)
   │  /api/analyze · /api/jobs + SSE progress · /api/download
   │  /api/lock · /api/history · /api/config
   ▼
Axum + Tokio server (Rust)
   ├─ engine.rs      pattern expansion + parallel search (per-job rayon pool)
   ├─ pdf_crypto.rs  clone-free candidate verification (MD5+RC4 / SHA+AES)
   ├─ server/lock.rs AES-256 encryption via qpdf (subprocess, password via @argfile)
   ├─ server/history.rs  durable per-file history (original + processed)
   └─ local-disk storage: storage/uploads · outputs · history · scratch   (cloud-swappable)
```

Deep-dive docs live in [`docs/`](docs/): **[PERFORMANCE](docs/PERFORMANCE.md)** ·
[ARCHITECTURE](docs/ARCHITECTURE.md) · [SYSTEM-DESIGN](docs/SYSTEM-DESIGN.md) ·
[FEATURE-ANALYSIS](docs/FEATURE-ANALYSIS.md) · [REQUIREMENTS](docs/REQUIREMENTS.md).

## 💻 Local development

```bash
# backend (needs Rust)              # frontend (hot reload, proxies /api → :5080)
cargo run --bin pdf-unlocker-server     cd web && npm install && npm run dev
```

Production build: `cd web && npm run build` then `cargo build --release`.

The original **CLI / terminal UI / Windows GUI** still build on the same fast engine:
`cargo build --release --features desktop` (add `gui` on Windows).

## 🔒 Security and authorised use

- Uploaded PDFs are untrusted input: keyed by opaque UUIDs (no path traversal), size-limited, isolated per job, auto-removed; the server runs as a non-root user in Docker.
- Lock passwords are passed to `qpdf` via a private temp file, never on the command line (never visible in `ps`).
- Use this only for PDFs you own or are authorised to recover. See [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) → *Authorised-use & ethics*.

## 🧭 Known limitations and roadmap

- Password *verification* is spec-faithful but should be validated against a known-answer corpus of real encrypted PDFs (R2–R6) — the recommended next hardening step.
- Owner-password **recovery** (Algorithm 7 vs `/O`) is detected but not yet brute-forced — only the user/open password is searched.
- **AES-256 (R5/R6): the password is recovered, but a decrypted *copy* can't be produced** — lopdf 0.32
  cannot re-serialise AES-256, so the "download decrypted file" step is RC4/AESV2 only. Copy the
  recovered password and open the file yourself. (The search itself is fully supported and fast.)
- Designed for single-user / single-tenant local use (no built-in auth or multi-tenant job scheduler).

## 📄 License

MIT — see [LICENSE](LICENSE). Built by Sayantan Biswas.

📜 **Version history:** see [CHANGELOG.md](CHANGELOG.md) for the structured release-by-release changelog (v1.0 → v6.3), or [RELEASE_NOTES.md](RELEASE_NOTES.md) for the original narrative detail.
