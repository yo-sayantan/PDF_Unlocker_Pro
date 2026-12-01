# PDF Unlocker Pro — Feature Analysis

> **Status:** Target design for the web remodel · **Date:** 2026-11-30
> **Related:** [ARCHITECTURE](./ARCHITECTURE.md) · [REQUIREMENTS](./REQUIREMENTS.md) · [SYSTEM-DESIGN](./SYSTEM-DESIGN.md)

This document catalogues what the tool does **today**, where it falls short for a web product, and the full
set of features the **target** web application must deliver. Each target feature lists what it does, the user
value, where it lives in the architecture, and the acceptance behavior that proves it is done.

---

## 1. What the tool does today

PDF Unlocker Pro (v5.0.0) is a Rust desktop utility that recovers the open-password of an encrypted PDF by
brute-forcing a user-supplied **pattern**. The implementation facts (from `src/cracker.rs`, `src/cli.rs`,
`src/gui.rs`, `src/main.rs`):

- **Engine (`cracker.rs`).** `run_password_cracker(filename, pattern, num_threads, stop_flag, progress_counter)`:
  1. Builds a **global** rayon thread pool of `num_threads`.
  2. Loads the PDF with `lopdf::Document::load`; errors out if `!doc.is_encrypted()`.
  3. Parses the pattern into *unknown positions* and per-position *character sets*.
  4. Computes `total_combinations` = product of the character-set sizes.
  5. Splits the combination index space into chunks (`clamp(total/1000, 100, 100_000)`) and runs
     `(0..num_chunks).into_par_iter()`; each candidate is reconstructed from its index (mixed-radix),
     and tried via `doc_template.clone().decrypt(password.as_bytes())`.
  6. On success: stores the password and saves the decrypted file as `<name>_unlocked.pdf` next to the input.
  7. Reports progress by writing the attempt count into a shared atomic every 5000 attempts; honours a
     shared `stop_flag` for cancellation.
- **Pattern grammar ("Bracketed Blanks").** A pattern is literals (any bare character, verbatim) plus
  blanks `[class]`/`[class*N]` for seven classes: digit(10), lower(26), upper(26), letter(52), alnum(62),
  symbol(33), any(95, printable ASCII `0x20`–`0x7E`). `[`, `]`, `\\` are the only special characters. A
  pattern with no blank is rejected.
- **Front-ends.** `main.rs` dispatches: with CLI args → `cli.rs` (clap args `-i/--input`, `-p/--pattern`,
  `-t/--threads` default 150) which drives a **ratatui** terminal dashboard (file/pattern/engine grid, live
  attempts, attempts/sec, progress gauge, `q` to quit). With no args on Windows → native **Windows GUI**
  (`gui.rs`, `native-windows-gui`): file picker, thread field, pattern field, pattern guide, progress bar,
  status log, Start/Stop/Clear. With no args on macOS/Linux → prints CLI help.
