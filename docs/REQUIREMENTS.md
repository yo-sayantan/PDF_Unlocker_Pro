# PDF Unlocker Pro — Requirements

> **Status:** Target design for the web remodel · **Date:** 2026-11-30
> **Related:** [ARCHITECTURE](./ARCHITECTURE.md) · [FEATURE-ANALYSIS](./FEATURE-ANALYSIS.md) · [SYSTEM-DESIGN](./SYSTEM-DESIGN.md)

## Conventions

- **ID scheme:** `FR-n` functional; `NFR-<CAT>-n` non-functional (`PERF`, `SEC`, `USE`, `A11Y`, `PORT`,
  `REL`, `OBS`).
- **Priority (MoSCoW):** **M** Must, **S** Should, **C** Could.
- **Keywords** "must / should / may" follow RFC 2119.
- Each requirement traces to one or more features (`F-n`) from [FEATURE-ANALYSIS](./FEATURE-ANALYSIS.md).

---

## 1. Actors & scope

- **User** — a person with an encrypted PDF **they are authorized to access** who has forgotten its password
  and remembers something about its shape.
- **Operator** — whoever runs the server/container.
- **System** — the Rust server (engine library + Axum/Tokio) and the React SPA it serves.

Scope is the web remodel described in [ARCHITECTURE](./ARCHITECTURE.md); the desktop CLI/TUI/GUI are
preserved but only lightly covered here (FR-29).

---

## 2. Functional requirements

### Upload & analysis

| ID | Priority | Requirement | Acceptance criteria | Traces |
|---|---|---|---|---|
| FR-1 | M | The system must accept a PDF uploaded from the browser via drag-and-drop **and** a file picker, sent as `multipart/form-data`. | Both input methods produce the same upload; a `.pdf` within the size limit is accepted and the flow advances. | F-3 |
| FR-2 | M | The system must reject non-PDF and oversize uploads with a specific, user-readable error (not a generic 500). | A `.txt`, a renamed non-PDF, and a file over `MAX_UPLOAD_MB` each yield a 4xx with a distinct message; the UI shows it inline. | F-3, F-15 |
| FR-3 | M | `POST /api/analyze` must report whether the PDF is encrypted, plus page count, byte size, and PDF version. | For a known encrypted PDF the fields are present and accurate; for an unencrypted PDF `encrypted:false` and the UI explains no crack is needed. | F-4 |
| FR-4 | S | Analysis should report the encryption revision and key length when `lopdf` exposes them. | For a standard-security PDF the revision/key-bits appear; when unavailable the field is `null`, not an error. | F-4 |
| FR-5 | M | `POST /api/analyze` must return a ranked list of **suggested patterns**, each with a human label, a rationale, and its combination count. | For a date-like/PIN-like target, suggestions include e.g. `[digit*8]` ("8-digit date") and `[digit*6]` ("6-digit PIN"), ordered by likelihood then by ascending search size. | F-5c |

### Pattern authoring

| ID | Priority | Requirement | Acceptance criteria | Traces |
|---|---|---|---|---|
| FR-6 | M | The system must implement the "Bracketed Blanks" pattern grammar exactly: a pattern is literals (any bare char, verbatim) plus blanks `[class]`/`[class*N]` for seven classes — digit(10), lower(26), upper(26), letter(52), alnum(62), symbol(33), any(95, `0x20`–`0x7E`); `[`, `]`, `\\` are the only special characters. | Unit tests assert each class's members and size; `any` yields exactly 95 chars; literals (including `[`/`]`/`\\` escapes) pass through unchanged; malformed blanks are rejected with a precise error. | F-2 |
| FR-7 | M | A pattern with no placeholder character must be rejected with a clear message. | Submitting `1234` (all literals) returns a 4xx / validation error naming the problem. | F-2 |
| FR-8 | M | The UI must show an always-visible legend of `n / c / a / x` and literals during pattern authoring. | The legend is on screen throughout the authoring phase; each token states its character set. | F-5a |
| FR-9 | M | The UI must show a live preview of the total combination count and an estimated time as the pattern changes. | The displayed count equals the engine's `total_combinations` for the same pattern; it updates within one animation frame of a keystroke. | F-5b |
| FR-10 | S | The live preview should flag a pattern whose search space exceeds a configurable practicality threshold. | A pattern above the threshold (e.g. > ~10¹²) shows a warning and the estimated time; the user may still proceed if the server allows it. | F-5b, F-15 |
| FR-11 | M | Applying a suggested pattern must populate the editor with that valid pattern. | Clicking a suggestion sets the editor value; the live preview and validation update accordingly. | F-5c |

