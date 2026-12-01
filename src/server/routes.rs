//! HTTP handlers: analyze, create/inspect/stop jobs, SSE progress, download, and config.

use std::convert::Infallible;

use axum::{
    extract::{Multipart, Path, Query, State},
    http::{header, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    Json,
};
use futures::Stream;
use serde::Serialize;
use serde_json::json;
use uuid::Uuid;

use crate::config::{AppConfig, Effort};
use crate::engine::{self, CompiledPattern};

use super::jobs::{self, Job};
use super::AppState;

/// Uniform JSON error response.
pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    pub(crate) fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into() }
    }
    pub(crate) fn bad(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

/// Health check for container orchestration.
pub async fn health() -> impl IntoResponse {
    Json(json!({ "status": "ok", "service": "pdf-unlocker", "version": env!("CARGO_PKG_VERSION") }))
}

// ── Config ─────────────────────────────────────────────────────────────────────────────────────

pub async fn get_config(State(state): State<AppState>) -> impl IntoResponse {
    let cfg = state.config.read().unwrap().clone();
    Json(cfg)
}

pub async fn put_config(
    State(state): State<AppState>,
    Json(incoming): Json<AppConfig>,
) -> Result<impl IntoResponse, ApiError> {
    let sanitized = incoming.sanitized();
    {
        let mut guard = state.config.write().unwrap();
        *guard = sanitized.clone();
    }
    sanitized
        .save(&state.config_path)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save config: {e}")))?;
    state.history.trim(sanitized.history_limit);
    Ok(Json(sanitized))
}

// ── Analyze ──────────────────────────────────────────────────────────────────────────────────

pub async fn analyze(
    State(state): State<AppState>,
    multipart: Multipart,
) -> Result<impl IntoResponse, ApiError> {
    let upload = read_upload(multipart).await?;
    enforce_size(&state, upload.bytes.len())?;
    let result = engine::analyze(&upload.bytes);
    Ok(Json(result))
}

// ── Jobs ───────────────────────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobCreated {
    id: Uuid,
    total: u64,
    filename: String,
}

pub async fn create_job(
    State(state): State<AppState>,
    multipart: Multipart,
) -> Result<impl IntoResponse, ApiError> {
    let upload = read_upload(multipart).await?;
    enforce_size(&state, upload.bytes.len())?;

    let pattern = upload
        .pattern
        .ok_or_else(|| ApiError::bad("A password pattern is required."))?;

    // Validate the pattern up front so the client gets a 400, not a failed job.
    let compiled = CompiledPattern::compile(&pattern).map_err(|e| ApiError::bad(e.to_string()))?;
    let total = compiled
        .combinations()
        .ok_or_else(|| ApiError::bad("Pattern search space overflows — narrow it."))?;
    let max_combos = state.config.read().unwrap().max_combinations as u128;
    if total > max_combos {
        return Err(ApiError::bad(format!(
            "Search space too large ({total} combinations). Narrow the pattern or raise the limit in Settings."
        )));
    }

    let tuning = {
        let cfg = state.config.read().unwrap();
        cfg.tuning(upload.threads, upload.effort)
    };

    let id = Uuid::new_v4();
    let filename = sanitize_filename(upload.filename.as_deref().unwrap_or("document.pdf"));
    state
        .storage
        .put_upload(id, &upload.bytes)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not store upload: {e}")))?;

    let job = Job::new(id, filename.clone(), pattern, total as u64);
    state.jobs.insert(job.clone());
    jobs::spawn(state.clone(), job, upload.bytes, tuning);

    Ok((StatusCode::CREATED, Json(JobCreated { id, total: total as u64, filename })))
}

pub async fn get_job(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, ApiError> {
    let job = state
        .jobs
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No such job."))?;
    Ok(Json(job.snapshot()))
}

pub async fn stop_job(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, ApiError> {
    let job = state
        .jobs
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No such job."))?;
    job.stop.store(true, std::sync::atomic::Ordering::SeqCst);
    Ok((StatusCode::ACCEPTED, Json(json!({ "stopping": true }))))
}

/// Server-Sent Events stream of [`ProgressSnapshot`]s until the job reaches a terminal state.
pub async fn job_events(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let job = state
        .jobs
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No such job."))?;
    let mut rx = job.subscribe();

    let stream = async_stream::stream! {
        // Emit the current state immediately so a late subscriber isn't blank.
        {
            let snap = rx.borrow().clone();
            yield Ok::<_, Infallible>(Event::default().data(serde_json::to_string(&snap).unwrap_or_default()));
            if snap.state.is_terminal() {
                return;
            }
        }
        while rx.changed().await.is_ok() {
            let snap = rx.borrow().clone();
            let terminal = snap.state.is_terminal();
            yield Ok::<_, Infallible>(Event::default().data(serde_json::to_string(&snap).unwrap_or_default()));
            if terminal {
                break;
            }
        }
    };

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

/// Download the decrypted PDF for a finished job.
pub async fn download(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, ApiError> {
    let job = state
        .jobs
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No such job."))?;

    let state_now = *job.state.lock().unwrap();
    if state_now != super::jobs::JobState::Found {
        return Err(ApiError::new(StatusCode::CONFLICT, "No decrypted file is available for this job yet."));
    }
    let bytes = state
        .storage
        .read_output(id)
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "Decrypted file is no longer available."))?;

    let download_name = unlocked_name(&job.filename);
    let headers = [
        (header::CONTENT_TYPE, "application/pdf".to_string()),
        (
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{download_name}\""),
        ),
    ];
    Ok((headers, bytes))
}

// ── History ──────────────────────────────────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
pub struct HistoryQuery {
    pub kind: Option<String>,
    pub limit: Option<usize>,
}

pub async fn history_list(
    State(state): State<AppState>,
    Query(q): Query<HistoryQuery>,
) -> impl IntoResponse {
    let limit = q.limit.unwrap_or(50).min(500);
    Json(state.history.list(q.kind.as_deref(), limit))
}

/// Clear history — optionally scoped to `?kind=unlock|lock` (omit to clear everything).
pub async fn history_clear(
    State(state): State<AppState>,
    Query(q): Query<HistoryQuery>,
) -> impl IntoResponse {
    let removed = state.history.clear(q.kind.as_deref());
    Json(json!({ "removed": removed }))
}

pub async fn history_original(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, ApiError> {
    let entry = state
        .history
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No such history item."))?;
    let bytes = state
        .history
        .read_original(id)
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "Original file is no longer available."))?;
    let name = sanitize_filename(&entry.filename);
    Ok(pdf_attachment(&name, bytes))
}

