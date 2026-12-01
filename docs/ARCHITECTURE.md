# PDF Unlocker Pro — Architecture Overview

> **Status:** Target design for the web remodel · **Date:** 2026-11-30 · **Audience:** read this first.
>
> This is the high-level map. For detail, follow the cross-links:
> - [`FEATURE-ANALYSIS.md`](./FEATURE-ANALYSIS.md) — what the product does today vs. what it must do, feature by feature.
> - [`REQUIREMENTS.md`](./REQUIREMENTS.md) — the numbered functional & non-functional requirements the build is held to.
> - [`SYSTEM-DESIGN.md`](./SYSTEM-DESIGN.md) — the engineering detail: API contract, data model, concurrency, algorithms.

---

## 1. The 60-second mental model

PDF Unlocker Pro recovers the password of an **encrypted PDF you own** by brute-forcing a user-supplied
*pattern* rather than a blind dictionary. The user describes the shape of the password — "four known
digits, then six unknown digits" → `1234[digit*6]` — and the engine tries every candidate the pattern
generates until `decrypt()` succeeds.

Today that engine ships as a **desktop tool** (CLI, terminal UI, and a native Windows GUI). The remodel
keeps the Rust engine exactly as the core but wraps it in a **web application**:

```
        ┌──────────────────────── Browser (React 19 SPA) ────────────────────────┐
        │  upload → analyze → choose pattern (hint+legend+preview) → run → download │
        └───────────────────────────────┬─────────────────────────────────────────┘
                                         │  HTTPS: REST (JSON + multipart) + SSE
                                         ▼
        ┌──────────────── Rust server process (Axum on Tokio) ────────────────┐
        │  REST/SSE API  ·  in-memory Job registry  ·  per-job temp store      │
        │                         │ calls                                       │
        │                         ▼                                             │
        │        engine (lib) — lopdf + rayon pattern brute-force              │
        │        also serves the built static frontend from the same binary    │
        └─────────────────────────────────────────────────────────────────────┘
```

One binary serves the API **and** the compiled frontend. A multi-stage Docker image bundles the whole
thing so a single `docker compose up` yields a running web app with no host toolchain.

The three new user-facing capabilities the remodel adds:

1. **Upload** a PDF from the browser (drag & drop or file picker).
2. **Download** the unlocked PDF once the password is found.
3. A **password-format hint system** — an always-visible `n / c / a / x` legend, a live pattern preview
   (combination count + estimated time), and server-side *auto-suggested* patterns from `/api/analyze`.

---

## 2. Where the pieces live (target repository layout)

The existing crate is refactored so the brute-force logic becomes a reusable library, with the three
desktop front-ends and a new server binary all depending on it.

