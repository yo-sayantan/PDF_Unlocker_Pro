# 🔓 PDF Unlocker Pro — UI Polish & Pattern Aliases (v6.3)

An ergonomics and motion pass on top of the performance work — no engine/API behavior changes
beyond the new pattern-syntax aliases.

## ✨ New
- **Animated theme switch.** Flipping light/dark now spreads a radial reveal out of the sun/moon
  button via the View Transitions API, instead of the whole page just snapping to the new colours.
  Falls back to a plain colour fade on older browsers, and to an instant switch (no motion at all)
  when the OS asks for reduced motion.
- **Short pattern-class aliases.** `[d]`, `[l]`, `[up]`, `[lo]`, `[w]`, `[s]`, `[x]` now work
  anywhere `[digit]`, `[letter]`, `[upper]`, `[lower]`, `[alnum]`, `[symbol]`, `[any]` did — a long
  pattern with many blanks can be typed compactly. Supported identically in the Rust engine and the
  web UI's pattern helper.

## 🎨 Changed
- **Merged header.** The brand row and the Unlock/Lock toggle now live in one sticky glass panel
  instead of two separately-floating bars, so only the workspace below ever scrolls.
- Header action buttons and the inactive mode tab get a subtle hue-wash hover tint; touch targets
  enlarged slightly. Footer badge text shortened to "Sayantan.dev"; background blur restored.

## 🧹 Repo hygiene
- Untracked `web/dist/` (build output — already `.gitignore`d but still committed from before; the
  Docker image rebuilds it fresh) and added `.vscode/` to `.gitignore`.

---

# 🔓 PDF Unlocker Pro — Performance & Hardening (v6.2)

A focused pass on **speed under real conditions** and several correctness fixes surfaced by a full
code-vs-docs audit. See [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) for the complete performance guide.

## ⚡ Performance
- **Bounded concurrency (admission control).** Each crack saturates every CPU core, so running several
  at once used to thrash — *N* jobs spawned *N × cores* threads. A process-wide semaphore now caps
  concurrent cracks (env `MAX_ACTIVE_JOBS`, default `1`); extra jobs queue instead of collapsing
  throughput. This was the single biggest real-world slowdown.
- **R6 (AES-256) allocation churn removed.** The hardened-hash loop (`hash_r6`) allocated ~190 heap
  buffers *per candidate*; it now reuses two scratch buffers across all 64+ rounds — far less allocator
  traffic and no cross-core allocator contention on the modern default handler.
- **Hardware AES on ARM.** A new [`.cargo/config.toml`](.cargo/config.toml) enables the ARMv8 AES
  instructions (`--cfg aes_armv8`) on aarch64 (Apple Silicon, AWS Graviton) — **5–10× faster R6
  recovery** there, with safe software fallback. x86-64 already used AES-NI at runtime.
- **Lighter frontend.** Vendor libraries (React, Motion) are code-split into separately-cached chunks,
  and the workspace's heavy panels are memoized so a running job no longer re-renders the whole page
  ~7×/second.

## 🛠 Correctness fixes
- **Compatibility engine + AES-256 trap fixed.** The "Safe/Compatibility" engine routed every guess
  through lopdf's `decrypt()`, which **cannot decrypt AES-256** — so it would silently *never* find an
  AES-256 password, even the correct one. AES-256 now always uses the fast crypto verifier, regardless
  of the engine toggle.
- **Retention overflow guarded.** `retention_minutes` is clamped (≤ 1 year) so the cleanup reaper's
  `minutes × 60` can't overflow.
- **CI release pipeline fixed.** The workflows built a binary name the manifest never produces
  (`pdf_unlocker` vs `pdf-unlocker`) and omitted the `desktop`/`gui` features, so release artifacts
  never built. Corrected to build the real desktop binary per platform.
- Dropped an unused dependency (`cbc`) and refreshed the docs to match the shipped build profile.

## 📎 Known limitation made explicit
- **AES-256 (R5/R6) recovers the password but cannot emit a decrypted copy** — lopdf 0.32 can't
  re-serialise AES-256. You get the password (copy it and open the file yourself); the "download
  decrypted file" step is RC4/AESV2 only. This is now documented, not just implied.

---

# 🔓 PDF Unlocker Pro — Web Edition (v6.0)

A ground-up remodel from a desktop CLI/GUI into a full self-hosted **web application**, with a second
tool (locking) and a far faster engine.

## 🌐 Web application
- **React 19 + Vite + Tailwind v4 + Motion** frontend in an Apple "Liquid Glass" design language (dark-mode default), served by a new **Axum + Tokio** Rust server. One-command **Docker Compose** deploy.
- **Single-window, two-column** UX: inputs on the left, a live status console on the right — nothing vanishes mid-process. Distinct cool/warm identities for Unlock vs Lock. Finished floating glass header + footer.

## ⚡ Engine: much faster, correctness fixes
- **Clone-free verification** — extracts `/Encrypt` once and verifies each candidate with pure crypto (MD5+RC4 for R2–R4/AESV2, SHA+AES for R5/R6), eliminating the per-guess full-document clone.
- **Allocation-free RC4 hot loop**, **per-job rayon pool** (fixed a once-per-process `build_global` bug), **u128** checked combination math (fixed silent `u64` overflow).
- The **Compatibility (Safe) engine** toggle now actually works; **owner-only PDFs** are detected instead of searched forever.

