//! PDF Unlocker Pro — library crate.
//!
//! The crate is split so the same logic backs both the web server and the desktop app:
//! * [`engine`] — pattern expansion + the parallel password search (no I/O policy).
//! * [`pdf_crypto`] — fast, clone-free password verification for the Standard security handler.
//! * [`config`] — the UI-editable runtime configuration (workers, effort, limits).
//! * [`server`] — the Axum HTTP service (only compiled with the `server` feature).

pub mod config;
pub mod engine;
pub mod pdf_crypto;

#[cfg(feature = "server")]
pub mod server;

// ── Legacy desktop app (feature = "desktop") ────────────────────────────────
#[cfg(feature = "desktop")]
pub mod cracker;
#[cfg(feature = "desktop")]
pub mod cli;
#[cfg(all(windows, feature = "gui"))]
pub mod gui;
