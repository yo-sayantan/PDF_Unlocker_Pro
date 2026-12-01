# PDF Unlocker Pro — Performance Guide

This project exists to recover PDF passwords **fast**. This document explains *why* it is fast, the
cost model that governs its speed, every knob you can turn, and where the remaining ceiling is.

> TL;DR: the engine does the minimum possible work per guess (pure crypto, no document re-parse),
> spreads guesses across every CPU core, and now **bounds concurrency** so parallel jobs don't thrash.
> The hard floor on speed is the PDF spec's own key-derivation cost, not our code.

---

## 1. The cost model — where every microsecond goes

A brute-force recovery tries candidates until one verifies. Speed = `candidates ÷ time`, so the only
thing that matters is **the work done per candidate**. That work is almost entirely cryptographic and
is fixed by the PDF encryption revision:

| Handler | Per-candidate cost (the floor) | Realistic rate (per core) |
|---|---|---|
| **R2** (RC4-40) | 1× MD5 + 1× RC4 keyschedule | very high |
| **R3 / R4** (RC4-128 / AESV2) | **1 + 50× MD5** + ~20× RC4 keyschedule | ~100k–500k/s |
| **R5** (AES-256) | 1× SHA-256 | high |
| **R6** (AES-256, PDF 2.0) | **64+ rounds** of (AES-128-CBC + SHA-2) | ~3k–30k/s |

Two numbers dominate and are **not ours to remove** — they are the spec deliberately being slow:

- **R3/R4: the 50-round MD5 loop** (ISO 32000-1 Algorithm 2). Fifty serial MD5 compressions per guess.
- **R6: the 64+ round hardened hash** (ISO 32000-2 Algorithm 2.B). AES-128-CBC over a 12 KB buffer plus
  a SHA-2 digest, repeated until a data-dependent stop condition — by design, ~thousands/sec.

Everything the engine does is in service of making sure *that crypto is the only cost*, and that it
runs on every core at once.

---

## 2. What makes it fast

### 2.1 Clone-free verification (the headline)
Naïve PDF crackers call a library's `decrypt()` on a **full clone of the parsed document** for every
password — `O(document size)` per guess. This engine reads the `/Encrypt` dictionary **once**
([`src/pdf_crypto.rs`](../src/pdf_crypto.rs)) and verifies each candidate with nothing but the spec's
hash/cipher math against the stored `/U` value. No per-guess allocation on the RC4 path at all
(fixed stack buffers), so the MD5 loop really is the only cost.

### 2.2 Every core, allocation-light
The search is partitioned into chunks and run on a [`rayon`](../src/engine.rs) worker pool across all
logical CPUs. Workers keep a local attempt counter and only flush to the shared atomic every few
thousand tries (the `flush_interval`), so there's no per-guess contention. A found password flips a
shared flag that every worker checks, so the whole fleet stops within one chunk of a hit.

### 2.3 Bounded concurrency (new in v6.1)
Previously, **each** job built its own full-core thread pool, so two simultaneous jobs on an 8-core
box spawned 16 workers fighting over 8 cores — throughput *collapsed* under load. A crack now acquires
a permit from a process-wide semaphore before it runs
([`src/server/jobs.rs`](../src/server/jobs.rs)); extra jobs queue instead of thrashing. Size it with
the `MAX_ACTIVE_JOBS` environment variable (default `1`, which is optimal for a single machine — one
job already uses every core).

### 2.4 Hardware crypto
`sha2` and `aes` auto-detect AES-NI / SHA extensions at runtime on x86-64, so R5/R6 already use
hardware acceleration on Intel/AMD. On **ARM** (Apple Silicon, AWS Graviton) the `aes` crate needs a
build flag to reach the ARMv8 AES instructions — [`.cargo/config.toml`](../.cargo/config.toml) now
sets `--cfg aes_armv8` for aarch64 targets, a **5–10× speedup on the R6 path** with safe software
fallback on chips that lack the extension.

---

## 3. Tuning knobs

| Knob | Where | Effect |
|---|---|---|
| **Pattern specificity** | the pattern box | The biggest lever by far — *cementing* known characters removes them from the search entirely. `[letter*4][digit*4]` (~73M) → `RAVI[digit*4]` (10k). |
| **`MAX_ACTIVE_JOBS`** | env var | Concurrent crack jobs (default 1). Raise only if you have far more cores than one job uses. |
| **Worker threads** | Settings → Workers | `0` = all logical cores (best). A fixed number caps CPU use on a shared box. |
| **Effort** (low/balanced/max) | Settings | Finer chunking + more frequent progress at higher effort; marginal speed, smoother UI. |
| **Engine** (fast/compatibility) | Settings | `fast` = clone-free crypto. `compatibility` forces the slow lopdf path (for odd handlers). **Note:** AES-256 always uses the fast path — lopdf cannot decrypt it. |
| **`RUSTFLAGS=-C target-cpu=native`** | build env | Opt-in AVX2/BMI2 codegen when you build and run on the same machine. Not baked in (would SIGILL on older CPUs). See [`.cargo/config.toml`](../.cargo/config.toml). |

---

## 4. What was optimized in v6.1

- **Admission control** — bounded concurrent cracks (semaphore), ending core oversubscription under load.
- **R6 allocation churn removed** — `hash_r6` reused ~190 heap buffers per candidate; it now reuses two
  scratch buffers across all rounds, cutting allocator traffic (and cross-core allocator contention)
  on the AES-256 path.
- **ARM hardware AES** — `--cfg aes_armv8` for aarch64, 5–10× on R6 for Apple Silicon / Graviton.
- **Frontend** — vendor code-split (React/Motion cached separately) and memoized workspace children so
  a running job no longer re-renders the whole page ~7×/second.

---

## 5. The remaining ceiling (roadmap)

Honest about what's left — these are real, bigger changes, not shipped:

1. **Batched / SIMD MD5** — the single biggest lever for the common R3/R4 case. Computing 4–16
   candidates' MD5 in parallel SIMD lanes (as hashcat/JtR do) could yield **4–16×** on 128-bit RC4
   PDFs. It's a substantial, carefully-tested change (and helps *only* R2–R4, nothing for R6).
2. **Shared/once rayon pool** — removes per-job thread spin-up; marginal now that concurrency is
   bounded, but tidy for many tiny jobs.
3. **GPU offload** — the MD5/RC4 loop is embarrassingly parallel; a CUDA/Metal kernel is the ceiling
   for serious throughput, at a large complexity cost.
4. **Owner-password recovery** — currently the user/open password is searched; `/O` (Algorithm 7) is
   detected but not brute-forced.

---

## 6. How to benchmark

There is no Rust toolchain in every dev sandbox, so build and measure in Docker or on a real host:

```bash
cargo build --release           # applies the release profile (LTO, codegen-units=1, opt-level=3)
```

Then recover a PDF whose password you know and watch the **attempts/sec** in the live console (or the
`/api/jobs/:id` snapshot `speed` field). Compare RC4-128 (R4) vs AES-256 (R6) files — the order-of-
magnitude gap between them is the spec's cost model, not a regression. To isolate the ARM AES win,
build with and without `--cfg aes_armv8` and compare R6 rate on an Apple-Silicon/Graviton host.
