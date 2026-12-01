//! Backwards-compatible desktop wrapper around [`crate::engine`].
//!
//! The terminal UI (`cli.rs`) and the Windows GUI (`gui.rs`) call this with the original
//! signature. It now delegates to the shared engine (so the desktop app gets the same clone-free
//! speed-up as the web service) and writes the decrypted file next to the input, as before.

use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;

use crate::engine::{self, Tuning};

/// Recover the password for `filename` matching `pattern`, writing `<name>_unlocked.pdf` on success.
/// Returns the found password, or a human-readable error string.
pub fn run_password_cracker(
    filename: &str,
    pattern: &str,
    num_threads: usize,
    stop_flag: Arc<AtomicBool>,
    progress_counter: Arc<AtomicU64>,
) -> Result<String, String> {
    let bytes = std::fs::read(filename).map_err(|e| format!("Failed to open PDF: {e}"))?;

    let tuning = Tuning { threads: num_threads.max(1), ..Tuning::default() };

    match engine::crack(&bytes, pattern, tuning, stop_flag, progress_counter) {
        Ok(result) => {
            let out = filename
                .strip_suffix(".pdf")
                .map(|s| format!("{s}_unlocked.pdf"))
                .unwrap_or_else(|| format!("{filename}_unlocked.pdf"));
            std::fs::write(&out, &result.unlocked)
                .map_err(|e| format!("Found password '{}', but could not save output: {e}", result.password))?;
            Ok(result.password)
        }
        Err(e) => Err(e.to_string()),
    }
}