## 🔒 New: PDF locking
- Encrypt any PDF with **AES-256** via `qpdf` (password passed through a private temp file, never argv).

## 💡 New: guidance & usability
- **Suggestion Centre** with real-world password formats per document type (bank, credit-card, ITR-V, Aadhaar, Form 16, demat, payroll, EPF, insurance, utility, PNR…).
- **Cementing** known characters (incl. a `\` escape for literal `n/c/a/x`), live combination/time preview, handler-aware estimates.
- **Browser upload & download**, **History** (keeps original + processed per file, dedup, last 5 → 50), **toasts** (bottom-right), **Reset** + nuclear **Stop all**, and a **UI-editable config** (workers, effort, engine, limits, search-space cap, history size).

---

# 🔓 PDF Unlocker - Automated Edition (v5.0)

## ☁️ Automated Cross-Platform Builds
- **GitHub Actions Integration**: Added a full CI/CD pipeline (`.github/workflows/release.yml`).
- **Auto-Release**: Pushing a tag (e.g., `v5.0`) to GitHub now automatically builds optimized binaries for:
    - 🪟 Windows (`.exe`)
    - 🍎 macOS (Universal Binary)
    - 🐧 Linux (ELF Binary)
- **Zero-Setup Running**: Users on macOS and Linux can now download the pre-compiled binary from GitHub Releases and run it immediately—**no Rust installation required**.

---

# 🔓 PDF Unlocker - Optimized Edition (v4.1)

## 📦 Build Optimizations
- **Reduced Binary Size**: Debug symbols are now automatically stripped from the release binary, resulting in a significantly smaller executable.
- **Cleaner Workspace**: Disabled incremental compilation for release builds to minimize the number of intermediate folders and files generated in the `target` directory.
- **Production Ready**: The build process is now tuned for efficient, standalone distribution.

---

# 🔓 PDF Unlocker - Universal Edition (v4.0)

## 🌍 Cross-Platform Support
- **MacOS & Linux**: Now fully compatible! Run the application natively on macOS and Linux terminals.
- **Universal Binary**: The same codebase now smartly adapts to the operating system it's running on.

## 🖥️ Terminal User Interface (TUI)
- **Rich Dashboard**: For non-GUI environments (and Windows CLI), a beautiful new terminal dashboard has been added.
- **Visual Feedback**: Features real-time progress bars, speed stats (attempts/sec), and status logs directly in your terminal.
- **Grid Layout**: New organized grid design displays Target File, Pattern, and Engine stats clearly.
- **Interactive**: Clean, responsive interface powered by `ratatui`.

## ⚡ CLI & GUI Hybrid
- **Windows**: Best of both worlds. Run normally for the classic Native GUI, or run with arguments to instantly switch to the high-performance CLI/TUI mode.
- **Command Line Arguments**: Added support for standard arguments:
  - `-i` / `--input`: Path to PDF file.
  - `-p` / `--pattern`: Password pattern.
  - `-t` / `--threads`: Number of threads (Optional, default: 150).

---

# 🔓 PDF Unlocker - Professional (v3.1)

## 💎 Pro Branding & Visuals
- **Application Icon**: The executable now features a native, high-quality icon (`.ico`), making it look professional in Windows Explorer and the Taskbar.
- **Pro Badge**: Introducing a "Verified Pro" gold shield badge in the UI header to signify the professional edition status.
- **Taskbar Integration**: The application window now correctly displays the custom icon in the taskbar and title bar.

## 🛠 Polish & Fixes
- **Resource Management**: Optimized how image assets (Logo, Badge, Icon) are loaded and embedded.
- **Build System**: integrated `winres` for native Windows resource compilation, ensuring proper metadata and icon embedding in the final binary.
- **Layout Refinements**: Adjusted header metrics to perfectly balance the Logo (left) and Pro Badge (right).

---

# 🔓 PDF Password Unlocker - Professional (v3.0)
- **New Logo Integration**: Added a custom, professional lock logo for stronger branding identity.
- **Enhanced Typography**: Upgraded all fonts to larger, clearer Segoe UI weights for better readability.
- **Spacious Layout**: Expanded window dimensions and improved spacing to prevent clutter.
- **Visual Cues**: Added color-coded unicode indicators to buttons (Start, Stop) for intuitive usage.
- **Clear Logs**: Implemented a "CLEAR" button to easily reset the system activity log.

## ✨ Features
- **Inline Configuration**: Restructured input fields for threads and patterns to be inline with labels.
- **Improved Guides**: Added detailed, non-intrusive pattern syntax guides directly on the main interface.
- **Dynamic Threading**: Increased supported thread count recommendation in UI hints (up to 600).
- **Log History**: System logs now append history rather than overwriting, allowing users to track multiple operations.

## 🚀 Performance & Stability
- **Stable Native Buttons**: Reverted to standard native button text stability to prevent crashes while maintaining visual distinction.
- **Thread Safety**: Enhanced thread management for starting and stopping the cracking engine.

*The Professional Edition represents a significant leap in usability and aesthetics.*

---

# 🔓 PDF Password Unlocker - Elite Edition (v2.0)
- **Premium User Interface**: Completely redesigned with a modern, clear, and professional layout.
- **Progress Tracking**: Added a real-time progress bar to visualize the cracking status.
- **Stop Control**: New "STOP" button allows safely halting the engine at any time.
- **Smart Hints**: Added explicit guide for pattern length matching (`length must match exact password length`).
- **Log Console**: Integrated real-time system activity log with scrollable history.