### Jobs, progress, cancellation, download

| ID | Priority | Requirement | Acceptance criteria | Traces |
|---|---|---|---|---|
| FR-12 | M | `POST /api/jobs` (file + pattern + threads) must start an asynchronous job and return a `jobId` without waiting for the crack to finish. | The response returns a `jobId` and `202`/`201` before completion; the job appears in the registry. | F-6 |
| FR-13 | M | The engine must generate every candidate the pattern describes and attempt `decrypt()` across the requested worker count. | For a PDF whose password matches the pattern, the password is found; for a non-matching pattern the job ends `Failed` (exhausted). | F-1 |
| FR-14 | M | On success the system must persist the decrypted PDF in the job's temp store for later download. | After success, the output file exists in the job's isolated temp dir and opens without a password. | F-1, F-9 |
| FR-15 | M | `GET /api/jobs/:id/events` must stream Server-Sent Events carrying attempts, attempts/sec, percent, phase, state, and (on success) the found password. | A client receives periodic snapshots (~200–500 ms) with monotonic attempts and a percent reaching 100 on success/exhaustion; the stream ends with a terminal event. | F-7 |
| FR-16 | M | `GET /api/jobs/:id` must return a JSON snapshot of the job's current status. | The snapshot matches the latest SSE snapshot's fields for the same job. | F-6, F-7 |
| FR-17 | M | `POST /api/jobs/:id/stop` must cancel a running job promptly. | After the call the job reaches `Stopped`, SSE emits a terminal event, and CPU use falls; stopping a finished job is a safe no-op. | F-8 |
| FR-18 | M | `GET /api/download/:id` must return the decrypted PDF as an attachment for a succeeded job. | The response is `application/pdf` with a safe `Content-Disposition` filename; the file opens without a password. | F-9 |
| FR-19 | M | Download must fail cleanly for a job that has not succeeded or whose output has expired. | A download before success returns `409`; for an unknown/expired job `404`/`410`. | F-9, F-15 |
| FR-20 | M | The requested worker count must be clamped to a configured server maximum (`MAX_THREADS`). | A request above the max is clamped (or rejected) with a message; the server never builds a pool larger than `MAX_THREADS`. | F-10, F-15 |

### Flow, serving, lifecycle

| ID | Priority | Requirement | Acceptance criteria | Traces |
|---|---|---|---|---|
| FR-21 | M | The SPA must present a single guided flow: upload → analyze → choose pattern → set threads → start → progress → download. | Each phase is reachable only when its precondition holds (e.g. start requires a validated pattern on an analyzed file). | F-11 |
| FR-22 | M | The Rust server must serve the built static frontend with SPA fallback to `index.html`, without shadowing `/api/*`. | `/` returns the app; an unknown non-API path returns `index.html`; `/api/*` always routes to the API. | F-12 |
| FR-23 | M | The job registry must be in-memory, tracking each job's state, timestamps, progress, and temp paths. | Concurrent jobs are tracked independently; a crash/restart loses jobs (acceptable — no persistence). | F-6 |
| FR-24 | M | Jobs and their temp files must be reaped after a configurable TTL (`JOB_TTL_SECS`) and on completion+grace. | After TTL, the job is gone from the registry and its temp files are deleted; a reaper runs periodically. | F-6, F-15 |
| FR-25 | S | The server should cap the number of concurrently *running* jobs (`MAX_ACTIVE_JOBS`); excess jobs queue or are rejected. | Beyond the cap, new jobs either queue (`Queued`) or return `429`, per config; the cap is never exceeded. | F-6, F-15 |

