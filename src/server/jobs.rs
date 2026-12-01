//! Job lifecycle: the in-memory registry, the progress snapshot, and the async runner that bridges
//! the blocking rayon search to Tokio + an SSE progress channel.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

use crate::engine::{self, CrackError, Tuning};

use super::AppState;

/// Coarse job state. Serialised in lowercase to the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Running,
    Found,
    #[serde(rename = "notfound")]
    NotFound,
    Stopped,
    Error,
}

impl JobState {
    pub fn is_terminal(self) -> bool {
        !matches!(self, JobState::Running)
    }
}

/// A point-in-time view of a job, pushed over SSE and returned by the status endpoint.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressSnapshot {
    pub id: Uuid,
    pub state: JobState,
    pub attempts: u64,
    pub total: u64,
    /// 0.0–100.0.
    pub percent: f64,
    /// Candidates per second (rolling average since start).
    pub speed: u64,
    pub elapsed_ms: u128,
    pub encryption: Option<String>,
    pub found_password: Option<String>,
    /// Whether a decrypted file is available for download (false if output couldn't be produced).
    pub output_ok: Option<bool>,
    pub message: Option<String>,
}

/// Everything tracked for one recovery job.
pub struct Job {
    pub id: Uuid,
    pub filename: String,
    pub pattern: String,
    pub total: u64,
    pub encryption: Mutex<Option<String>>,
    pub attempts: Arc<AtomicU64>,
    pub stop: Arc<AtomicBool>,
    pub started: Instant,
    pub state: Mutex<JobState>,
    pub found_password: Mutex<Option<String>>,
    pub output_ok: Mutex<Option<bool>>,
    pub message: Mutex<Option<String>>,
    pub finished_at: Mutex<Option<Instant>>,
    tx: watch::Sender<ProgressSnapshot>,
}

impl Job {
    pub fn new(id: Uuid, filename: String, pattern: String, total: u64) -> Arc<Self> {
        let initial = ProgressSnapshot {
            id,
            state: JobState::Running,
            attempts: 0,
            total,
            percent: 0.0,
            speed: 0,
            elapsed_ms: 0,
            encryption: None,
            found_password: None,
            output_ok: None,
            message: None,
        };
        let (tx, _rx) = watch::channel(initial);
        Arc::new(Self {
            id,
            filename,
            pattern,
            total,
            encryption: Mutex::new(None),
            attempts: Arc::new(AtomicU64::new(0)),
            stop: Arc::new(AtomicBool::new(false)),
            started: Instant::now(),
            state: Mutex::new(JobState::Running),
            found_password: Mutex::new(None),
            output_ok: Mutex::new(None),
            message: Mutex::new(None),
            finished_at: Mutex::new(None),
            tx,
        })
    }

    pub fn subscribe(&self) -> watch::Receiver<ProgressSnapshot> {
        self.tx.subscribe()
    }

    /// Build a snapshot from the current atomics + stored state.
    pub fn snapshot(&self) -> ProgressSnapshot {
        let attempts = self.attempts.load(Ordering::Relaxed);
        let elapsed = self.started.elapsed();
        let elapsed_ms = elapsed.as_millis();
        let secs = elapsed.as_secs_f64();
        let speed = if secs > 0.05 { (attempts as f64 / secs) as u64 } else { 0 };
        let percent = if self.total > 0 {
            (attempts as f64 / self.total as f64 * 100.0).min(100.0)
        } else {
            0.0
        };
        ProgressSnapshot {
            id: self.id,
            state: *self.state.lock().unwrap(),
            attempts,
            total: self.total,
            percent,
            speed,
            elapsed_ms,
            encryption: self.encryption.lock().unwrap().clone(),
            found_password: self.found_password.lock().unwrap().clone(),
            output_ok: *self.output_ok.lock().unwrap(),
            message: self.message.lock().unwrap().clone(),
        }
    }

    fn publish(&self) {
        let _ = self.tx.send(self.snapshot());
    }
}

/// The in-memory job registry.
#[derive(Default)]
pub struct JobRegistry {
    jobs: Mutex<HashMap<Uuid, Arc<Job>>>,
}

impl JobRegistry {
    pub fn insert(&self, job: Arc<Job>) {
        self.jobs.lock().unwrap().insert(job.id, job);
    }

    pub fn get(&self, id: Uuid) -> Option<Arc<Job>> {
        self.jobs.lock().unwrap().get(&id).cloned()
    }

    pub fn remove(&self, id: Uuid) -> Option<Arc<Job>> {
        self.jobs.lock().unwrap().remove(&id)
    }

