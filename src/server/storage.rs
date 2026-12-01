//! Local-disk storage for uploads and decrypted outputs.
//!
//! Files are kept on the local filesystem for now (the user's explicit choice): uploads land in
//! `${base}/uploads/<jobId>.pdf` and decrypted results in `${base}/outputs/<jobId>.pdf`. The base
//! directory is a mounted volume in Docker, so data survives restarts.
//!
//! Everything goes through the [`Storage`] trait so a cloud object-store backend (S3/GCS) can be
//! dropped in later without touching the handlers — only `LocalStorage` changes.

use std::io;
use std::path::{Path, PathBuf};

use uuid::Uuid;

/// Storage backend abstraction. Keyed by the opaque job UUID — never by a user-supplied name, so
/// there is no path-traversal surface.
pub trait Storage: Send + Sync {
    fn put_upload(&self, id: Uuid, bytes: &[u8]) -> io::Result<PathBuf>;
    fn put_output(&self, id: Uuid, bytes: &[u8]) -> io::Result<PathBuf>;
    fn read_output(&self, id: Uuid) -> io::Result<Vec<u8>>;
    fn has_output(&self, id: Uuid) -> bool;
    /// Remove every artefact for a job (best-effort).
    fn remove(&self, id: Uuid);
    /// A writable directory for short-lived scratch files (e.g. the PDF locker's qpdf temp files).
    fn scratch_dir(&self) -> PathBuf;
}

/// The on-disk implementation rooted at `base`.
pub struct LocalStorage {
    uploads: PathBuf,
    outputs: PathBuf,
    scratch: PathBuf,
}

impl LocalStorage {
    /// Create (or reuse) the `uploads/`, `outputs/` and `scratch/` subdirectories under `base`.
    pub fn new(base: &Path) -> io::Result<Self> {
        let uploads = base.join("uploads");
        let outputs = base.join("outputs");
        let scratch = base.join("scratch");
        std::fs::create_dir_all(&uploads)?;
        std::fs::create_dir_all(&outputs)?;
        std::fs::create_dir_all(&scratch)?;
        Ok(Self { uploads, outputs, scratch })
    }

    fn upload_path(&self, id: Uuid) -> PathBuf {
        // Hyphenated UUID only — no caller input reaches the filesystem path.
        self.uploads.join(format!("{id}.pdf"))
    }

    fn output_path(&self, id: Uuid) -> PathBuf {
        self.outputs.join(format!("{id}.pdf"))
    }
}

impl Storage for LocalStorage {
    fn put_upload(&self, id: Uuid, bytes: &[u8]) -> io::Result<PathBuf> {
        let p = self.upload_path(id);
        std::fs::write(&p, bytes)?;
        Ok(p)
    }

    fn put_output(&self, id: Uuid, bytes: &[u8]) -> io::Result<PathBuf> {
        let p = self.output_path(id);
        std::fs::write(&p, bytes)?;
        Ok(p)
    }

    fn read_output(&self, id: Uuid) -> io::Result<Vec<u8>> {
        std::fs::read(self.output_path(id))
    }

    fn has_output(&self, id: Uuid) -> bool {
        self.output_path(id).is_file()
    }

    fn remove(&self, id: Uuid) {
        let _ = std::fs::remove_file(self.upload_path(id));
        let _ = std::fs::remove_file(self.output_path(id));
    }

    fn scratch_dir(&self) -> PathBuf {
        self.scratch.clone()
    }
}
