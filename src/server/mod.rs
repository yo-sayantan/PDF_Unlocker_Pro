//! The Axum web service: state, router and bootstrap.
//!
//! Configuration is entirely via environment variables (12-factor), each with a sane default:
//!
//! | Env | Default | Meaning |
//! |-----|---------|---------|
//! | `BIND_ADDR` | `0.0.0.0:5080` | address the HTTP server binds |
//! | `STORAGE_DIR` | `./storage` | writable dir for uploads/outputs/config |
//! | `WEB_DIR` | `./web/dist` | built frontend to serve |
//! | `CONFIG_DEFAULTS` | `./config/pdf-unlocker.config.json` | tracked seed for first-run config |

pub mod history;
pub mod jobs;
pub mod lock;
pub mod routes;
pub mod storage;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post},
    Router,
};
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::config::AppConfig;

use self::history::HistoryStore;
use self::jobs::JobRegistry;
use self::storage::{LocalStorage, Storage};

/// Shared, cheaply-clonable application state (every field is an `Arc`).
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<RwLock<AppConfig>>,
    pub config_path: PathBuf,
    pub storage: Arc<dyn Storage>,
    pub jobs: Arc<JobRegistry>,
    pub history: Arc<HistoryStore>,
    /// Bounds how many CPU-bound recovery jobs run at once. Each crack saturates every core, so
    /// running several concurrently just thrashes; extra jobs queue for a permit. Sized at startup
    /// from `MAX_ACTIVE_JOBS` (default 1).
    pub job_limiter: Arc<tokio::sync::Semaphore>,
}

/// Build the application router around a given state and static web directory.
pub fn router(state: AppState, web_dir: PathBuf) -> Router {
    let index = web_dir.join("index.html");

    let api = Router::new()
        .route("/health", get(routes::health))
        .route("/config", get(routes::get_config).put(routes::put_config))
        .route("/analyze", post(routes::analyze))
        .route("/lock", post(lock::lock_pdf))
        .route("/jobs", post(routes::create_job))
        .route("/jobs/:id", get(routes::get_job))
        .route("/jobs/:id/events", get(routes::job_events))
        .route("/jobs/:id/stop", post(routes::stop_job))
        .route("/download/:id", get(routes::download))
        .route("/history", get(routes::history_list).delete(routes::history_clear))
        .route("/history/:id/original", get(routes::history_original))
        .route("/history/:id/processed", get(routes::history_processed))
        // Generous transport ceiling; the real per-file limit is enforced live from config.
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024 * 1024))
        .with_state(state);

    // SPA: serve built assets, fall back to index.html for client-side routes.
    let static_service = ServeDir::new(&web_dir).not_found_service(ServeFile::new(index));

    Router::new()
        .nest("/api", api)
        .fallback_service(static_service)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}

/// Entry point used by `src/bin/server.rs`. Reads env, seeds storage + config, serves until killed.
pub async fn run() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let bind_addr = std::env::var("BIND_ADDR").unwrap_or_else(|_| "0.0.0.0:5080".into());
    let storage_dir = PathBuf::from(std::env::var("STORAGE_DIR").unwrap_or_else(|_| "./storage".into()));
    let web_dir = PathBuf::from(std::env::var("WEB_DIR").unwrap_or_else(|_| "./web/dist".into()));
    let defaults_path =
        PathBuf::from(std::env::var("CONFIG_DEFAULTS").unwrap_or_else(|_| "./config/pdf-unlocker.config.json".into()));

    std::fs::create_dir_all(&storage_dir)?;
    let config_path = storage_dir.join("config.json");
    let config = AppConfig::load_or_seed(&config_path, Some(&defaults_path));
    tracing::info!(?config, "loaded configuration");

    // Concurrency cap for CPU-bound cracks (env, default 1). Keeps total live worker threads near
    // the core count instead of (jobs × cores). `0`/unset/garbage → 1.
    let max_active_jobs = std::env::var("MAX_ACTIVE_JOBS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(1)
        .min(1024); // sane ceiling; also keeps Semaphore::new well under its permit limit
    tracing::info!(max_active_jobs, "crack concurrency limit");

    let storage = Arc::new(LocalStorage::new(&storage_dir)?);
    let history = Arc::new(HistoryStore::new(&storage_dir)?);
    let state = AppState {
        config: Arc::new(RwLock::new(config)),
        config_path,
        storage,
        jobs: Arc::new(JobRegistry::default()),
        history,
        job_limiter: Arc::new(tokio::sync::Semaphore::new(max_active_jobs)),
    };

    spawn_reaper(state.clone());

    let app = router(state, web_dir);
    let addr: SocketAddr = bind_addr.parse()?;
    tracing::info!("PDF Unlocker Pro listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

/// Periodically evict finished jobs (and their files) older than the configured retention.
fn spawn_reaper(state: AppState) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(60));
        loop {
            ticker.tick().await;
            let minutes = state.config.read().unwrap().retention_minutes;
            if minutes == 0 {
                continue;
            }
            let ttl = Duration::from_secs(minutes * 60);
            for id in state.jobs.expired(ttl) {
                state.jobs.remove(id);
                state.storage.remove(id);
                tracing::debug!(%id, "reaped expired job");
            }
        }
    });
}