- **Distribution.** Release profile tuned for speed (`opt-level = 3`, fat LTO, `codegen-units = 1`, `strip`; `panic = unwind` so one panicking job can't abort the whole server); GitHub Actions builds
  Windows/macOS/Linux binaries on tag push (v5.0 "Automated Edition").

### What today's tool is good at

- Fast: saturates all cores with rayon; chunked work-stealing scales well.
- Targeted: the pattern system drastically shrinks the search space vs. blind brute force.
- Portable *as a binary*: runs on Windows/macOS/Linux with no runtime.

---

## 2. Gaps that block a web product

| # | Gap in the current tool | Consequence |
|---|---|---|
| G-1 | **No web interface** — CLI/TUI/GUI only | Cannot be used from a browser or shared as a hosted service. |
| G-2 | **No file upload path** — reads a local filesystem path | A browser user has a file, not a server path. |
| G-3 | **Output is written next to the input** (`<name>_unlocked.pdf`) | No concept of returning a file to a remote caller; no download. |
| G-4 | **No programmatic progress feed** — progress is an in-process atomic drawn by the local UI | A remote client cannot watch progress live. |
| G-5 | **Global rayon pool built once** (`build_global`) | Fine for a one-shot process; a long-lived server that runs many jobs cannot rebuild it — needs a per-job pool. |
| G-6 | **Monolithic binary, engine not a library** | The HTTP layer cannot reuse the crack logic cleanly. |
| G-7 | **No pattern help beyond static text** | The user must hand-author a pattern with no live feedback on size/time and no inspection of the PDF. |
| G-8 | **No analysis of the target PDF** | The user gets no hint about likely password shape; they guess the pattern blind. |
| G-9 | **No Docker / deployment story** | Cannot be stood up as a service with one command. |
| G-10 | **Weak input trust boundary** | A desktop user supplies their own file; a server must treat every upload as hostile (size, parsing, isolation, traversal). |

---

## 3. Current vs. target — comparison

| Capability | Today (desktop v5.0) | Target (web remodel) |
|---|---|---|
| Interface | CLI, ratatui TUI, Windows GUI | Browser SPA (React 19) + the three desktop bins preserved |
| Get the file in | Local path / native file dialog | **Upload**: drag & drop or picker (multipart) |
| Inspect the PDF | None | **`POST /api/analyze`**: encrypted?, pages, size, version, encryption revision, **suggested patterns** |
| Author a pattern | Free-text field + static guide | Input + **always-visible legend** + **live preview** (count + est. time) + **auto-suggested patterns** |
| Engine | rayon global pool, in-process | Same engine as a **library**, per-job scoped pool, callback progress |
| Run a job | Blocking call in a worker thread | **`POST /api/jobs`** → async job, `jobId`, in-memory registry |
| Watch progress | Local atomic drawn by TUI/GUI | **`GET /api/jobs/:id/events`** Server-Sent Events (attempts, rate, %, phase, state) |
| Cancel | Stop button / `q` sets a flag | **`POST /api/jobs/:id/stop`** |
| Get the result | `<name>_unlocked.pdf` on disk | **`GET /api/download/:id`** (attachment) |
| Concurrency | One job per process | Many concurrent jobs, isolated, registry-tracked with TTL |
| Trust model | Own local file | **Untrusted uploads**: size caps, temp isolation, no traversal, job isolation |
| Packaging | Native binaries + CI | Multi-stage **Docker** image + `docker-compose` + existing CI |
| Look & feel | Native/terminal widgets | **Liquid Glass** SPA, dark-default, Inter, motion tokens (jira-board language) |

---

## 4. Target feature catalogue

Features carry a stable ID (`F-n`). Each maps to functional requirements in
[REQUIREMENTS](./REQUIREMENTS.md) and to designs in [SYSTEM-DESIGN](./SYSTEM-DESIGN.md). IDs marked
**(existing)** are preserved capabilities; **(new)** are introduced by the remodel.

### F-1 — Pattern-based brute-force engine *(existing, refactored)*

- **What:** Generate every candidate a pattern describes and try `doc.decrypt()` until one works, across
  all cores.
- **User value:** Recovers a forgotten password far faster than blind brute force by exploiting what the
  user remembers about its shape.
- **Where:** `src/engine.rs` (library). Refactored from `cracker.rs`: per-job scoped rayon pool, a progress
  callback instead of a bare atomic, and a caller-supplied output path instead of `<name>_unlocked.pdf`.
- **Acceptance:** For a known encrypted PDF whose password matches the pattern, the engine returns the
  password and writes a decrypted copy that opens without a password; for a non-matching pattern it reports
  exhaustion; a set stop flag halts it promptly.

### F-2 — Pattern grammar: "Bracketed Blanks" *(revised)*

- **What:** literals (any bare character — letters, digits, symbols — taken 100% verbatim, no escaping)
  plus blanks `[class]`/`[class*N]` for seven classes: digit(10), lower(26), upper(26), letter(52),
  alnum(62), symbol(33, the special-character class), any(95). `[`, `]`, `\\` are the only special
  characters (`\\[` `\\]` `\\\\` escape them); a backslash before anything else is a hard error.
  Combination count = product of each blank's class size raised to its count; literals contribute no
  variation. Replaces the earlier single-letter `n/c/a/x` grammar, whose literal letters collided with
  its own wildcards.
- **User value:** A compact, learnable language to express "what I remember" precisely — including a
  dedicated class for password symbols (`@ # . ! -`), with zero ambiguity between a known character and
  a wildcard.
- **Where:** Defined once in `engine.rs` (`Class`, `CompiledPattern::compile`); mirrored in
  `web/src/lib/patterns.ts` for the live preview.
- **Acceptance:** The documented sets are produced exactly (e.g. `any` yields the 95 characters
  `0x20`–`0x7E`); a pattern with no blank is rejected with a clear message; malformed blanks (unclosed,
  unknown class, bad count) are rejected with a precise, column-pointing error; client and server counts
  agree.

### F-3 — File upload (drag & drop + picker) *(new)*

- **What:** The user drops a PDF onto the dropzone or picks it via the OS dialog; it is sent as multipart to
  the server and held in a per-job temp store.
- **User value:** Use the tool from any browser with a file in hand — no local install, no server paths.
- **Where:** `web/src/components/Dropzone.tsx` → `POST /api/analyze` / `POST /api/jobs`; server
  `server/routes/*` + `server/store.rs`.
- **Acceptance:** A dropped or picked `.pdf` under the size limit uploads and advances the flow; a
  non-PDF or oversize file is rejected with a specific error; the file is written only to the job's isolated
  temp directory.

### F-4 — PDF analysis & metadata *(new)*

- **What:** `POST /api/analyze` inspects the upload: is it encrypted, page count, byte size, PDF version,
  and encryption revision/key length where available.
- **User value:** Confirms the file *is* encrypted (and thus crackable here) before the user invests time,
  and surfaces facts that inform the pattern.
- **Where:** `server/analyze.rs` (uses `lopdf`), surfaced by `web/src/components/AnalyzePanel.tsx`.
- **Acceptance:** For an encrypted PDF, `encrypted: true` plus accurate page/size/version; for an
  unencrypted PDF, `encrypted: false` and the UI explains nothing needs cracking; a non-PDF yields a parse
  error, not a crash.

### F-5 — Password-format hint system *(new)*

Three cooperating parts:

- **F-5a — Always-visible legend.** A persistent `n / c / a / x` + literal legend as flat tinted chips, so
  the grammar is never more than a glance away. *(Where: `PatternLegend.tsx`.)*
- **F-5b — Live pattern preview.** As the user types, show the **combination count** and an **estimated
  time** derived from a measured/estimated attempts-per-second, plus a rendered breakdown of fixed vs.
  unknown positions and a warning when the space is impractically large. *(Where: `PatternEditor.tsx` +
  `lib/pattern.ts`.)*
- **F-5c — Server-suggested patterns.** `/api/analyze` returns a ranked list of candidate patterns (e.g.
  *"looks like it may be an 8-digit date `[digit*8]`"* or *"a 6-digit PIN `[digit*6]`"*) with a rationale and
  each one's combination count; the user applies one with a click. *(Where: `server/analyze.rs` inference →
  `AnalyzePanel.tsx` chips.)*