    /// IDs of terminal jobs whose `finished_at` is older than `ttl`.
    pub fn expired(&self, ttl: Duration) -> Vec<Uuid> {
        let now = Instant::now();
        self.jobs
            .lock()
            .unwrap()
            .values()
            .filter_map(|j| {
                let fin = (*j.finished_at.lock().unwrap())?;
                (now.duration_since(fin) >= ttl).then_some(j.id)
            })
            .collect()
    }
}

/// Spawn the async runner for a job: it drives the blocking search on a worker thread while a
/// sampler task streams progress, then records the outcome and persists any decrypted output.
pub fn spawn(state: AppState, job: Arc<Job>, pdf: Vec<u8>, tuning: Tuning) {
    tokio::spawn(async move {
        // Admission control: wait for a crack permit so concurrent jobs never oversubscribe the CPU
        // (each crack saturates every core). With the default limit of 1, a second job queues here
        // until the first finishes. Held for the whole job; released when this task ends.
        let _permit = state.job_limiter.clone().acquire_owned().await.ok();

        // Sampler: push a fresh snapshot ~7×/s until the search signals completion.
        let (done_tx, mut done_rx) = oneshot::channel::<()>();
        let sampler = {
            let job = job.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_millis(150));
                loop {
                    tokio::select! {
                        _ = ticker.tick() => job.publish(),
                        _ = &mut done_rx => break,
                    }
                }
            })
        };

        // Keep a copy of the original upload for History before the bytes move into the worker.
        let original = pdf.clone();

        // The brute force is CPU-bound and blocking — keep it off the async runtime threads.
        let pattern = job.pattern.clone();
        let attempts = job.attempts.clone();
        let stop = job.stop.clone();
        let outcome =
            tokio::task::spawn_blocking(move || engine::crack(&pdf, &pattern, tuning, stop, attempts))
                .await;

        let _ = done_tx.send(());
        let _ = sampler.await;

        // Settle the outcome WITHOUT exposing the terminal state yet: History is written first, so
        // a client that sees "finished" (SSE or the polling fallback) always finds its entry.
        let mut has_decrypted_copy = false;
        let (final_state, final_message): (JobState, Option<String>) = match outcome {
            Ok(Ok(result)) => {
                // Persist the decrypted bytes so /api/download can serve them.
                let saved = state.storage.put_output(job.id, &result.unlocked);
                *job.found_password.lock().unwrap() = Some(result.password);
                *job.encryption.lock().unwrap() = Some(result.encryption);
                match saved {
                    Ok(_) => {
                        *job.output_ok.lock().unwrap() = Some(result.output_ok);
                        has_decrypted_copy = result.output_ok;
                        let msg = (!result.output_ok).then(|| {
                            "Password found, but a decrypted copy couldn't be generated for \
                             this encryption type."
                                .to_string()
                        });
                        (JobState::Found, msg)
                    }
                    Err(e) => {
                        *job.output_ok.lock().unwrap() = Some(false);
                        (JobState::Found, Some(format!("Password found, but saving the output failed: {e}")))
                    }
                }
            }
            Ok(Err(err)) => {
                let (st, msg) = classify(&err);
                (st, Some(msg))
            }
            Err(join_err) => (JobState::Error, Some(format!("The worker task failed: {join_err}"))),
        };

        // Record in History: the original always; the decrypted copy only when one really exists.
        // (An AES-256 hit yields the password but no decrypted file — the stored "output" is the
        // still-encrypted original, which History must not offer as an "Unlocked PDF".)
        let status = match final_state {
            JobState::Found => "found",
            JobState::NotFound => "notfound",
            JobState::Stopped => "stopped",
            JobState::Error => "error",
            JobState::Running => "running",
        };
        let processed = if final_state == JobState::Found && has_decrypted_copy {
            state.storage.read_output(job.id).ok()
        } else {
            None
        };
        let limit = state.config.read().unwrap().history_limit;
        state.history.add(job.id, "unlock", &job.filename, status, &original, processed.as_deref(), limit);

        if let Some(m) = final_message {
            *job.message.lock().unwrap() = Some(m);
        }
        *job.finished_at.lock().unwrap() = Some(Instant::now());
        *job.state.lock().unwrap() = final_state;
        job.publish();
    });
}

/// Map an engine error onto a terminal job state + a user-facing message.
fn classify(err: &CrackError) -> (JobState, String) {
    match err {
        CrackError::NotFound => (JobState::NotFound, err.to_string()),
        CrackError::Stopped => (JobState::Stopped, err.to_string()),
        _ => (JobState::Error, err.to_string()),
    }
}
