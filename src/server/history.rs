//! Job history: a durable record of recent unlock/lock jobs, each keeping its original upload and
//! (when produced) its processed output, so the user can re-download both later.
//!
//! Stored under `${STORAGE_DIR}/history/`: one `<id>.orig.pdf`, an optional `<id>.proc.pdf`, and a
//! JSON index. Capped per the config's `history_limit` (oldest evicted, files removed). This is
//! separate from the per-job reaper, so history survives a job's normal cleanup.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// One history record (serialised `camelCase` to the frontend).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: Uuid,
    /// "unlock" or "lock".
    pub kind: String,
    pub filename: String,
    /// Epoch milliseconds.
    pub created_at: u64,
    /// "found" | "notfound" | "stopped" | "error" | "locked".
    pub status: String,
    pub has_original: bool,
    pub has_processed: bool,
    /// SHA-256 of the original file — the dedup key, so one file keeps exactly one entry.
    #[serde(default)]
    pub hash: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut s = String::with_capacity(64);
    for b in digest {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

pub struct HistoryStore {
    dir: PathBuf,
    index_path: PathBuf,
    /// Newest first.
    entries: Mutex<Vec<HistoryEntry>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl HistoryStore {
    pub fn new(base: &Path) -> std::io::Result<Self> {
        let dir = base.join("history");
        std::fs::create_dir_all(&dir)?;
        let index_path = dir.join("index.json");
        let entries = std::fs::read_to_string(&index_path)
            .ok()
            .and_then(|t| serde_json::from_str::<Vec<HistoryEntry>>(&t).ok())
            .unwrap_or_default();
        Ok(Self { dir, index_path, entries: Mutex::new(entries) })
    }

    fn orig_path(&self, id: Uuid) -> PathBuf {
        self.dir.join(format!("{id}.orig.pdf"))
    }
    fn proc_path(&self, id: Uuid) -> PathBuf {
        self.dir.join(format!("{id}.proc.pdf"))
    }

    /// Record a job, keeping **one entry per file** (dedup by content hash + kind). A success is
    /// never downgraded by a later failure: once a file is unlocked/locked, that entry (with its
    /// processed file) is kept even if you retry and fail. Trims to `limit`.
    pub fn add(
        &self,
        id: Uuid,
        kind: &str,
        filename: &str,
        status: &str,
        original: &[u8],
        processed: Option<&[u8]>,
        limit: usize,
    ) {
        if limit == 0 {
            return;
        }
        let hash = sha256_hex(original);
        let new_success = processed.is_some();
        let mut guard = self.entries.lock().unwrap();
        let existing_idx = guard.iter().position(|e| e.kind == kind && e.hash == hash);

        // Don't downgrade: an existing SUCCESS for this file survives a later failed attempt —
        // just refresh its recency so it stays near the top.
        if let Some(i) = existing_idx {
            if guard[i].has_processed && !new_success {
                let mut e = guard.remove(i);
                e.created_at = now_ms();
                let _ = std::fs::write(self.orig_path(e.id), original);
                guard.insert(0, e);
                self.persist(&guard);
                return;
            }
        }

        // Create or replace this file's single entry (reuse the existing id so its files are
        // overwritten, not orphaned).
        let target_id = existing_idx.map(|i| guard[i].id).unwrap_or(id);
        let has_original = std::fs::write(self.orig_path(target_id), original).is_ok();
        let has_processed = match processed {
            Some(bytes) => std::fs::write(self.proc_path(target_id), bytes).is_ok(),
            None => {
                let _ = std::fs::remove_file(self.proc_path(target_id));
                false
            }
        };
        if let Some(i) = existing_idx {
            guard.remove(i);
        }
        guard.insert(
            0,
            HistoryEntry {
                id: target_id,
                kind: kind.to_string(),
                filename: filename.to_string(),
                created_at: now_ms(),
                status: status.to_string(),
                has_original,
                has_processed,
                hash,
            },
        );
        // Trim oldest beyond the limit.
        while guard.len() > limit {
            if let Some(old) = guard.pop() {
                let _ = std::fs::remove_file(self.orig_path(old.id));
                let _ = std::fs::remove_file(self.proc_path(old.id));
            }
        }
        self.persist(&guard);
    }

    /// Evict the oldest entries (and their files) beyond `limit` — called when the limit is lowered
    /// in Settings, so the list matches the setting right away. `0` pauses recording (as in `add`)
    /// and deletes nothing.
    pub fn trim(&self, limit: usize) {
        if limit == 0 {
            return;
        }
        let mut guard = self.entries.lock().unwrap();
        if guard.len() <= limit {
            return;
        }
        while guard.len() > limit {
            if let Some(old) = guard.pop() {
                let _ = std::fs::remove_file(self.orig_path(old.id));
                let _ = std::fs::remove_file(self.proc_path(old.id));
            }
        }
        self.persist(&guard);
    }

    /// Newest-first entries, optionally filtered by `kind`, capped at `limit`.
    pub fn list(&self, kind: Option<&str>, limit: usize) -> Vec<HistoryEntry> {
        let guard = self.entries.lock().unwrap();
        guard
            .iter()
            .filter(|e| kind.map(|k| e.kind == k).unwrap_or(true))
            .take(limit)
            .cloned()
            .collect()
    }

    pub fn get(&self, id: Uuid) -> Option<HistoryEntry> {
        self.entries.lock().unwrap().iter().find(|e| e.id == id).cloned()
    }

    /// Remove every entry (optionally scoped to `kind`) and its files. Returns how many were removed.
    pub fn clear(&self, kind: Option<&str>) -> usize {
        let mut guard = self.entries.lock().unwrap();
        let (removed, kept): (Vec<_>, Vec<_>) =
            guard.drain(..).partition(|e| kind.map(|k| e.kind == k).unwrap_or(true));
        for e in &removed {
            let _ = std::fs::remove_file(self.orig_path(e.id));
            let _ = std::fs::remove_file(self.proc_path(e.id));
        }
        *guard = kept;
        self.persist(&guard);
        removed.len()
    }

    pub fn read_original(&self, id: Uuid) -> std::io::Result<Vec<u8>> {
        std::fs::read(self.orig_path(id))
    }
    pub fn read_processed(&self, id: Uuid) -> std::io::Result<Vec<u8>> {
        std::fs::read(self.proc_path(id))
    }

    fn persist(&self, entries: &[HistoryEntry]) {
        if let Ok(json) = serde_json::to_string(entries) {
            let tmp = self.index_path.with_extension("json.tmp");
            if std::fs::write(&tmp, json).is_ok() {
                let _ = std::fs::rename(&tmp, &self.index_path);
            }
        }
    }
}