- **User value:** Turns pattern authoring from blind guesswork into a guided choice, and stops the user from
  launching a job that would take years.
- **Acceptance:** The legend is visible throughout authoring; the preview count equals the engine's
  `total_combinations` for the same pattern and updates within one frame of a keystroke; applying a
  suggested pattern fills the editor with a valid pattern; an over-threshold space shows a clear warning.

### F-6 — Asynchronous cracking jobs *(new wrapper over existing engine)*

- **What:** `POST /api/jobs` (file + pattern + threads) starts a background job and returns a `jobId`
  immediately; the registry tracks its lifecycle.
- **User value:** The browser stays responsive; the user can watch, cancel, and later download.
- **Where:** `server/routes/jobs.rs`, `server/registry.rs`, `server/job.rs`; engine runs on
  `tokio::task::spawn_blocking`.
- **Acceptance:** The call returns a `jobId` before cracking finishes; the job transitions through states
  correctly (see [data model](./SYSTEM-DESIGN.md#4-data-model)); concurrent jobs do not interfere.

### F-7 — Live progress over SSE *(new feed for existing progress)*

- **What:** `GET /api/jobs/:id/events` streams Server-Sent Events: attempts, attempts/sec, percent, phase,
  current state, and the found password on success.
- **User value:** Real-time feedback — the same stats the desktop TUI shows, now in the browser.
- **Where:** `server/routes/events.rs` + a per-job progress channel fed by a sampler task;
  `web/src/lib/sse.ts` → `ProgressView.tsx`.
- **Acceptance:** A connected client receives periodic snapshots (~every 200–500 ms) with monotonic
  attempts and a percent that reaches 100 on success or exhaustion; the stream ends with a terminal event;
  reconnecting mid-job resumes the feed.

### F-8 — Cancellation *(existing stop flag, exposed)*

- **What:** `POST /api/jobs/:id/stop` sets the job's stop flag; the engine halts at its next check.
- **User value:** Reclaim CPU the moment the user realizes the pattern is wrong.
- **Where:** `server/routes/jobs.rs` → the job's `Arc<AtomicBool>`; engine's per-iteration check.
- **Acceptance:** After stop, the job reaches `Stopped`, the SSE stream emits a terminal event, and CPU use
  drops; a stop on an already-finished job is a no-op with a clear response.

### F-9 — Download the unlocked PDF *(new)*

- **What:** `GET /api/download/:id` returns the decrypted PDF as an attachment once the job succeeded.
- **User value:** Delivers the actual payoff — the usable, password-free file.
- **Where:** `server/routes/download.rs` reads the job's temp output; `DownloadCard.tsx`.
- **Acceptance:** For a succeeded job the response is the decrypted PDF with a safe
  `Content-Disposition` filename and correct content type; the downloaded file opens without a password;
  download before success or after TTL expiry yields the right 4xx.

### F-10 — Thread/worker control *(existing)*

- **What:** The user sets the worker count (bounded); the server clamps to a safe maximum.
- **User value:** Trade CPU for speed knowingly.
- **Where:** `ThreadControl.tsx` → `POST /api/jobs`; engine builds a scoped pool of that size.
- **Acceptance:** A value within range is honoured; out-of-range is clamped/rejected with a message; the
  server never spawns more than its configured maximum regardless of the request.

### F-11 — Single-page guided flow *(new)*

- **What:** One screen moving through **upload → analyze → choose pattern → set threads → start → progress
  → download**, with per-phase hue accents and motion transitions.
- **User value:** A legible, low-friction path from locked file to unlocked file.
- **Where:** `web/src/App.tsx` flow state machine + the component set.
- **Acceptance:** Each phase is reachable only when its precondition holds (e.g. start requires a valid
  pattern and an analyzed file); transitions animate within the motion budget and respect reduce-motion.

### F-12 — Static frontend served by the server *(new)*

- **What:** The Rust binary serves `web/dist` (SPA fallback to `index.html`) alongside the API.
- **User value:** One origin, one process, one container — nothing else to run.
- **Where:** `server/static_files.rs` (tower-http) + the Docker runtime stage.
- **Acceptance:** Visiting `/` returns the app; deep links fall back to `index.html`; `/api/*` is never
  shadowed by the static handler.

### F-13 — Desktop CLI / TUI / GUI *(existing, preserved)*

- **What:** The original clap CLI, ratatui TUI, and Windows GUI continue to work, now calling the shared
  `engine` library.
- **User value:** Existing users and offline/air-gapped use keep a first-class path.
- **Where:** `cli.rs`, `gui.rs`, `main.rs`, `main_gui.rs` → `engine`.
- **Acceptance:** `cargo build --release` still produces the desktop binary; `-i/-p/-t` behave as before;
  behaviour is identical to v5.0 for the same inputs.

### F-14 — Containerized deployment *(new)*

- **What:** Multi-stage Dockerfile (Node builds `web/`, Rust builds the server, slim runtime) +
  `docker-compose.yml`.
- **User value:** `docker compose up` yields a running web app with no host toolchain.
- **Where:** `docker/Dockerfile`, `docker/docker-entrypoint.sh`, `docker-compose.yml`.
- **Acceptance:** A clean machine with only Docker can build and run the app; the container runs as a
  non-root user; temp storage is writable and reaped; the published port and upload limit are configurable.

### F-15 — Security & safe-use guardrails *(new)*

- **What:** Untrusted-upload handling, temp isolation, size/thread/space caps, traversal-proof download,
  job isolation, log redaction, and an authorized-use/ethics notice.
- **User value:** Safe to host; honest about intended use (recovering passwords to files you own).
- **Where:** cross-cutting — see [REQUIREMENTS §7 Security](./REQUIREMENTS.md#7-security-requirements) and
  [SYSTEM-DESIGN §8 Error handling](./SYSTEM-DESIGN.md#8-error-handling).
- **Acceptance:** The security acceptance criteria in REQUIREMENTS pass (NFR-SEC-*); the UI shows the
  authorized-use notice before a job starts.

---

## 5. Explicit non-goals (this remodel)

- **Not** a dictionary/wordlist or rainbow-table attack — the pattern model is the entire strategy.
- **Not** owner-permission removal beyond what `lopdf::decrypt` yields from the recovered password.
- **Not** GPU/cluster/distributed cracking — single-host, multi-core only.
- **Not** multi-user accounts, auth, or persistent storage of jobs/files beyond their TTL.
- **Not** recovery of anything but the PDF open password via the pattern search.
