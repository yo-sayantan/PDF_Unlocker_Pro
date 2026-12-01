# Changelog

All notable changes to PDF Unlocker Pro are documented here. This file follows semantic versioning
(`MAJOR.MINOR.PATCH`). The project's real, published GitHub tags jumped straight from `v5.0` to
`v6.0` for the General Availability web rewrite — this changelog follows those actual tags rather
than resetting to `1.0.0`, so every version number below matches a real tag you can check out.

> **Note on history.** The project shipped eight releases before this changelog existed, tagged
> ad-hoc on GitHub as `v1.0`, `v1.1`, `v2.0`, `v3.0`, `v3.1`, `v4.0`, `v4.1`, `v5.0`. Those tags are
> kept exactly as originally published — nothing on GitHub is renamed or deleted. The table below
> maps each one onto semver as **pre-6.0 development releases**, in the order they actually shipped,
> so the full story reads cleanly from the very first build to today's v6.3 release.

| Semver | Original tag | Date | Headline |
|---|---|---|---|
| [0.1.0](#010---2026-01-10) | `v1.0` | 2026-01-10 | First stable release — the multi-threaded engine |
| [0.2.0](#020---2026-01-10) | `v2.0` *(also re-tagged `v1.1`)* | 2026-01-10 | Elite Edition — progress bar, stop control |
| [0.3.0](#030---2026-01-10) | `v3.0` | 2026-01-10 | Professional — brand-new UI/UX |
| [0.4.0](#040---2026-01-10) | `v3.1` | 2026-01-10 | Pro branding & icons |
| [0.5.0](#050---2026-01-11) | `v4.0` | 2026-01-11 | Universal Edition — macOS/Linux + TUI |
| [0.6.0](#060---2026-01-11) | `v4.1` | 2026-01-11 | Optimized build edition |
| [0.7.0](#070---2026-01-11) | `v5.0` | 2026-01-11 | Automated cross-platform CI/CD releases |
| [6.0.0](#600---2026-12-01) | `v6.0` | 2026-12-01 | General Availability — Web Edition & Performance Hardening |
| [6.1.0](#610---2026-12-01) | `v6.1` | 2026-12-01 | Repo hygiene — untracked `node_modules`/`.claude` |
| [6.2.0](#620---2026-12-01) | `v6.2` | 2026-12-01 | Default port moved to 5080 |
| [**6.3.0**](#630---2026-12-01) | *(new)* | 2026-12-01 | **Animated theme switch, merged header, pattern aliases** |

---

## [6.3.0] - 2026-12-01

A UI-polish and ergonomics pass: no engine/API behavior changes beyond the pattern-syntax aliases.

### ✨ Added
- **Animated theme switch.** Toggling light/dark now spreads a radial reveal out of the sun/moon
  button via the View Transitions API (`web/src/lib/themeTransition.ts`, ported from the jira-board
  project), with a plain colour-fade fallback on browsers without it and no motion at all when the
  OS asks for reduced motion.
- **Short pattern-class aliases.** `[d]`, `[l]`, `[up]`, `[lo]`, `[w]`, `[s]`, `[x]` now parse
  identically to `[digit]`, `[letter]`, `[upper]`, `[lower]`, `[alnum]`, `[symbol]`, `[any]` in both
  the Rust engine (`src/engine.rs`) and its TypeScript mirror (`web/src/lib/patterns.ts`), so a long,
  multi-blank pattern can be typed compactly without losing the full word as the canonical form the
  UI always inserts.

### 🎨 Changed
- **Merged sticky header.** The brand row and the Unlock/Lock mode toggle are now one sticky glass
  panel (`Header` takes the toggle as `children`) instead of two separately-floating bars — only the
  workspace below scrolls, and the gap between them is gone.
- Header action buttons (History, Reset, theme, Settings) get a `hue-wash` hover tint; the inactive
  mode-toggle tab gets its own hover wash; icons and touch targets enlarged slightly for easier hits.
- Footer: subtle background blur added back behind the tagline; the "built by" badge text shortened
  from "Built by Sayantan Biswas" to "Sayantan.dev".

### 🧹 Repo hygiene
- Untracked `web/dist/` (the Vite build output) — it was still committed despite already being
  `.gitignore`d from a previous cleanup pass; the Docker image builds it fresh on every image build,
  so the committed copy was dead weight that silently drifted out of sync with source.
- Added `.vscode/` to `.gitignore`.

## [6.2.0] - 2026-12-01
_Tagged `v6.2`._

### Fixed
- Default bind port moved from `5000` to **`5080`** — `5000` collides with macOS AirPlay Receiver and
  the common Flask dev-server default; `8xxx` ports were avoided too, as they're common scan/attack
  targets. Updated in `BIND_ADDR`, `docker-compose.yml`, the Dockerfile healthcheck, the Vite dev
  proxy, and all docs.

## [6.1.0] - 2026-12-01
_Tagged `v6.1`._

### Fixed
- Removed `web/node_modules` (~4,200 files) and `.claude/` — both had been accidentally committed —
  from version control.

## [6.0.0] - 2026-12-01
_Tagged `v6.0` — "General Availability: Web Edition & Performance Hardening"._

The project's General Availability release: a ground-up remodel from a Windows-only desktop tool
into a self-hosted **web application** with a second tool (PDF locking), a far faster recovery
engine, a full audit-driven performance and correctness pass, and complete documentation. This is
the first release considered feature-complete and production-ready.

### 🌐 Added — Web application
- **React 19 + Vite + Tailwind v4 + Motion** frontend in an Apple "Liquid Glass" design language
  (dark-mode default), served by a new **Axum + Tokio** Rust server. One-command Docker Compose deploy.
- Single-window, two-column UX — inputs on the left, a live status console on the right. Distinct
  cool/warm identities for Unlock vs. Lock.
- **PDF locking** — encrypt any PDF with AES-256 via `qpdf` (password passed through a private temp
  file, never on the command line).
- **Suggestion Centre** — real-world password formats for a dozen document types (bank statements,
  credit cards, ITR-V, Aadhaar, Form 16, demat/CAS, payroll, EPF, insurance, utility bills, PNRs…),
  with live combination-count and worst-case time estimates.
- **Cementing** — type the part of a password you already know (including an escaped literal
  `n`/`c`/`a`/`x`) and only the rest is searched.
- Browser upload & download, **History** (original + processed file per job, deduplicated, last 5 →
  50), bottom-right toast notifications, a **Reset** button and a nuclear **"Stop all"** kill switch
  that genuinely cancels a running job server-side, and a UI-editable runtime configuration.

### ⚡ Added — Performance engine
- **Clone-free candidate verification** (`src/pdf_crypto.rs`) — reads the `/Encrypt` dictionary once
  and verifies each password candidate with pure cryptography (MD5+RC4 for revisions 2–4/AESV2,
  SHA+AES for R5/R6), instead of cloning and re-decrypting the whole document per guess.
- **Multi-threaded search** via a per-job `rayon` pool; `u128` overflow-checked combination counting;
  owner-only-password detection (so the engine doesn't search forever against an unopenable target).
- **Bounded concurrency (admission control)** — a process-wide semaphore (`MAX_ACTIVE_JOBS`, default
  1) so simultaneous recovery jobs queue instead of each spawning a full-core thread pool and
  thrashing every other job's throughput. The single biggest real-world speed fix in this release.
- **R6 (AES-256) allocation churn removed** — the hardened-hash routine reuses two scratch buffers
  across all 64+ rounds instead of allocating ~190 heap buffers per candidate.
- **Hardware AES on ARM** — `.cargo/config.toml` enables the ARMv8 AES instructions on aarch64
  (Apple Silicon, AWS Graviton) for a 5–10× faster AES-256 path, with safe software fallback.
- **Frontend performance** — vendor code-splitting (React/Motion cached separately from app code) and
  memoized workspace panels, so a running job no longer re-renders the whole page ~7×/second.
- Full tuning guide and cost model in the new **[`docs/PERFORMANCE.md`](docs/PERFORMANCE.md)**.

### 🛠 Fixed
- **AES-256 "Compatibility/Safe" engine silently never found the password.** It routed every
  candidate through the legacy `lopdf` decrypt path, which cannot decrypt AES-256 — so a search would
  run to completion and fail even with the correct password. AES-256 now always uses the fast
  verifier, regardless of the engine toggle.
- `retention_minutes` is now clamped so the cleanup reaper's `minutes × 60` can't overflow.
- The GitHub Actions release workflows built a binary name the project manifest never produces
  (`pdf_unlocker` vs. the real `pdf-unlocker`/`pdf-unlocker-server`) and omitted the required Cargo
  features, so release artifacts never actually built — corrected on both workflows.
- Dropped an unused dependency (`cbc`); documentation corrected to match the real build profile,
  binary names, and environment variables (several had drifted from the shipped code).

### 📎 Known limitation (now documented explicitly)
- **AES-256 (R5/R6): the password is recovered, but a decrypted copy can't be produced.** The
  `lopdf` 0.32 library used to re-serialise the output cannot write AES-256 — this is a dependency
  limitation, not a bug. Copy the recovered password and open the file with it yourself.
- Owner-password recovery (`/O`, Algorithm 7) is detected but not yet brute-forced — only the
  user/open password is searched.
- The original CLI / terminal UI / Windows GUI remain fully supported on the same engine
  (`--features desktop`, add `gui` on Windows) — unchanged behaviour, same `-i/-p/-t` flags.

---

## [0.7.0] - 2026-01-11
_Originally tagged `v5.0` — "Automated Cross-Platform Builds"._

### Added
- Full CI/CD pipeline (`.github/workflows/release.yml`): pushing a `v*` tag automatically builds
  optimized binaries for Windows (`.exe`), macOS (universal), and Linux (ELF).
- Zero-setup running — macOS/Linux users could download a pre-compiled binary from GitHub Releases
  with no local Rust toolchain required.

## [0.6.0] - 2026-01-11
_Originally tagged `v4.1` — "Optimized Build Edition"._

### Changed
- Release binaries now strip debug symbols for a significantly smaller executable.
- Disabled incremental compilation for release builds, reducing `target/` clutter.
- Build process tuned for efficient, standalone distribution.

## [0.5.0] - 2026-01-11
_Originally tagged `v4.0` — "Universal Edition"._

### Added
- Native macOS/Linux compatibility — the same codebase now adapts to its host OS.
- A rich **Terminal User Interface** (`ratatui`) for non-GUI environments and Windows CLI: live
  progress bars, attempts/sec, and a grid layout for target file, pattern, and engine stats.
- CLI arguments `-i`/`--input`, `-p`/`--pattern`, `-t`/`--threads` (default 150) — Windows keeps the
  native GUI by default but can switch to CLI/TUI mode via arguments.

## [0.4.0] - 2026-01-10
_Originally tagged `v3.1` — "Pro Branding & Icons"._

### Added
- Native high-quality `.ico` application icon (Explorer/Taskbar) and a "Verified Pro" badge in the
  UI header; taskbar/title-bar icon integration.

### Changed
- `winres`-based native Windows resource compilation for proper binary metadata; optimized asset
  loading; header layout rebalanced around the logo and Pro badge.

## [0.3.0] - 2026-01-10
_Originally tagged `v3.0` — "Professional — Brand new UI/UX"._

### Added
- Custom professional lock logo; color-coded start/stop button indicators; a log "CLEAR" button.

### Changed
- Upgraded typography (larger Segoe UI weights), expanded window dimensions and spacing, inline
  thread/pattern configuration fields, pattern-syntax guidance on the main interface, append-only
  (not overwritten) log history, increased recommended thread count (up to 600).

### Fixed
- Reverted to stable native button rendering to prevent a crash while keeping visual distinction;
  hardened thread start/stop management.

## [0.2.0] - 2026-01-10
_Originally tagged `v2.0` — "Elite Edition UI overhaul" (and re-published, unchanged, as `v1.1`)._

### Added
- Completely redesigned, modern UI; a real-time progress bar; a "STOP" button to safely halt the
  engine mid-run; an explicit pattern-length guide; a scrollable real-time activity log.

### Changed
- Refined multi-threading for smoother UI responsiveness under load; switched to a native timer for
  accurate progress.

### Fixed
- UI text corruption and button-sizing issues; layout "crunching" on high-DPI displays; clearer
  error/status feedback.

## [0.1.0] - 2026-01-10
_Originally tagged `v1.0` — the first stable production release._

### Added
- High-performance multi-threaded cracking engine (`rayon`)-powered.
- Pattern-matching guide (`n`/`c`/`a`/`x` placeholders) for targeted recovery.
- A clean, native Windows interface with real-time status updates and detailed attempt logging.

### Changed
- Cracking logic extracted into a dedicated module for scalability; release builds use Link-Time
  Optimization (LTO); UI updates made thread-safe via `nwg::Notice`.

[6.3.0]: https://github.com/yo-sayantan/PDF_Unlocker_Pro/releases/tag/v6.3
[6.2.0]: https://github.com/yo-sayantan/PDF_Unlocker_Pro/releases/tag/v6.2
[6.1.0]: https://github.com/yo-sayantan/PDF_Unlocker_Pro/releases/tag/v6.1
[6.0.0]: https://github.com/yo-sayantan/PDF_Unlocker_Pro/releases/tag/v6.0