### Suggestion inference & correctness

| ID | Priority | Requirement | Acceptance criteria | Traces |
|---|---|---|---|---|
| FR-26 | M | The pattern-hint inference must be deterministic and explainable (rule-based), returning each suggestion's rationale. | The same upload yields the same suggestions; each carries a human-readable reason. | F-5c |
| FR-27 | S | Suggestions must never include a pattern whose combination count exceeds the practicality threshold unless explicitly flagged. | Any suggested pattern is either under the threshold or marked `heavy:true` with its count. | F-5c, F-15 |
| FR-28 | M | The client and server implementations of the combination count must agree for any pattern. | A property test over random patterns shows `pattern.ts` count == engine `total_combinations`. | F-2, F-5b |

### Preserved desktop

| ID | Priority | Requirement | Acceptance criteria | Traces |
|---|---|---|---|---|
| FR-29 | M | The desktop CLI/TUI/GUI must keep working, calling the shared `engine` library, with unchanged behaviour and CLI flags (`-i/-p/-t`). | `cargo build --release` builds the desktop bin; identical inputs give identical results to v5.0. | F-13 |

---

## 3. Non-functional: Performance

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-PERF-1 | M | The engine must use all requested workers and scale near-linearly with cores on a large search space. | On an N-core host, throughput with N workers is materially higher than with 1 (benchmarked), limited by `decrypt()` cost. |
| NFR-PERF-2 | M | CPU-bound crack work must not block the async runtime; the API must stay responsive during a running job. | While a job runs, `GET /api/jobs/:id` and the SSE stream respond within 200 ms p95; crack work runs on `spawn_blocking`. |
| NFR-PERF-3 | M | SSE snapshots must be throttled to a bounded cadence to avoid flooding the client. | Snapshot interval is 200–500 ms (configurable); the server samples atomics rather than emitting per attempt. |
| NFR-PERF-4 | S | `POST /api/analyze` should return within 2 s for a PDF up to the size limit. | Measured p95 ≤ 2 s for a `MAX_UPLOAD_MB` file on reference hardware. |
| NFR-PERF-5 | S | Per-job memory must stay bounded regardless of search-space size. | The engine enumerates candidates by index (no materialized candidate list); heap use is independent of `total_combinations`. |

---

## 4. Non-functional: Usability

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-USE-1 | M | The pattern legend and live preview must make the grammar usable without reading docs. | A first-time user can author a valid pattern using only on-screen help (usability check). |
| NFR-USE-2 | M | Every error surfaced to the user must be specific and actionable (what went wrong, what to do). | Reviewed error catalogue: no raw stack traces or opaque codes reach the UI. |
| NFR-USE-3 | S | The UI must show estimated time and combination count before a job starts so the user can judge feasibility. | The preview and any suggested pattern show count + est. time pre-launch. |
| NFR-USE-4 | S | Progress must reflect the same stats the desktop TUI shows (attempts, attempts/sec, percent). | Side-by-side parity check of displayed fields. |

---

