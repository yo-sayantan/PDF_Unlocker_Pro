//! The UI-editable runtime configuration.
//!
//! One JSON document holds every tunable the operator can change from the Settings panel —
//! worker count, the speed/effort trade-off, the engine strategy and the upload limit. It is
//! seeded from the tracked defaults (`config/pdf-unlocker.config.json`) on first run, then lives
//! in the **writable storage directory** (`${STORAGE_DIR}/config.json`) so edits survive restarts
//! and container redeploys (the storage dir is a mounted volume — see `docker/`).
//!
//! The engine never reads this file directly; the server resolves a config into an
//! [`engine::Tuning`] per job. That keeps the engine pure and the config a server concern.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::engine::Tuning;

/// The speed ⇄ thoroughness trade-off. Higher effort = finer work-splitting (better CPU use on
/// large search spaces) and smoother progress, at a little scheduling overhead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    /// Coarse chunks, lowest overhead — good for small search spaces or shared machines.
    Low,
    /// Sensible default.
    Balanced,
    /// Finest chunks and most frequent progress — squeezes the most out of many cores.
    Max,
}

impl Default for Effort {
    fn default() -> Self {
        Effort::Balanced
    }
}

impl Effort {
    /// Chunks-per-thread and progress-flush interval for this effort level.
    fn chunk_mult_and_flush(self) -> (usize, u64) {
        // Flush interval is how many attempts a worker batches before updating the shared
        // progress counter. Smaller = more frequent, finer-grained updates (smoother progress
        // bar), at a negligible cost (an atomic add is far cheaper than the crypto per candidate).
        match self {
            Effort::Low => (4, 4_096),
            Effort::Balanced => (16, 1_024),
            Effort::Max => (64, 256),
        }
    }
}

/// How candidates are verified.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineMode {
    /// Clone-free crypto verification (orders of magnitude faster). Falls back automatically for
    /// handlers it can't model.
    Fast,
    /// Always use the lopdf clone+decrypt path. Slower, but a safety valve if `fast` ever
    /// misbehaves on an unusual file.
    Safe,
}

impl Default for EngineMode {
    fn default() -> Self {
        EngineMode::Fast
    }
}

/// The whole editable configuration. `camelCase` on the wire to match the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    /// Default number of worker threads. `0` means "auto" (= logical CPU count).
    pub workers: usize,
    /// Upper bound the UI slider allows and the server clamps to.
    pub max_workers: usize,
    pub effort: Effort,
    pub engine_mode: EngineMode,
    /// Maximum accepted upload size, in megabytes.
    pub max_upload_mb: usize,
    /// How long a finished job's files are kept before cleanup, in minutes (`0` = keep until exit).
    pub retention_minutes: u64,
    /// Largest search space (pattern combinations) the server will accept — guards against a
    /// pattern that would never finish.
    pub max_combinations: u64,
    /// How many recent jobs to keep in History IN TOTAL (unlock + lock combined), with their
    /// original + processed files. `0` pauses recording without deleting existing entries.
    pub history_limit: usize,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            workers: 0, // auto
            max_workers: 512,
            effort: Effort::Balanced,
            engine_mode: EngineMode::Fast,
            max_upload_mb: 50,
            retention_minutes: 120,
            max_combinations: 1_000_000_000_000, // 1e12
            history_limit: 50,
        }
    }
}

impl AppConfig {
    /// Resolve the effective thread count (auto → CPU count), clamped to `[1, max_workers]`.
    pub fn resolved_workers(&self, requested: Option<usize>) -> usize {
        let base = requested
            .filter(|&r| r > 0)
            .or(if self.workers > 0 { Some(self.workers) } else { None })
            .unwrap_or_else(|| num_cpus::get());
        base.clamp(1, self.max_workers.max(1))
    }

    /// Build the engine [`Tuning`] for a job, honouring an optional per-request worker override.
    pub fn tuning(&self, requested_workers: Option<usize>, requested_effort: Option<Effort>) -> Tuning {
        let effort = requested_effort.unwrap_or(self.effort);
        let (chunk_mult, flush_interval) = effort.chunk_mult_and_flush();
        Tuning {
            threads: self.resolved_workers(requested_workers),
            chunk_mult,
            flush_interval,
            safe_mode: self.engine_mode == EngineMode::Safe,
            max_combinations: self.max_combinations,
        }
    }

    /// Validate and normalise values coming from the UI (defends against junk in a PUT body).
    pub fn sanitized(mut self) -> Self {
        self.max_workers = self.max_workers.clamp(1, 4096);
        if self.workers > self.max_workers {
            self.workers = self.max_workers;
        }
        self.max_upload_mb = self.max_upload_mb.clamp(1, 2048);
        self.max_combinations = self.max_combinations.clamp(100, 100_000_000_000_000); // 1e14 ceiling
        self.history_limit = self.history_limit.min(500);
        // Cap retention at ~1 year so the reaper's `retention_minutes * 60` can never overflow u64
        // (and so a fat-fingered value can't wedge cleanup forever).
        self.retention_minutes = self.retention_minutes.min(525_600);
        self
    }

    /// Load the config from `path`, seeding it from `defaults_path` (or built-in defaults) if it
    /// doesn't exist yet. Never fails hard — a corrupt file falls back to defaults.
    pub fn load_or_seed(path: &Path, defaults_path: Option<&Path>) -> Self {
        if let Ok(text) = std::fs::read_to_string(path) {
            if let Ok(cfg) = serde_json::from_str::<AppConfig>(&text) {
                return cfg.sanitized();
            }
        }
        // Seed from tracked defaults if present, else built-in.
        let seed = defaults_path
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|t| serde_json::from_str::<AppConfig>(&t).ok())
            .unwrap_or_default()
            .sanitized();
        let _ = seed.save(path);
        seed
    }

    /// Atomically write the config to `path` (temp file + rename).
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let tmp = tmp_sibling(path);
        let json = serde_json::to_string_pretty(self).unwrap_or_else(|_| "{}".into());
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, path)
    }
}

fn tmp_sibling(path: &Path) -> PathBuf {
    let mut t = path.as_os_str().to_owned();
    t.push(".tmp");
    PathBuf::from(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_workers_resolve_to_cpu_count() {
        let c = AppConfig::default();
        assert_eq!(c.resolved_workers(None), num_cpus::get().clamp(1, c.max_workers));
    }

    #[test]
    fn request_override_is_clamped() {
        let c = AppConfig::default();
        assert_eq!(c.resolved_workers(Some(1_000_000)), c.max_workers);
        assert_eq!(c.resolved_workers(Some(8)), 8);
    }

    #[test]
    fn sanitize_bounds_upload_and_workers() {
        let c = AppConfig { workers: 9999, max_workers: 32, max_upload_mb: 99999, ..Default::default() }
            .sanitized();
        assert_eq!(c.max_workers, 32);
        assert_eq!(c.workers, 32);
        assert_eq!(c.max_upload_mb, 2048);
    }

    #[test]
    fn effort_tunes_chunks() {
        let c = AppConfig::default();
        assert_eq!(c.tuning(None, Some(Effort::Max)).chunk_mult, 64);
        assert_eq!(c.tuning(None, Some(Effort::Low)).chunk_mult, 4);
    }
}
