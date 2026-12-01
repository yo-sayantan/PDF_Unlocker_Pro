//! PDF **locking** — encrypt a PDF with a user password (AES-256) via `qpdf`.
//!
//! Unlike cracking (a pure-Rust hot loop), encryption runs once per request, so correctness beats
//! raw speed: we delegate to `qpdf`, the industry-standard PDF tool, which produces spec-compliant
//! AES-256 encrypted PDFs. The password is passed through a temporary `@argfile` (mode 0600) rather
//! than argv, so it never shows up in the container's process list.

use std::path::Path;
use std::process::Command;

use axum::{
    extract::{Multipart, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use lopdf::Document;
use uuid::Uuid;

use super::routes::{enforce_size, read_upload, sanitize_filename, ApiError};
use super::AppState;

/// Encrypt the uploaded PDF with the supplied password and stream it back as a download.
pub async fn lock_pdf(
    State(state): State<AppState>,
    multipart: Multipart,
) -> Result<Response, ApiError> {
    let upload = read_upload(multipart).await?;
    enforce_size(&state, upload.bytes.len())?;

    let password = upload
        .password
        .filter(|p| !p.is_empty())
        .ok_or_else(|| ApiError::bad("A password is required to lock the PDF."))?;

    let filename = sanitize_filename(upload.filename.as_deref().unwrap_or("document.pdf"));
    let scratch = state.storage.scratch_dir();
    let bytes = upload.bytes;
    let original = bytes.clone(); // kept for History before the bytes move into the worker

    // qpdf is a blocking subprocess — keep it off the async runtime threads.
    let locked = tokio::task::spawn_blocking(move || encrypt_with_qpdf(&bytes, &password, &scratch))
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("Worker failed: {e}")))?
        .map_err(LockError::into_api)?;

    // Record in History (original + locked output).
    let limit = state.config.read().unwrap().history_limit;
    state.history.add(Uuid::new_v4(), "lock", &filename, "locked", &original, Some(locked.as_slice()), limit);

    let download_name = locked_name(&filename);
    let headers = [
        (header::CONTENT_TYPE, "application/pdf".to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{download_name}\"")),
    ];
    Ok((headers, locked).into_response())
}

/// Why locking failed.
enum LockError {
    NotPdf(String),
    AlreadyEncrypted,
    Io(String),
    Qpdf(String),
}

impl LockError {
    fn into_api(self) -> ApiError {
        match self {
            LockError::NotPdf(m) => ApiError::bad(format!("This file isn't a readable PDF: {m}")),
            LockError::AlreadyEncrypted => ApiError::bad(
                "This PDF is already password-protected. Unlock it first, then lock it with a new password.",
            ),
            LockError::Io(m) => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, m),
            LockError::Qpdf(m) => ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, format!("Encryption failed: {m}")),
        }
    }
}

/// Run `qpdf --encrypt <pw> <pw> 256 -- in out`, with the options (incl. the password) in a
/// private `@argfile` so the password stays out of the process list. Returns the encrypted bytes.
fn encrypt_with_qpdf(input: &[u8], password: &str, scratch: &Path) -> Result<Vec<u8>, LockError> {
    // Validate it's a PDF and not already encrypted (qpdf would need the existing password).
    let doc = Document::load_mem(input).map_err(|e| LockError::NotPdf(e.to_string()))?;
    if doc.is_encrypted() {
        return Err(LockError::AlreadyEncrypted);
    }

    let id = Uuid::new_v4();
    let in_path = scratch.join(format!("{id}.in.pdf"));
    let out_path = scratch.join(format!("{id}.out.pdf"));
    let args_path = scratch.join(format!("{id}.args"));

    std::fs::write(&in_path, input).map_err(|e| LockError::Io(e.to_string()))?;
    // Both the user (open) and owner password are set to the typed password: one password unlocks
    // and fully controls the file. 256 selects AES-256 (R6).
    let args = format!("--encrypt\n{password}\n{password}\n256\n--\n");
    if let Err(e) = write_private(&args_path, args.as_bytes()) {
        let _ = std::fs::remove_file(&in_path);
        return Err(LockError::Io(e.to_string()));
    }

    let result = Command::new("qpdf")
        .arg(format!("@{}", args_path.display()))
        .arg(&in_path)
        .arg(&out_path)
        .output();

    // Always scrub the input and the password-bearing argfile.
    let _ = std::fs::remove_file(&in_path);
    let _ = std::fs::remove_file(&args_path);

    let output = match result {
        Ok(o) => o,
        Err(e) => {
            let _ = std::fs::remove_file(&out_path);
            return Err(LockError::Qpdf(format!("could not run qpdf ({e})")));
        }
    };

    // qpdf exit codes: 0 = success, 3 = success with warnings (output still written), 2 = error.
    let ok = output.status.success() || output.status.code() == Some(3);
    let bytes = if ok && out_path.exists() {
        std::fs::read(&out_path).ok()
    } else {
        None
    };
    let _ = std::fs::remove_file(&out_path);

    match bytes {
        Some(b) if !b.is_empty() => Ok(b),
        _ => Err(LockError::Qpdf(first_line(&output.stderr))),
    }
}

/// Write `bytes` to `path` with 0600 permissions on Unix (the argfile holds the password).
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(bytes)
}

/// First non-empty line of qpdf's stderr, for a concise error message.
fn first_line(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("qpdf reported an unknown error")
        .to_string()
}

/// `report.pdf` → `report_locked.pdf`.
fn locked_name(filename: &str) -> String {
    match filename.strip_suffix(".pdf").or_else(|| filename.strip_suffix(".PDF")) {
        Some(stem) => format!("{stem}_locked.pdf"),
        None => format!("{filename}_locked.pdf"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locked_name_appends() {
        assert_eq!(locked_name("report.pdf"), "report_locked.pdf");
        assert_eq!(locked_name("scan.PDF"), "scan_locked.pdf");
        assert_eq!(locked_name("noext"), "noext_locked.pdf");
    }

    #[test]
    fn first_line_picks_first_nonempty() {
        assert_eq!(first_line(b"\n\n  boom  \nmore"), "boom");
        assert_eq!(first_line(b""), "qpdf reported an unknown error");
    }
}