## 5. Non-functional: Accessibility

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-A11Y-1 | M | The app must meet WCAG 2.2 AA for contrast in both light and dark themes. | Automated axe pass + manual contrast spot-check; inherited jira-board tokens already target AA. |
| NFR-A11Y-2 | M | The whole flow must be operable by keyboard with a visible, non-colour-only focus indicator. | Tab order covers upload, suggestions, pattern input, threads, start/stop, download; focus ring is visible on each. |
| NFR-A11Y-3 | M | All animation must respect `prefers-reduced-motion` and an in-app motion switch. | With reduce-motion on, transitions are disabled/instant; no essential information is conveyed by motion alone. |
| NFR-A11Y-4 | S | Live progress must be announced to assistive tech without spamming. | The progress region is an `aria-live="polite"` area updated at a human cadence, not per snapshot. |
| NFR-A11Y-5 | S | Drag-and-drop upload must have an equivalent keyboard/picker path (no drag-only actions). | The picker alone completes upload; the dropzone is reachable and labelled. |

---

## 6. Non-functional: Portability & Reliability

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-PORT-1 | M | The app must build and run from a clean machine with only Docker installed. | `docker compose up --build` on a fresh host yields a reachable app. |
| NFR-PORT-2 | M | The server binary must run on Linux/macOS/Windows; the container image targets Linux. | CI builds the server on all three; the Docker runtime stage is a slim Linux base. |
| NFR-PORT-3 | M | Runtime configuration must come from environment variables with sensible defaults. | `PORT`, `BIND_HOST`, `MAX_UPLOAD_MB`, `MAX_THREADS`, `JOB_TTL_SECS`, `MAX_ACTIVE_JOBS`, `SSE_INTERVAL_MS` all documented and defaulted. |
| NFR-REL-1 | M | A malformed upload or a failing job must never crash the server process. | Fault-injection (truncated/garbage PDFs) leaves the server up; the job ends `Failed` with an error. |
| NFR-REL-2 | S | A dropped SSE connection must be resumable by reconnecting to the same job. | Reconnect delivers the current snapshot and resumes streaming until the terminal event. |
| NFR-OBS-1 | S | The server must emit structured logs for job lifecycle and errors, with **no secrets** (no passwords, no file contents). | Log review shows lifecycle events; recovered passwords and PDF bytes never appear in logs. |

---

## 7. Security requirements

> **Threat model.** Every uploaded PDF is **untrusted input** from an anonymous caller. The server parses
> hostile files, holds them transiently, runs CPU-heavy work on them, and hands a derived file back. The
> requirements below bound what an attacker can do with that.

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-SEC-1 | M | **Untrusted parsing.** Uploaded PDFs must be treated as hostile; parsing must be contained so a malformed/malicious file cannot crash or hang the server. | Fault-injected PDFs (truncated, cyclic refs, huge object counts) are rejected or fail the job, never take the process down (ties NFR-REL-1). |
| NFR-SEC-2 | M | **Upload size limit.** A hard body-size cap (`MAX_UPLOAD_MB`, default e.g. 25 MB) must be enforced at the HTTP layer before the file is buffered to disk. | A request exceeding the cap is rejected with `413` before full buffering; the limit is configurable. |
| NFR-SEC-3 | M | **Temp-file isolation.** Each job's upload and output must live in a per-job temp directory with unguessable names and owner-only permissions (`0700`/`0600`), created under a controlled base dir. | Inspection shows per-job dirs with tight perms; no job can read another job's files by path guessing. |
| NFR-SEC-4 | M | **No path traversal in download.** The download endpoint must resolve files only by opaque job ID → registry-held absolute path; it must never build a path from client-supplied strings. | Requests with `../`, absolute paths, or crafted IDs cannot escape the temp base; download maps `:id` → registry entry only. |
| NFR-SEC-5 | M | **Opaque, unguessable IDs.** Job IDs must be random UUIDs (v4) with no embedded filename or sequence. | IDs are non-sequential; brute-forcing an ID is infeasible; a wrong ID returns `404`. |
| NFR-SEC-6 | M | **Job isolation.** A request may only act on the job whose ID it presents; there is no cross-job access, listing, or enumeration endpoint. | No endpoint lists all jobs; status/events/stop/download require the exact ID. |
| NFR-SEC-7 | M | **Resource caps.** Worker count (`MAX_THREADS`), concurrent jobs (`MAX_ACTIVE_JOBS`), and an optional combination-space ceiling must bound CPU/memory per request and overall. | Exceeding any cap is clamped/queued/rejected; a single request cannot exhaust the host. |
| NFR-SEC-8 | M | **Lifecycle cleanup.** Temp files (uploads **and** outputs, which are decrypted sensitive documents) must be deleted on job completion+grace and on TTL expiry, and best-effort on shutdown. | After TTL/shutdown, no job temp files remain on disk. |
| NFR-SEC-9 | M | **Secret hygiene.** Recovered passwords and decrypted content must not be written to logs or persisted beyond the job's temp lifetime; the password is delivered only over the job's own SSE/status response. | Log and disk review: no passwords/plaintext outside the transient channel. |
| NFR-SEC-10 | S | **Transport & headers.** Deployments should terminate TLS (reverse proxy or server), send safe security headers, and validate the `Host` header when bound beyond loopback (mirroring jira-board). | With `BIND_HOST=0.0.0.0`, unknown `Host` headers are rejected; recommended headers present. |
| NFR-SEC-11 | S | **CORS.** The API should be same-origin by default (SPA served by the same binary); any cross-origin allowance must be explicit and narrow. | Default build sets no permissive `Access-Control-Allow-Origin: *`; cross-origin is opt-in via config. |
| NFR-SEC-12 | M | **Non-root runtime.** The container must run as an unprivileged user. | `docker inspect`/runtime shows a non-root UID; temp base is writable by that UID. |
| NFR-SEC-13 | S | **Rate limiting.** The API should rate-limit expensive endpoints (`/api/analyze`, `/api/jobs`) per client to blunt abuse. | Beyond the configured rate, requests get `429`; limits are configurable. |

