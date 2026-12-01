# PDF Unlocker Pro — System Design

> **Status:** Target design for the web remodel · **Date:** 2026-11-30
> **Related:** [ARCHITECTURE](./ARCHITECTURE.md) · [FEATURE-ANALYSIS](./FEATURE-ANALYSIS.md) · [REQUIREMENTS](./REQUIREMENTS.md)

The engineering detail the implementation follows: components, the end-to-end sequence, the data model, the
full API contract, the concurrency/job-lifecycle design, the pattern-hint inference algorithm, error
handling, and build/deploy. Read [ARCHITECTURE](./ARCHITECTURE.md) first for the map.

---

## 1. Design goals & constraints

- **Reuse the engine unchanged in spirit.** The brute-force algorithm, pattern grammar, and `lopdf` decrypt
  loop are preserved; only their *packaging* changes (library + callbacks + per-job pool).
- **One process, one port.** The Rust binary serves the REST/SSE API and the static SPA.
- **Async shell, blocking core.** Tokio/Axum handle I/O and streaming; CPU-bound crack work runs on
  `spawn_blocking` so the reactor is never starved.
- **Stateless-ish.** No database. State is an in-memory registry plus per-job temp files with a TTL. A
  restart loses in-flight jobs — acceptable.
- **Untrusted input.** Every upload is hostile until proven otherwise (see [§8](#8-error-handling) and
  [REQUIREMENTS §7](./REQUIREMENTS.md#7-security-requirements)).

---

## 2. Component diagram

```
┌──────────────────────────────────────── Browser (React 19 SPA) ───────────────────────────────────────────┐
│                                                                                                             │
│  Dropzone ─▶ AnalyzePanel ─▶ PatternEditor + PatternLegend ─▶ ThreadControl ─▶ ProgressView ─▶ DownloadCard │
│      │             │                    │                           │               ▲              │        │
│      │             │        lib/pattern.ts (count, est. time)       │         lib/sse.ts           │        │
│      └─────────────┴────────────────────┴──── lib/api.ts (typed fetch) ──────────┴─────────────────┘        │
└──────────────────────────────────────────────────┬─────────────────────────────────────────────────────────┘
                                                    │  HTTPS
                     ┌──────────────────────────────┼──────────────────────────────────────┐
                     │  REST (JSON + multipart)      │   SSE (text/event-stream)            │
                     ▼                               ▼                                        ▼
┌────────────────────────────────────────── Rust server (Axum on Tokio) ─────────────────────────────────────┐
│                                                                                                             │
│  tower-http middleware:  body limit · CORS · security headers · tracing · static files (SPA fallback)       │
│          │                                                                                                   │
│          ▼                                                                                                   │
│  Router ── /api/analyze ───────────▶ routes::analyze ──▶ analyze.rs ──▶ engine::inspect + infer_hints       │
│       ├── /api/jobs (POST) ────────▶ routes::jobs ─────▶ registry.insert + spawn_blocking(engine::run)      │
│       ├── /api/jobs/:id (GET) ─────▶ routes::jobs ─────▶ registry.snapshot                                  │
│       ├── /api/jobs/:id/stop ──────▶ routes::jobs ─────▶ registry.get(id).stop_flag = true                  │
│       ├── /api/jobs/:id/events ────▶ routes::events ───▶ subscribe(job.progress_tx)  ──┐                    │
│       └── /api/download/:id ───────▶ routes::download ─▶ store.output_path(id)          │                    │
│                                                                                         │                    │
│  ┌─────────────── AppState (Arc) ───────────────┐          ┌──────── per Job ──────────┼──────────┐         │
│  │  registry: DashMap<JobId, Arc<Job>>          │          │  stop_flag: AtomicBool    │          │         │
│  │  store:    TempStore (base dir)              │◀────────▶│  attempts:  AtomicU64     │          │         │
│  │  config:   Config (caps, TTL, intervals)    │          │  progress_tx: watch<Snap> ┘          │         │
│  │  reaper:   tokio task (TTL cleanup)          │          │  state, paths, timestamps            │         │
│  └─────────────────────────────────────────────┘          └──────────────────────────────────────┘         │
│                                     │ calls (in-process)                                                     │
│                                     ▼                                                                         │
│  engine (lib)  —  lopdf (load/is_encrypted/decrypt/save) + rayon (per-job scoped ThreadPool)                 │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
                                     │
                                     ▼
                         per-job temp dir  (upload.pdf  +  unlocked.pdf, 0600, reaped by TTL)
```

---

## 3. End-to-end sequence (analyze → crack → download)

```
User        Browser (SPA)            Axum server            Registry/Store        Engine (spawn_blocking)     SSE sampler
 │                │                        │                      │                        │                     │
 │ drop PDF ─────▶│                        │                      │                        │                     │
 │                │ POST /api/analyze ────▶│                      │                        │                     │
 │                │   (multipart file)     │ write temp upload ──▶│ (job-scoped tmp dir)   │                     │
 │                │                        │ engine::inspect() ───┼───────────────────────▶│                     │
 │                │                        │ infer_hints()        │                        │                     │
 │                │◀── 200 AnalyzeResult ──│                      │                        │                     │
 │  sees:         │  {encrypted, pages,    │                      │                        │                     │
 │  encrypted,    │   size, version,       │                      │                        │                     │
 │  suggestions   │   suggestions[]}       │                      │                        │                     │
 │                │                        │                      │                        │                     │
 │ pick pattern   │  (legend + live        │                      │                        │                     │
 │ + threads ────▶│   preview: count,      │                      │                        │                     │
 │                │   est. time)           │                      │                        │                     │
 │ Start ────────▶│ POST /api/jobs ───────▶│ create Job(Queued)  ─▶ registry.insert        │                     │
 │                │   (file+pattern+thr)   │ spawn_blocking ──────┼───────────────────────▶│ state=Running       │
 │                │◀── 201 {jobId} ────────│                      │                        │  build scoped pool  │
 │                │                        │                      │                        │  par_iter chunks ──▶│ reads atomics
 │                │ GET /:id/events ──────▶│ subscribe watch ─────┼─────────────────────────────────────────────▶│ every 200–500ms:
 │                │◀═ event: progress ═════│                      │                        │                     │  broadcast Snap
 │  live stats ◀══│  {attempts, rate,      │                      │                        │  decrypt() hit!     │
 │                │   percent, phase,      │                      │                        │  save unlocked.pdf  │
 │                │   state=Running}       │                      │                        │  state=Succeeded ──▶│  final Snap
 │                │◀═ event: done ═════════│                      │                        │                     │
 │                │   {state=Succeeded,    │                      │                        │                     │
 │                │    password}           │                      │ [stream closes]        │                     │
 │ Download ─────▶│ GET /api/download/:id ▶│ store.output(id) ───▶│ read unlocked.pdf      │                     │
 │ unlocked PDF ◀─│◀── 200 application/pdf │  (Content-Disposition attachment)             │                     │
 │                │                        │                      │                        │                     │
 │                │                   … later: reaper deletes job + temp dir after JOB_TTL_SECS …              │
```

Cancellation interleaves at any point: `POST /api/jobs/:id/stop` sets `stop_flag`; the engine's per-iteration
check returns, the state becomes `Stopped`, and the sampler emits a terminal `done` event.

---

## 4. Data model

Rust types (server), with the TypeScript mirror the SPA uses. JSON is the wire format for REST and SSE.

### 4.1 Pattern grammar (shared, canonical)

| Placeholder | Character set | Size |
|---|---|---|
| `n` | `0-9` | 10 |
| `c` | `a-z` then `A-Z` | 52 |
| `a` | `0-9`, `a-z`, `A-Z` | 62 |
| `x` | printable ASCII `0x20`–`0x7E` | 95 |
| any other char | that literal character | 1 (fixed) |

```rust
/// A compiled pattern: literals fixed, placeholders expanded to per-position char sets.
pub struct CompiledPattern {
    pub template: Vec<char>,          // full pattern, placeholders included
    pub unknown_positions: Vec<usize>,// indices into `template` that vary
    pub char_sets: Vec<Vec<char>>,    // char_sets[k] is the alphabet for unknown_positions[k]
}

impl CompiledPattern {
    pub fn compile(pattern: &str) -> Result<Self, PatternError>; // Err if no placeholder
    pub fn total_combinations(&self) -> u128;                    // product of set sizes (saturating)
    pub fn candidate(&self, index: u128) -> String;             // mixed-radix decode of `index`
}
```

- **Count** = product of `char_sets[k].len()`. Note the engine today computes this as `u64`; the target
  widens to `u128` (or saturates) so the *preview* can display astronomically large spaces without overflow,
  even when the server refuses to *run* them (see practicality ceiling, [§7](#7-pattern-hint-inference)).
- **`candidate(index)`** reproduces the existing mixed-radix decode (least-significant unknown position last),
  so candidate ordering is unchanged from `cracker.rs`.

### 4.2 Job, state, progress

```rust
pub type JobId = uuid::Uuid;  // v4, opaque

pub enum JobState {
    Queued,      // accepted, not yet running (if MAX_ACTIVE_JOBS reached)
    Running,     // engine working
    Succeeded,   // password found, output written
    Failed,      // search space exhausted, or an error occurred (see `error`)
    Stopped,     // cancelled by the user
    Expired,     // TTL elapsed; temp files removed
}

pub struct Job {
    pub id: JobId,
    pub state: Mutex<JobState>,         // transitions guarded
    pub pattern: String,
    pub threads: usize,                 // already clamped to MAX_THREADS
    pub total_combinations: u128,
    pub attempts: Arc<AtomicU64>,       // bumped by the engine (as today)
    pub stop_flag: Arc<AtomicBool>,     // set by /stop (as today)
    pub progress_tx: watch::Sender<ProgressSnapshot>, // sampler publishes here
    pub upload_path: PathBuf,           // per-job temp input
    pub output_path: Option<PathBuf>,   // per-job temp output once Succeeded
    pub password: Mutex<Option<String>>,// transient; never logged/persisted
    pub error: Mutex<Option<String>>,   // user-safe message if Failed
    pub created_at: Instant,
    pub finished_at: Mutex<Option<Instant>>,
}
```

```rust
/// Snapshot pushed over SSE and returned by GET /api/jobs/:id.
#[derive(Serialize)]
pub struct ProgressSnapshot {
    pub state: JobState,          // "running" | "succeeded" | ...
    pub phase: Phase,             // Loading | Searching | Saving | Done
    pub attempts: u64,
    pub attempts_per_sec: u64,    // sampled delta / interval
    pub percent: f32,             // 0.0..=100.0 = attempts / total_combinations
    pub total_combinations: String, // u128 as string (JSON-number-safe)
    pub elapsed_ms: u64,
    pub eta_ms: Option<u64>,      // (total - attempts) / rate, when rate > 0
    pub password: Option<String>, // present only on Succeeded
    pub error: Option<String>,    // present only on Failed
}

pub enum Phase { Loading, Searching, Saving, Done }
```

### 4.3 Analyze result

```rust
#[derive(Serialize)]
pub struct AnalyzeResult {
    pub encrypted: bool,
    pub pages: Option<u32>,
    pub size_bytes: u64,
    pub pdf_version: Option<String>,        // e.g. "1.7"
    pub encryption: Option<EncryptionInfo>, // None if not encrypted / not exposed
    pub suggestions: Vec<PatternSuggestion>,
    pub token: AnalyzeToken,                // ties this analysis to the temp upload (see §5.1)
}

#[derive(Serialize)]
pub struct EncryptionInfo {
    pub revision: Option<u8>,      // standard security handler R
    pub key_bits: Option<u16>,     // 40 / 128 / 256
    pub algorithm: Option<String>, // "RC4" | "AESV2" | "AESV3" (best effort from the Encrypt dict)
}

#[derive(Serialize)]
pub struct PatternSuggestion {
    pub pattern: String,           // e.g. "[digit*8]"
    pub label: String,             // "8-digit date (DDMMYYYY / YYYYMMDD)"
    pub rationale: String,         // why it was suggested
    pub combinations: String,      // u128 as string
    pub est_seconds: Option<u64>,  // at a reference attempts/sec
    pub heavy: bool,               // true if over the practicality threshold
    pub score: u16,                // ranking weight (higher = more likely)
}
```

### 4.4 TypeScript mirror (frontend)

```ts
export type JobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'expired'
export type Phase    = 'loading' | 'searching' | 'saving' | 'done'

export interface ProgressSnapshot {
  state: JobState; phase: Phase
  attempts: number; attemptsPerSec: number; percent: number
  totalCombinations: string; elapsedMs: number; etaMs: number | null
  password: string | null; error: string | null
}
export interface PatternSuggestion {
  pattern: string; label: string; rationale: string
  combinations: string; estSeconds: number | null; heavy: boolean; score: number
}
export interface AnalyzeResult {
  encrypted: boolean; pages: number | null; sizeBytes: number
  pdfVersion: string | null
  encryption: { revision: number | null; keyBits: number | null; algorithm: string | null } | null
  suggestions: PatternSuggestion[]; token: string
}
```

---

## 5. API contract

Base path `/api`. All request/response bodies are JSON except multipart uploads and the file download.
Field names are `camelCase` on the wire (serde rename).

### 5.1 `POST /api/analyze`

Inspect an uploaded PDF and return metadata + suggested patterns. The upload is retained in a short-lived
temp slot keyed by the returned `token`, so a subsequent `POST /api/jobs` can reuse it without re-uploading.

- **Request:** `multipart/form-data`
  - `file` (required): the PDF, ≤ `MAX_UPLOAD_MB`.
- **Response `200`:** `AnalyzeResult`.
- **Status codes:**

| Code | When |
|---|---|
| `200` | Analyzed (encrypted true or false). |
| `400` | Missing `file`, not a PDF, or unparseable. |
| `413` | Over `MAX_UPLOAD_MB`. |
| `429` | Rate limited. |
| `500` | Unexpected server error. |

```jsonc
// 200
{
  "encrypted": true,
  "pages": 12,
  "sizeBytes": 348201,
  "pdfVersion": "1.7",
  "encryption": { "revision": 4, "keyBits": 128, "algorithm": "AESV2" },
  "suggestions": [
    { "pattern": "[digit*6]",  "label": "6-digit PIN", "rationale": "Common PDF open password length",
      "combinations": "1000000", "estSeconds": 2, "heavy": false, "score": 80 },
    { "pattern": "[digit*8]","label": "8-digit date (DDMMYYYY / YYYYMMDD)",
      "rationale": "Filename contains \"statement\"; dates are common for statements",
      "combinations": "100000000", "estSeconds": 210, "heavy": false, "score": 72 }
  ],
  "token": "2f3c…"   // opaque handle to the retained upload
}
```

### 5.2 `POST /api/jobs`

Start an asynchronous cracking job.

- **Request:** `multipart/form-data`
  - either `file` (the PDF) **or** `token` (an `AnalyzeResult.token` to reuse the analyzed upload);
  - `pattern` (required): the pattern string;
  - `threads` (optional): integer; clamped to `[1, MAX_THREADS]`, default server-configured (e.g. 150).
- **Response `201`:** `{ "jobId": "...", "state": "running" | "queued", "totalCombinations": "..." }`.
- **Status codes:**

| Code | When |
|---|---|
| `201` | Job created. |
| `400` | Missing/invalid pattern (e.g. no placeholder), neither `file` nor valid `token`, or `pattern` length mismatch rules. |
| `409` | PDF is not encrypted (nothing to crack). |
| `413` | Upload over limit. |
| `422` | Combination space exceeds the server ceiling and `heavy` override not provided. |
| `429` | `MAX_ACTIVE_JOBS` reached and queueing disabled. |
| `500` | Unexpected. |

### 5.3 `GET /api/jobs/:id`

Snapshot of a job's status.

- **Response `200`:** `ProgressSnapshot`.
- **Status codes:** `200` found · `404` unknown/expired ID.

### 5.4 `GET /api/jobs/:id/events`  (Server-Sent Events)

Live progress stream.

- **Response:** `200`, `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`.
- **Events:**
  - `event: progress` — `data:` is a `ProgressSnapshot` (sent every `SSE_INTERVAL_MS`, 200–500 ms).
  - `event: done` — final `ProgressSnapshot` with terminal `state` (`succeeded`/`failed`/`stopped`); the
    server then closes the stream.
  - comment heartbeats (`: ping`) keep the connection alive through idle proxies.
- **Status codes:** `200` stream opened · `404` unknown ID. A reconnect re-subscribes and immediately
  receives the current snapshot (the `watch` channel holds the latest value), then resumes.

```
event: progress
data: {"state":"running","phase":"searching","attempts":4200000,"attemptsPerSec":1850000,"percent":42.0,"totalCombinations":"10000000","elapsedMs":2270,"etaMs":3130,"password":null,"error":null}

event: done
data: {"state":"succeeded","phase":"done","attempts":7310502,"attemptsPerSec":1840000,"percent":100.0,"totalCombinations":"10000000","elapsedMs":3970,"etaMs":0,"password":"05081990","error":null}
```

### 5.5 `POST /api/jobs/:id/stop`

Cancel a running job.

- **Response `200`:** `{ "state": "stopped" }` (or the already-terminal state).
- **Status codes:** `200` accepted (idempotent) · `404` unknown ID.

### 5.6 `GET /api/download/:id`

Download the decrypted PDF for a succeeded job.

- **Response `200`:** body is the PDF.
  - `Content-Type: application/pdf`
  - `Content-Disposition: attachment; filename="<sanitized>_unlocked.pdf"`
- **Status codes:**

| Code | When |
|---|---|
| `200` | Succeeded job with an output file present. |
| `404` | Unknown ID. |
| `409` | Job exists but has not succeeded (still running / failed / stopped). |
| `410` | Succeeded but output already reaped (TTL). |

The filename in `Content-Disposition` is derived and **sanitized** — it is never used to locate the file on
disk (the path comes from the registry entry only), so a crafted original filename cannot cause traversal
(see [NFR-SEC-4](./REQUIREMENTS.md#7-security-requirements)).

### 5.7 Static & health

- `GET /` and any non-`/api` path → the built SPA (`index.html` fallback).
- `GET /api/health` → `200 {"status":"ok"}` for liveness/readiness probes.

### 5.8 Error envelope

All JSON error responses share one shape:

```jsonc
{ "error": { "code": "PDF_NOT_ENCRYPTED", "message": "This PDF is not encrypted — there is nothing to unlock." } }
```

See [§8](#8-error-handling) for the code catalogue.

---

## 6. Concurrency & job lifecycle

The tension: the engine is **CPU-bound and synchronous** (rayon + `lopdf`), while Axum is **async**. The
design keeps each in its lane.

### 6.1 Threading model

```
Tokio runtime (async)                         rayon (CPU, per job)
────────────────────                          ────────────────────
Axum handlers, SSE, middleware   ── spawn_blocking ──▶  scoped ThreadPool (threads = job.threads)
  │                                                      pool.install(|| (0..chunks).into_par_iter()…)
  │ watch::Sender<ProgressSnapshot> ◀── sampler task ◀── AtomicU64 attempts (bumped per candidate)
  ▼
SSE handler subscribes to watch::Receiver → forwards snapshots to the client
```

- **Offload.** `POST /api/jobs` calls `tokio::task::spawn_blocking(move || engine::run(...))`. Crack work
  never runs on an async worker thread, so the reactor stays responsive ([NFR-PERF-2](./REQUIREMENTS.md)).
- **Per-job scoped pool — the key refactor.** Today `cracker.rs` calls `rayon::ThreadPoolBuilder::new().build_global()`,
  which can only succeed **once per process**. A long-lived server that runs many jobs (each wanting its own
  worker count) cannot use the global pool. The engine instead builds a **local** pool per job:

  ```rust
  let pool = rayon::ThreadPoolBuilder::new().num_threads(job.threads).build()?;
  let found = pool.install(|| {
      (0..num_chunks).into_par_iter().find_map_any(|chunk| search_chunk(chunk, &ctx))
  });
  ```

  `find_map_any` replaces the shared `AtomicBool found` + `Mutex<String>` dance with rayon's own
  short-circuit, while the user-driven `stop_flag` is still checked each iteration. The pool is dropped when
  the job ends, releasing its threads.

- **Progress.** The engine bumps `attempts: AtomicU64` exactly as today (the inner loop is unchanged). A
  lightweight **sampler** `tokio::task` wakes every `SSE_INTERVAL_MS`, reads `attempts`, computes
  `attempts_per_sec` (delta/interval) and `percent`, and publishes a `ProgressSnapshot` into the job's
  `watch` channel. Sampling (not per-attempt emission) bounds SSE traffic regardless of crack speed
  ([NFR-PERF-3](./REQUIREMENTS.md)).

- **SSE fan-out.** Each `/events` connection holds a `watch::Receiver`; `watch` keeps only the latest value,
  so a slow or reconnecting client never backs up the producer — it just gets the current snapshot. (A
  `broadcast` channel is the alternative if server-side event history is ever needed; `watch` is sufficient
  here since progress is cumulative.)

### 6.2 State machine

```
            POST /api/jobs
                 │
     (active < cap) │ (active == cap, queue on)
          ┌────────┴─────────┐
          ▼                  ▼
       Running ◀──────────  Queued  ── (cap frees) ──▶ Running
          │
   ┌──────┼───────────────┬───────────────┐
   │      │               │               │
decrypt   exhausted   /stop set      load/parse err
 hit       all                        or save err
   │      │               │               │
   ▼      ▼               ▼               ▼
Succeeded  Failed       Stopped         Failed
   │          │            │               │
   └──────────┴────────────┴───────────────┘
                 │  finished_at set; output kept (if any)
                 ▼
        … JOB_TTL_SECS after finished_at …
                 ▼
             Expired  → temp dir deleted, removed from registry
```

Transitions are guarded by the `Job.state` mutex; only legal moves are allowed (e.g. `/stop` on a
`Succeeded` job is a no-op returning the terminal state).

### 6.3 Lifecycle & cleanup

- **Admission:** `POST /api/jobs` checks `MAX_ACTIVE_JOBS`. Over the cap → `Queued` (if queueing enabled) or
  `429`.
- **Temp store:** on upload, `TempStore` creates `<<base>>/<jobId>/` (`0700`), writes `upload.pdf` (`0600`).
  On success the engine writes `<<base>>/<jobId>/unlocked.pdf` (`0600`).
- **Reaper:** a periodic `tokio` task removes jobs whose `finished_at + JOB_TTL_SECS` has passed (and a
  secondary sweep removes orphaned temp dirs with no registry entry). On shutdown, a best-effort cleanup runs.
- **No persistence:** registry and temp files are ephemeral; a restart loses jobs (documented, acceptable).

---

## 7. Pattern-hint inference

`/api/analyze` returns ranked `PatternSuggestion`s. The algorithm is **rule-based and deterministic**
([FR-26](./REQUIREMENTS.md)) — no ML, fully explainable — because the server cannot know the password; it can
only rank *plausible shapes* from observable signals and common real-world PDF-password conventions.

### 7.1 Inputs (signals)

1. **Encryption facts** from `lopdf`: is it encrypted, revision/key length (older RC4/40-bit docs correlate
   with simpler, often numeric passwords).
2. **Document metadata** (Info dictionary): `Title`, `Author`, `Producer`, `CreationDate` — and keyword
   matches like "statement", "invoice", "salary", "policy", "aadhaar", "pan", "account".
3. **Filename tokens** (from the multipart part name, lowercased): the same keyword set.
4. **Structural facts:** page count and size (weak signals; e.g. a 1–2 page doc leans "receipt/statement").

> The server uses only **metadata and filename text**, never the document body, and retains none of it — in
> keeping with [NFR-SEC-9/15](./REQUIREMENTS.md#authorized-use--ethics).

### 7.2 Candidate catalogue

A fixed base catalogue of common PDF open-password shapes, each with a base score and the keywords that
boost it:

| Pattern | Label | Base score | Boosted by |
|---|---|---|---|
| `[digit*4]` | 4-digit PIN | 60 | "pin", "card" |
| `[digit*6]` | 6-digit PIN / DOB (YYMMDD) | 80 | "pin", "dob", "statement" |
| `[digit*8]` | 8-digit date (DDMMYYYY / YYYYMMDD) | 72 | "statement", "invoice", "salary", date in metadata |
| `[digit*10]` | 10-digit phone / account | 50 | "account", "mobile", "phone" |
| `[letter*4][digit*4]` style (issuer-specific) | Name prefix + digits | 40 | "policy", "aadhaar", "pan" — issuer formats (e.g. first-4-letters + DOB) |
| `[alnum*6]` | 6-char alphanumeric | 30 | fallback when no numeric signal |
| `[alnum*8]` | 8-char alphanumeric | 20 | generic fallback |

(The issuer-specific entries are data-driven so new conventions can be added without code changes.)

### 7.3 Algorithm

```
infer_hints(analyze_inputs) -> Vec<PatternSuggestion>:
    if not encrypted: return []                      # nothing to suggest
    signals = extract_keywords(filename) ∪ extract_keywords(metadata)
    candidates = CATALOGUE.clone()
    for c in candidates:
        c.score = c.base_score
        for (kw, boost) in c.boosts:
            if kw in signals: c.score += boost
        if encryption.key_bits == 40 or revision <= 2:   # legacy → simpler pw prior
            if c.is_numeric: c.score += 10
        c.combinations = compile(c.pattern).total_combinations()
        c.est_seconds  = c.combinations / REFERENCE_RATE   # REFERENCE_RATE ~ measured attempts/sec
        c.heavy        = c.combinations > PRACTICALITY_CEILING
    drop candidates where heavy and score < HEAVY_KEEP_THRESHOLD   # FR-27
    sort by (score desc, combinations asc)
    return top N (e.g. 5)
```

- **`REFERENCE_RATE`** is a conservative attempts/sec constant (optionally refined by a tiny warm-up
  measurement on the specific file), used only for display and ranking.
- **`PRACTICALITY_CEILING`** (e.g. ~10¹²) marks spaces unlikely to finish in reasonable time; such
  suggestions are dropped unless strongly indicated, and are flagged `heavy:true` when kept
  ([FR-10](./REQUIREMENTS.md), [FR-27](./REQUIREMENTS.md)).
- **Determinism:** no randomness; identical inputs → identical ordered output.

### 7.4 Client live preview (same math, no server round-trip)

`web/src/lib/pattern.ts` mirrors `CompiledPattern::total_combinations` so the preview updates per keystroke
with **no network call**; a property test ([FR-28](./REQUIREMENTS.md)) pins client == server for random
patterns. Estimated time uses the same `REFERENCE_RATE` surfaced to the client at load.

---

## 8. Error handling

### 8.1 Principles

- **Fail safe, never crash** ([NFR-REL-1](./REQUIREMENTS.md)): a bad upload or a panicking parse must end the
  *job*, not the *process*. Engine work on untrusted PDFs runs inside `spawn_blocking` with a
  `catch_unwind` boundary so a `lopdf` panic becomes a `Failed` job with a user-safe message.
- **Two audiences:** users get a short, actionable message; operators get structured logs with context —
  and **never** a password or document bytes ([NFR-SEC-9](./REQUIREMENTS.md)).
- **One envelope:** every JSON error is `{ "error": { "code", "message" } }` (§5.8).

### 8.2 Error taxonomy → HTTP / SSE mapping

| `code` | Meaning | HTTP | In SSE |
|---|---|---|---|
| `FILE_MISSING` | No `file`/`token` in the request | 400 | — |
| `NOT_A_PDF` | Upload is not a parseable PDF | 400 | — |
| `FILE_TOO_LARGE` | Over `MAX_UPLOAD_MB` | 413 | — |
| `PATTERN_EMPTY` | Pattern missing | 400 | — |
| `PATTERN_NO_PLACEHOLDER` | Pattern has no `n/c/a/x` | 400 | — |
| `PDF_NOT_ENCRYPTED` | Nothing to crack | 409 | — |
| `SPACE_TOO_LARGE` | Combination space over ceiling, no override | 422 | — |
| `TOO_MANY_JOBS` | `MAX_ACTIVE_JOBS` reached | 429 | — |
| `RATE_LIMITED` | Per-client rate exceeded | 429 | — |
| `JOB_NOT_FOUND` | Unknown/expired ID | 404 | — |
| `NOT_READY` | Download before success | 409 | — |
| `OUTPUT_EXPIRED` | Output reaped by TTL | 410 | — |
| `CRACK_EXHAUSTED` | Pattern tried fully, no match | 200 (job created) | `done` with `state:"failed"`, `error:"Password not in the described space."` |
| `ENGINE_ERROR` | Load/save/internal failure mid-job | 200 (job created) | `done` with `state:"failed"`, generic message |
| `INTERNAL` | Unexpected server error | 500 | — |

- **Request-time** failures (validation, size, admission) return the HTTP code synchronously.
- **Run-time** failures (exhaustion, parse/save errors *after* the job started) surface over SSE as a
  terminal `done` event with `state: "failed"` and a safe message — the job was already accepted.

### 8.3 Edge cases

- **Password not in space** → `Failed` / `CRACK_EXHAUSTED` (the honest, expected outcome of a wrong pattern).
- **Pattern length ≠ password length** → the search simply never matches; the UI's live preview warns when a
  pattern's length looks implausible, but the engine does not know the true length a priori.
- **`decrypt()` succeeds but `save()` fails** (disk full, perms) → `ENGINE_ERROR`; password may be known but
  no downloadable file — the SSE `done` still reports success-of-search with a save-failure note, and
  download returns `409`/`410` accordingly.
- **Client disconnects mid-stream** → the job keeps running; reconnect resumes (`watch` latest value).
- **Stop races completion** → whichever terminal state is reached first wins; `/stop` afterward is a no-op.

---

## 9. Configuration

All via environment variables with defaults ([NFR-PORT-3](./REQUIREMENTS.md)):

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Listen port. |
| `BIND_HOST` | `127.0.0.1` | Bind address; set `0.0.0.0` to expose (then set `ALLOWED_HOSTS`). |
| `ALLOWED_HOSTS` | — | Comma-separated Host allow-list when not loopback (DNS-rebinding guard). |
| `MAX_UPLOAD_MB` | `25` | Upload body cap. |
| `MAX_THREADS` | `600` | Hard ceiling on per-job worker count. |
| `DEFAULT_THREADS` | `150` | Used when a request omits `threads`. |
| `MAX_ACTIVE_JOBS` | `4` | Concurrently running jobs. |
| `JOB_TTL_SECS` | `900` | Keep a finished job + its output this long. |
| `SSE_INTERVAL_MS` | `300` | Progress sampling/emit cadence. |
| `PRACTICALITY_CEILING` | `1_000_000_000_000` | Combination space above which jobs need an explicit override. |
| `TEMP_BASE` | OS temp | Base dir for per-job temp stores. |

---

## 10. Build & deployment

### 10.1 Multi-stage Dockerfile (shape)

```dockerfile
# syntax=docker/dockerfile:1

# ── Stage 1: build the SPA ───────────────────────────────────────────────
FROM node:26-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY web/ ./
RUN npm run build                       # → /web/dist

# ── Stage 2: build the server (release) ──────────────────────────────────
FROM rust:1-slim-bookworm AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src/ ./src/
COPY build.rs ./
RUN cargo build --release --bin pdf-unlocker-server  # → /src/target/release/pdf-unlocker-server

# ── Stage 3: slim runtime ────────────────────────────────────────────────
FROM debian:bookworm-slim AS runtime
RUN useradd -u 1000 -m app
COPY --from=server /src/target/release/server /usr/local/bin/server
COPY --from=web    /web/dist                   /app/web/dist
ENV PORT=8787 BIND_HOST=0.0.0.0 WEB_DIR=/app/web/dist
USER app
EXPOSE 8787
ENTRYPOINT ["/usr/local/bin/server"]
```

Notes: build the dependency layer before copying sources (cache); the runtime stage carries **only** the
binary + static assets; it runs as a non-root user ([NFR-SEC-12](./REQUIREMENTS.md)); `WEB_DIR` tells the
server where the SPA lives.

### 10.2 docker-compose (shape)

```yaml
name: pdf-unlocker
services:
  app:
    build: { context: ., dockerfile: docker/Dockerfile }
    image: pdf-unlocker:latest
    container_name: PDF-Unlocker
    ports:
      - "${BIND_IP:-127.0.0.1}:${PORT:-8787}:8787"
    environment:
      - BIND_HOST=0.0.0.0
      - PORT=8787
      - MAX_UPLOAD_MB=25
      - MAX_THREADS=600
      - JOB_TTL_SECS=900
      - ALLOWED_HOSTS            # pass-through when exposing beyond loopback
    tmpfs:
      - /tmp                     # per-job temp store on tmpfs: fast + wiped on stop
    restart: unless-stopped
```

### 10.3 CI

The existing `.github/workflows/release.yml` (cross-platform desktop binaries) is kept and extended with a
job that builds the SPA, builds `--bin pdf-unlocker-server`, and builds/publishes the Docker image on tag push.

---

## 11. Open questions / future work

- **Resumable jobs across restarts** — would need a small persistence layer; out of scope now (no DB by
  design).
- **Warm-up rate calibration** — a short measured burst per file to make `est_seconds` accurate rather than a
  static `REFERENCE_RATE`.
- **Streaming very large uploads to disk** — current design caps at `MAX_UPLOAD_MB` and buffers to the temp
  store; raise the cap only alongside streamed multipart parsing.
- **Richer suggestion signals** — issuer-format plug-ins (bank/insurer password conventions) as a data file.