```
PDF_Unlocker_Pro/
├── Cargo.toml                 # workspace-ish crate: lib + multiple [[bin]] targets
├── build.rs                   # Windows resource embedding (unchanged, cfg(windows))
│
├── src/
│   ├── engine.rs              # ★ NEW library core: pattern grammar, combination space,
│   │                          #   parallel crack, progress/cancel hooks. Refactored from cracker.rs —
│   │                          #   no global rayon pool, no hard-coded output path, callback-driven.
│   ├── lib.rs                 # ★ NEW: `pub mod engine;` — makes the crate a library
│   │
│   ├── cracker.rs             # DEPRECATED shim → re-exports engine for the desktop bins (removed once
│   │                          #   cli/gui migrate). Kept transitional so desktop builds never break.
│   ├── cli.rs                 # existing clap + ratatui TUI  (now calls engine)
│   ├── gui.rs                 # existing native Windows GUI   (now calls engine, cfg(windows))
│   ├── main.rs                # existing desktop entrypoint (CLI/TUI/GUI dispatch)
│   ├── main_gui.rs            # existing alternate GUI entry (cfg(windows))
│   │
│   ├── bin/
│   │   └── server.rs          # ★ NEW: Axum/Tokio server entrypoint — build router, bind, serve
│   │
│   └── server/                # ★ NEW: server internals (one module per concern)
│       ├── mod.rs             #   router assembly, shared AppState, middleware stack
│       ├── routes/
│       │   ├── analyze.rs     #   POST /api/analyze
│       │   ├── jobs.rs        #   POST /api/jobs, GET /api/jobs/:id, POST /api/jobs/:id/stop
│       │   ├── events.rs      #   GET  /api/jobs/:id/events  (SSE)
│       │   └── download.rs    #   GET  /api/download/:id
│       ├── registry.rs        #   in-memory Job registry (DashMap) + lifecycle/TTL reaper
│       ├── job.rs             #   Job, JobState, ProgressSnapshot types + progress channel
│       ├── analyze.rs         #   PDF inspection + pattern-hint inference
│       ├── store.rs           #   per-job temp file store (upload in, unlocked out)
│       ├── error.rs           #   AppError → HTTP status mapping
│       └── static_files.rs    #   serve ./web/dist (SPA fallback to index.html)
│
├── web/                       # ★ NEW frontend (React 19 + Vite + TS + Tailwind v4 + motion)
│   ├── index.html
│   ├── package.json
│   ├── vite.config.ts
│   ├── tailwind / styles/     #   design tokens inherited from jira-board (see §5)
│   │   ├── index.css          #   theme tokens, radii, motion-token CSS twins
│   │   ├── glass.css          #   Liquid Glass material
│   │   └── dark.css           #   dark-mode tone lifts
│   └── src/
│       ├── main.tsx
│       ├── App.tsx            #   the single-page flow state machine
│       ├── lib/
│       │   ├── api.ts         #   typed fetch wrappers for every endpoint
│       │   ├── sse.ts         #   EventSource wrapper → progress stream
│       │   ├── pattern.ts     #   client mirror of the pattern grammar (count + est. time)
│       │   └── motion.ts      #   motion tokens (ported from jira-board)
│       └── components/
│           ├── Dropzone.tsx           #   upload (drag & drop + picker)
│           ├── AnalyzePanel.tsx       #   metadata + suggested patterns
│           ├── PatternEditor.tsx      #   input + live preview
│           ├── PatternLegend.tsx      #   always-visible n/c/a/x legend
│           ├── ThreadControl.tsx      #   worker count chip control
│           ├── ProgressView.tsx       #   live attempts / rate / % / phase
│           └── DownloadCard.tsx       #   result + download button
│
├── docker/
│   ├── Dockerfile             # ★ NEW multi-stage: Node builds web/, Rust builds server, slim runtime
│   └── docker-entrypoint.sh   # ★ NEW startup (temp-dir perms, env, exec server)
├── docker-compose.yml         # ★ NEW one-command local deploy
│
├── docs/                      # this suite
│   ├── ARCHITECTURE.md
│   ├── FEATURE-ANALYSIS.md
│   ├── REQUIREMENTS.md
│   └── SYSTEM-DESIGN.md
│
├── assets/                    # existing icon/logo (desktop GUI); web favicon derived from these
└── .github/workflows/         # existing CI; extended to build+publish the server image
```

Legend: **★ NEW** is created by the remodel; everything else exists today and is preserved.

---

## 3. Tech stack & why

### Backend