### Authorized use & ethics

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-SEC-14 | M | The product must state, and require the user to acknowledge, that it is for recovering passwords to **PDFs the user owns or is authorized to access**, and that unauthorized use may be unlawful. | An authorized-use notice is shown before a job starts and in the README/UI footer; starting a job implies acknowledgement. |
| NFR-SEC-15 | S | The product should not retain uploaded documents or recovered passwords beyond what the recovery flow needs. | Documented data-handling note; enforced by NFR-SEC-8/9 (TTL cleanup, no persistence). |

> **Note on the fundamental limit.** Pattern brute force only succeeds when the real password lies inside the
> described space; it is not a cryptographic break of PDF encryption. Strong, unpatterned passwords remain
> effectively unrecoverable — by design. This bounds both the product's power and its abuse potential.

---

## 8. Traceability summary

| Feature | Functional | Non-functional (key) |
|---|---|---|
| F-1 engine | FR-13, FR-14 | PERF-1, PERF-5, REL-1 |
| F-2 grammar | FR-6, FR-7, FR-28 | — |
| F-3 upload | FR-1, FR-2 | SEC-1, SEC-2 |
| F-4 analyze | FR-3, FR-4 | PERF-4 |
| F-5 hint system | FR-5, FR-8–FR-11, FR-26–FR-28 | USE-1, USE-3 |
| F-6 jobs | FR-12, FR-16, FR-23–FR-25 | PERF-2, SEC-6, SEC-7 |
| F-7 SSE | FR-15, FR-16 | PERF-3, REL-2, A11Y-4 |
| F-8 cancel | FR-17 | — |
| F-9 download | FR-18, FR-19 | SEC-4, SEC-8 |
| F-10 threads | FR-20 | SEC-7 |
| F-11 flow | FR-21 | USE-1, A11Y-1–A11Y-3 |
| F-12 static serve | FR-22 | PORT-1 |
| F-13 desktop | FR-29 | PORT-2 |
| F-14 docker | — | PORT-1–PORT-3, SEC-12 |
| F-15 security | FR-2, FR-19, FR-20, FR-24 | SEC-1–SEC-15 |