pub async fn history_processed(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<impl IntoResponse, ApiError> {
    let entry = state
        .history
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No such history item."))?;
    let bytes = state
        .history
        .read_processed(id)
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "Processed file is no longer available."))?;
    let base = sanitize_filename(&entry.filename);
    let stem = base.strip_suffix(".pdf").or_else(|| base.strip_suffix(".PDF")).unwrap_or(base.as_str());
    let suffix = if entry.kind == "lock" { "locked" } else { "unlocked" };
    Ok(pdf_attachment(&format!("{stem}_{suffix}.pdf"), bytes))
}

/// Build a `application/pdf` attachment response with a given download filename.
fn pdf_attachment(download_name: &str, bytes: Vec<u8>) -> impl IntoResponse {
    let headers = [
        (header::CONTENT_TYPE, "application/pdf".to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{download_name}\"")),
    ];
    (headers, bytes)
}

// ── Multipart helpers ────────────────────────────────────────────────────────────────────────

pub(crate) struct Upload {
    pub(crate) bytes: Vec<u8>,
    pub(crate) filename: Option<String>,
    pub(crate) pattern: Option<String>,
    pub(crate) threads: Option<usize>,
    pub(crate) effort: Option<Effort>,
    pub(crate) password: Option<String>,
}

/// Read the shared multipart shape: a `file` part plus optional `pattern`/`threads`/`effort`/
/// `password` text fields (used by both the unlock and lock endpoints).
pub(crate) async fn read_upload(mut multipart: Multipart) -> Result<Upload, ApiError> {
    let mut bytes: Option<Vec<u8>> = None;
    let mut filename: Option<String> = None;
    let mut pattern: Option<String> = None;
    let mut threads: Option<usize> = None;
    let mut effort: Option<Effort> = None;
    let mut password: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad(format!("Malformed upload: {e}")))?
    {
        match field.name() {
            Some("file") => {
                filename = field.file_name().map(|s| s.to_string());
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad(format!("Could not read file: {e}")))?;
                bytes = Some(data.to_vec());
            }
            Some("pattern") => {
                pattern = field.text().await.ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            }
            Some("threads") | Some("workers") => {
                threads = field.text().await.ok().and_then(|s| s.trim().parse::<usize>().ok());
            }
            Some("effort") => {
                effort = field.text().await.ok().and_then(|s| parse_effort(s.trim()));
            }
            Some("password") => {
                // Keep passwords verbatim except stray CR/LF (single-line web input).
                password = field
                    .text()
                    .await
                    .ok()
                    .map(|s| s.replace(['\r', '\n'], ""))
                    .filter(|s| !s.is_empty());
            }
            _ => {
                let _ = field.bytes().await; // drain unknown fields
            }
        }
    }

    let bytes = bytes.ok_or_else(|| ApiError::bad("No file was uploaded (expected a 'file' part)."))?;
    if bytes.is_empty() {
        return Err(ApiError::bad("The uploaded file is empty."));
    }
    Ok(Upload { bytes, filename, pattern, threads, effort, password })
}

fn parse_effort(s: &str) -> Option<Effort> {
    match s.to_ascii_lowercase().as_str() {
        "low" => Some(Effort::Low),
        "balanced" => Some(Effort::Balanced),
        "max" => Some(Effort::Max),
        _ => None,
    }
}

pub(crate) fn enforce_size(state: &AppState, len: usize) -> Result<(), ApiError> {
    let max_mb = state.config.read().unwrap().max_upload_mb;
    let max = max_mb * 1024 * 1024;
    if len > max {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("File is larger than the {max_mb} MB limit."),
        ));
    }
    Ok(())
}

/// Keep only safe characters so a crafted upload name can't inject into the Content-Disposition
/// header or wander the filesystem (the filename is only ever used in that header).
pub(crate) fn sanitize_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '))
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "document.pdf".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unlocked_name(filename: &str) -> String {
    match filename.strip_suffix(".pdf").or_else(|| filename.strip_suffix(".PDF")) {
        Some(stem) => format!("{stem}_unlocked.pdf"),
        None => format!("{filename}_unlocked.pdf"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_paths_and_quotes() {
        assert_eq!(sanitize_filename("../../etc/pa\"ss.pdf"), "etcpass.pdf");
        assert_eq!(sanitize_filename("my report.pdf"), "my report.pdf");
        assert_eq!(sanitize_filename(""), "document.pdf");
    }

    #[test]
    fn unlocked_name_appends() {
        assert_eq!(unlocked_name("report.pdf"), "report_unlocked.pdf");
        assert_eq!(unlocked_name("noext"), "noext_unlocked.pdf");
    }
}