| Choice | Role | Why |
|---|---|---|
| **Rust (edition 2021)** | whole backend | The engine is already Rust; keeping one language means the HTTP layer can call the engine in-process with zero serialization or IPC. |
| **`lopdf` 0.32** | PDF load / `is_encrypted` / `decrypt` / `save` | Already the engine's dependency; it is the thing being brute-forced. No change. |
| **`rayon` 1.8** | data-parallel candidate search | Already used; saturates all cores. The server switches from a *global* pool to a *per-job scoped* pool (see [SYSTEM-DESIGN §6](./SYSTEM-DESIGN.md#6-concurrency--job-lifecycle)). |
| **`axum` + `tokio`** | async HTTP server, routing, multipart, SSE | First-class SSE and multipart, tower middleware ecosystem, idiomatic with the async download/stream endpoints. CPU-bound crack work is offloaded to `spawn_blocking` so the reactor never stalls. |
| **`tower-http`** | static file serving, body limits, CORS, tracing | Off-the-shelf middleware for the static SPA, upload size caps, and security headers. |
| **`serde` / `serde_json`** | DTOs | JSON contract for REST + SSE payloads. |
| **`uuid`** | opaque job IDs | Unguessable, path-traversal-proof identifiers (see [security](./REQUIREMENTS.md#7-security-requirements)). |
| **`dashmap`** | in-memory job registry | Concurrent map without a global mutex around the whole registry. |
| **`tempfile`** | per-job temp isolation | Random, auto-cleaned temp directories with tight permissions. |

### Frontend

| Choice | Role | Why |
|---|---|---|
| **React 19 + TypeScript** | SPA | Matches the sibling `jira-board` project; types mirror the Rust DTOs. |
| **Vite** | dev server + build | Fast HMR; emits a static bundle the Rust server serves directly. |
| **Tailwind v4** (`@tailwindcss/vite`) | styling | Same utility system and token model as jira-board, so the visual language transfers verbatim. |
| **`motion`** (Framer Motion successor) | animation | Interruptible springs for press/hover, the progress fill, and view transitions — governed by shared motion tokens. |

### Packaging

| Choice | Role | Why |
|---|---|---|
| **Multi-stage Docker** | reproducible image | Node stage builds `web/dist`; Rust stage builds the release server binary; a slim runtime stage carries only the binary + static assets. |
| **docker-compose** | one-command run | `docker compose up` → working web app, no host Rust/Node toolchain. |

---

## 4. Build, run & deploy flows

### Developer loop (two processes)

```bash
# 1. Frontend dev server (HMR), proxying /api to the Rust server
cd web && npm install && npm run dev            # http://localhost:5173

# 2. Backend dev server (the default binary; auto-reload with cargo-watch if installed)
cargo run --bin pdf-unlocker-server             # http://localhost:8787
```

During development the Vite dev server proxies `/api/*` to the backend; in production the backend serves
the built SPA itself, so there is only one origin.

### Desktop tool (opt-in `desktop` feature)

```bash
cargo build --release --features desktop --bin pdf-unlocker   # CLI/TUI (add `gui` on Windows)
# Windows → native GUI; macOS/Linux → CLI/TUI, e.g.
./target/release/pdf-unlocker -i secret.pdf -p '1234[digit*6]' -t 150
```

### Production build (single binary — the default)

```bash
cd web && npm ci && npm run build                       # → web/dist/
cargo build --release --bin pdf-unlocker-server         # → target/release/pdf-unlocker-server
./target/release/pdf-unlocker-server                    # serves API + SPA on one port
```

### Container (recommended)

```bash
docker compose up -d --build                     # builds web + server, runs the image
# open http://localhost:8787
```

See [SYSTEM-DESIGN §10](./SYSTEM-DESIGN.md#10-build--deployment) for the Dockerfile stage breakdown and the
runtime environment variables (`BIND_ADDR`, `STORAGE_DIR`, `WEB_DIR`, `CONFIG_DEFAULTS`, `MAX_ACTIVE_JOBS`).

---

## 5. Design language — inherited from `jira-board`

The frontend adopts the visual system of the sibling `jira-board` project wholesale, so the two apps read
as one family. The concrete inheritance:

- **Apple "Liquid Glass" material.** Translucent, *neutral* surfaces — colour comes from content, never
  from the glass. A top-down sheen, a 1px gradient rim on the lit edge, a fine matte grain. `backdrop-filter`
  blur is used **only** where glass floats over content (header, dialogs, the progress overlay), never on
  every card, to keep scrolling cheap. Opaque fallbacks for `prefers-reduced-transparency`,
  `prefers-contrast: more`, and no-`backdrop-filter` browsers.
- **Dark-mode default.** Class-based (`html.dark`) so an in-app toggle works. "Dark means dark" — a
  near-black page, surfaces that float over it are *deeper* still, told apart by a hairline edge rather than
  by being lighter. A `--tone-lift` variable keeps hues readable on the dark surface without re-rendering.
- **Inter** as the sans typeface (`--font-sans`), a mono stack for the pattern/attempt readouts.
- **Flat tinted "chip" controls.** Pill-shaped, 1px border, lightly tinted fill — used for the thread
  control, suggested-pattern buttons, and the `n/c/a/x` legend tokens.
- **Motion tokens** (`lib/motion.ts` with CSS twins `--ease-out`, `--ease-in-out`, `--ease-drawer`):
  strong ease-out for anything entering/exiting; critically damped, bounce-free springs for press/hover
  (`PRESS_SCALE 0.96`, `HOVER_SCALE 1.04`); a retargeting spring (`FILL`) for the progress bar so a new
  value chases smoothly instead of restarting; modals materialize from blur, popovers scale from their
  trigger. Every animation respects the OS reduce-motion setting and an in-app motion switch.
- **Per-view hue accents.** A `--hue` CSS variable tints hover/focus/boundary per screen (upload, analyze,
  crack, done), giving each phase of the flow its own subtle accent while the material stays neutral.

> **Precedence:** where this project grows its own design rules, those win over the inherited defaults —
> but absent a local rule, follow jira-board.

---

## 6. What stays the same vs. what changes

- **Stays:** the brute-force algorithm, the `n/c/a/x` pattern grammar, the `lopdf` decrypt loop, rayon
  parallelism, the desktop CLI/TUI/GUI binaries, the MIT license, the cross-platform release CI.
- **Changes:** `cracker.rs` becomes the `engine` library (callback-driven progress, caller-supplied output
  path, per-job thread pool); a new Axum server and React SPA are added; Docker packaging is introduced.

Continue to [`FEATURE-ANALYSIS.md`](./FEATURE-ANALYSIS.md) for the feature-by-feature breakdown.
