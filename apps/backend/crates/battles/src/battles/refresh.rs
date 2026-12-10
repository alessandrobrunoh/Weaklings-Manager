//! On-demand battle refreshes: the bridge between `POST /api/battles/refresh` and each tenant's
//! battle-sync worker.
//!
//! The worker owns the sync cycle (it lives in the server crate, next to Intel and the event
//! linker it calls), so the HTTP handler never runs a cycle itself. It asks the hub, and the
//! hub wakes that tenant's worker, which runs its next cycle at once in the requested mode.
//!
//! Guards, per tenant and process-wide:
//! * One run at a time. A request while a cycle runs (scheduled or requested) or while one is
//!   already queued answers `already_running`.
//! * A cooldown per mode, counted from the last accepted request: [`NORMAL_COOLDOWN`] for the
//!   officer refresh and [`FORCE_COOLDOWN`] for the admin one. A request inside it answers
//!   `cooldown` with the seconds left.
//! * A tenant without a running worker (an alliance tenant, a guild with no Albion guild set)
//!   answers `unavailable`.
//!
//! Upstream rate limits are the worker's concern: the gameinfo client pauses every caller after
//! a 429, and the worker stops a cycle early while that pause runs.
//!
//! The worker reports its phase and counters while it runs, so `GET /api/battles/refresh` can
//! show progress and the page can reload the list when the run finishes.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use utoipa::ToSchema;

/// Time between two accepted normal refreshes of one tenant.
pub const NORMAL_COOLDOWN: Duration = Duration::from_mins(5);
/// Time between two accepted forced refreshes of one tenant.
pub const FORCE_COOLDOWN: Duration = Duration::from_mins(15);

/// What a refresh run does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RefreshMode {
    /// The regular cycle: store new battles, refresh recent ones, continue the backfill.
    Normal,
    /// Walk the whole upstream catalog bypassing the caches, store or refetch every missing,
    /// recent or partial battle, and re-derive every stored battle.
    Force,
}

/// Why a run started.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RefreshTrigger {
    /// The worker's own timer.
    Schedule,
    /// A `POST /api/battles/refresh`.
    Manual,
}

/// The answer to a refresh request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RefreshOutcome {
    /// The worker was woken and runs the refresh now.
    Started,
    /// A run is in progress or queued; its result will show up in the list.
    AlreadyRunning,
    /// The last refresh of this mode was too recent; see `retry_after_seconds`.
    Cooldown,
    /// This tenant has no battle-sync worker running.
    Unavailable,
}

/// One refresh run, running or finished.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleRefreshRun {
    /// What the run does.
    pub mode: RefreshMode,
    /// Why it started.
    pub trigger: RefreshTrigger,
    /// When it started (RFC 3339).
    pub started_at: String,
    /// When it finished (RFC 3339); absent while it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    /// The step it is on (`recent`, `settle`, `backfill`, `fights`, `repair`, `intel`, `done`).
    pub phase: String,
    /// Battles stored for the first time.
    pub stored: u32,
    /// Stored battles fetched again (recent, partial or forced).
    pub refreshed: u32,
    /// Battles whose fetch failed; they are tried again on a later cycle.
    pub failed: u32,
    /// Upstream catalog pages read.
    pub pages_scanned: u32,
    /// Fights created for stored battles that had none.
    pub fights_seeded: u32,
    /// Stored battles re-derived from their evidence.
    pub repaired: u32,
    /// Why the run stopped early or failed, when it did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Refresh state of the caller's tenant, as `GET` and `POST /api/battles/refresh` return it.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleRefreshStatus {
    /// The answer to this request. Absent on `GET`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<RefreshOutcome>,
    /// Whether this tenant has a battle-sync worker that can run a refresh.
    pub available: bool,
    /// Whether a run is in progress or queued.
    pub running: bool,
    /// The run in progress, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current: Option<BattleRefreshRun>,
    /// The last finished run, if any since the server started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<BattleRefreshRun>,
    /// Seconds until a normal refresh is accepted again; absent when it is accepted now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_seconds: Option<u64>,
    /// Seconds until a forced refresh is accepted again; absent when it is accepted now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force_retry_after_seconds: Option<u64>,
}

#[derive(Default)]
struct Slot {
    /// Bumped on every worker registration, so a stopped worker never unregisters its
    /// replacement.
    generation: u64,
    worker: bool,
    notify: Arc<Notify>,
    pending: Option<RefreshMode>,
    current: Option<BattleRefreshRun>,
    last: Option<BattleRefreshRun>,
    last_normal_request: Option<DateTime<Utc>>,
    last_force_request: Option<DateTime<Utc>>,
}

impl Slot {
    fn retry_after(&self, mode: RefreshMode, now: DateTime<Utc>) -> Option<u64> {
        let (last, cooldown) = match mode {
            RefreshMode::Normal => (self.last_normal_request, NORMAL_COOLDOWN),
            RefreshMode::Force => (self.last_force_request, FORCE_COOLDOWN),
        };
        let elapsed = now.signed_duration_since(last?).to_std().unwrap_or_default();
        cooldown
            .checked_sub(elapsed)
            .filter(|left| !left.is_zero())
            // Round up, so "0 seconds left" is never shown while the request is still refused.
            .map(|left| left.as_secs() + u64::from(left.subsec_nanos() > 0))
    }

    fn status(&self, outcome: Option<RefreshOutcome>, now: DateTime<Utc>) -> BattleRefreshStatus {
        BattleRefreshStatus {
            outcome,
            available: self.worker,
            running: self.current.is_some() || self.pending.is_some(),
            current: self.current.clone(),
            last: self.last.clone(),
            retry_after_seconds: self.retry_after(RefreshMode::Normal, now),
            force_retry_after_seconds: self.retry_after(RefreshMode::Force, now),
        }
    }
}

/// Process-wide registry of the tenants' refresh state. Cheap to clone; every clone shares it.
#[derive(Clone, Default)]
pub struct BattleRefreshHub {
    slots: Arc<Mutex<HashMap<String, Slot>>>,
}

impl BattleRefreshHub {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Slot>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Registers the battle-sync worker of `tenant_id`. The worker keeps the handle for its
    /// whole life and drops it when it stops.
    #[must_use]
    pub fn register_worker(&self, tenant_id: &str) -> RefreshWorkerHandle {
        let mut slots = self.lock();
        let slot = slots.entry(tenant_id.to_string()).or_default();
        slot.generation += 1;
        slot.worker = true;
        slot.notify = Arc::new(Notify::new());
        RefreshWorkerHandle {
            hub: self.clone(),
            tenant_id: tenant_id.to_string(),
            generation: slot.generation,
            notify: Arc::clone(&slot.notify),
        }
    }

    /// Current refresh state of `tenant_id`.
    #[must_use]
    pub fn status(&self, tenant_id: &str) -> BattleRefreshStatus {
        let now = Utc::now();
        self.lock()
            .get(tenant_id)
            .map_or_else(|| Slot::default().status(None, now), |slot| slot.status(None, now))
    }

    /// Asks the worker of `tenant_id` for a run in `mode`, applying the guards in the module
    /// docs.
    #[must_use]
    pub fn request(&self, tenant_id: &str, mode: RefreshMode) -> BattleRefreshStatus {
        self.request_at(tenant_id, mode, Utc::now())
    }

    fn request_at(
        &self,
        tenant_id: &str,
        mode: RefreshMode,
        now: DateTime<Utc>,
    ) -> BattleRefreshStatus {
        let mut slots = self.lock();
        let Some(slot) = slots.get_mut(tenant_id).filter(|slot| slot.worker) else {
            return Slot::default().status(Some(RefreshOutcome::Unavailable), now);
        };
        if slot.current.is_some() || slot.pending.is_some() {
            return slot.status(Some(RefreshOutcome::AlreadyRunning), now);
        }
        if slot.retry_after(mode, now).is_some() {
            return slot.status(Some(RefreshOutcome::Cooldown), now);
        }
        match mode {
            RefreshMode::Normal => slot.last_normal_request = Some(now),
            RefreshMode::Force => slot.last_force_request = Some(now),
        }
        slot.pending = Some(mode);
        // `notify_one` keeps a permit when the worker is not waiting yet, so a request that
        // lands between two cycles is picked up as soon as the worker loops.
        slot.notify.notify_one();
        slot.status(Some(RefreshOutcome::Started), now)
    }
}

/// The worker's side of the hub.
pub struct RefreshWorkerHandle {
    hub: BattleRefreshHub,
    tenant_id: String,
    generation: u64,
    notify: Arc<Notify>,
}

impl RefreshWorkerHandle {
    /// Waits for a refresh request and returns its mode.
    pub async fn requested(&self) -> RefreshMode {
        loop {
            self.notify.notified().await;
            if let Some(mode) = self.take_pending() {
                return mode;
            }
        }
    }

    /// The queued request, if any, taken off the queue.
    #[must_use]
    pub fn take_pending(&self) -> Option<RefreshMode> {
        let mut slots = self.hub.lock();
        slots
            .get_mut(&self.tenant_id)
            .filter(|slot| slot.generation == self.generation)
            .and_then(|slot| slot.pending.take())
    }

    /// Marks a run as started. The returned guard records progress and, when finished or
    /// dropped, moves the run to `last`.
    #[must_use]
    pub fn start(&self, mode: RefreshMode, trigger: RefreshTrigger) -> RefreshRun {
        let run = BattleRefreshRun {
            mode,
            trigger,
            started_at: Utc::now().to_rfc3339(),
            finished_at: None,
            phase: "starting".to_string(),
            stored: 0,
            refreshed: 0,
            failed: 0,
            pages_scanned: 0,
            fights_seeded: 0,
            repaired: 0,
            error: None,
        };
        if let Some(slot) = self
            .hub
            .lock()
            .get_mut(&self.tenant_id)
            .filter(|slot| slot.generation == self.generation)
        {
            slot.current = Some(run);
        }
        RefreshRun {
            hub: self.hub.clone(),
            tenant_id: self.tenant_id.clone(),
            generation: self.generation,
            mode,
            finished: false,
        }
    }
}

impl Drop for RefreshWorkerHandle {
    fn drop(&mut self) {
        let mut slots = self.hub.lock();
        if let Some(slot) = slots
            .get_mut(&self.tenant_id)
            .filter(|slot| slot.generation == self.generation)
        {
            slot.worker = false;
            slot.pending = None;
        }
    }
}

/// A run in progress. Updates are cheap (one short lock), so the worker reports after every
/// battle.
pub struct RefreshRun {
    hub: BattleRefreshHub,
    tenant_id: String,
    generation: u64,
    mode: RefreshMode,
    finished: bool,
}

impl RefreshRun {
    /// What this run does.
    #[must_use]
    pub const fn mode(&self) -> RefreshMode {
        self.mode
    }

    /// Applies `update` to the run's public record.
    pub fn update(&self, update: impl FnOnce(&mut BattleRefreshRun)) {
        let mut slots = self.hub.lock();
        if let Some(run) = slots
            .get_mut(&self.tenant_id)
            .filter(|slot| slot.generation == self.generation)
            .and_then(|slot| slot.current.as_mut())
        {
            update(run);
        }
    }

    /// Sets the step the run is on.
    pub fn phase(&self, phase: &str) {
        self.update(|run| phase.clone_into(&mut run.phase));
    }

    /// Ends the run, recording `error` when it stopped early or failed.
    pub fn finish(mut self, error: Option<String>) {
        self.close(error);
    }

    fn close(&mut self, error: Option<String>) {
        if self.finished {
            return;
        }
        self.finished = true;
        let mut slots = self.hub.lock();
        if let Some(slot) = slots
            .get_mut(&self.tenant_id)
            .filter(|slot| slot.generation == self.generation)
            && let Some(mut run) = slot.current.take()
        {
            run.finished_at = Some(Utc::now().to_rfc3339());
            "done".clone_into(&mut run.phase);
            run.error = error;
            slot.last = Some(run);
        }
    }
}

impl Drop for RefreshRun {
    fn drop(&mut self) {
        // A cycle that panicked or returned early must not leave the tenant "running" forever.
        self.close(Some("the run was interrupted".to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tenant_without_a_worker_is_unavailable() {
        let hub = BattleRefreshHub::new();
        let status = hub.request("t1", RefreshMode::Normal);
        assert_eq!(status.outcome, Some(RefreshOutcome::Unavailable));
        assert!(!status.available);
    }

    #[test]
    fn a_second_request_while_one_is_queued_or_running_is_refused() {
        let hub = BattleRefreshHub::new();
        let worker = hub.register_worker("t1");

        let first = hub.request("t1", RefreshMode::Normal);
        assert_eq!(first.outcome, Some(RefreshOutcome::Started));
        assert!(first.running, "queued counts as running");
        let queued = hub.request("t1", RefreshMode::Force);
        assert_eq!(queued.outcome, Some(RefreshOutcome::AlreadyRunning));

        let mode = worker.take_pending().expect("the request is queued");
        assert_eq!(mode, RefreshMode::Normal);
        let run = worker.start(mode, RefreshTrigger::Manual);
        run.update(|record| record.stored += 2);
        let running = hub.request("t1", RefreshMode::Force);
        assert_eq!(running.outcome, Some(RefreshOutcome::AlreadyRunning));
        assert_eq!(running.current.as_ref().map(|run| run.stored), Some(2));

        run.finish(None);
        let status = hub.status("t1");
        assert!(!status.running);
        let last = status.last.expect("the finished run is kept");
        assert_eq!(last.stored, 2);
        assert_eq!(last.phase, "done");
        assert!(last.finished_at.is_some());
    }

    #[test]
    fn each_mode_has_its_own_cooldown() {
        let hub = BattleRefreshHub::new();
        let worker = hub.register_worker("t1");
        let start = Utc::now();

        assert_eq!(
            hub.request_at("t1", RefreshMode::Normal, start).outcome,
            Some(RefreshOutcome::Started)
        );
        worker
            .start(worker.take_pending().unwrap(), RefreshTrigger::Manual)
            .finish(None);

        let soon = start + chrono::Duration::seconds(60);
        let refused = hub.request_at("t1", RefreshMode::Normal, soon);
        assert_eq!(refused.outcome, Some(RefreshOutcome::Cooldown));
        assert_eq!(refused.retry_after_seconds, Some(NORMAL_COOLDOWN.as_secs() - 60));

        // The forced refresh is not held back by the normal one's cooldown.
        assert_eq!(
            hub.request_at("t1", RefreshMode::Force, soon).outcome,
            Some(RefreshOutcome::Started)
        );
        worker
            .start(worker.take_pending().unwrap(), RefreshTrigger::Manual)
            .finish(None);

        let later = start + chrono::Duration::from_std(NORMAL_COOLDOWN).unwrap();
        assert_eq!(
            hub.request_at("t1", RefreshMode::Normal, later).outcome,
            Some(RefreshOutcome::Started)
        );
    }

    #[test]
    fn a_dropped_run_is_recorded_as_interrupted_and_a_stopped_worker_unregisters() {
        let hub = BattleRefreshHub::new();
        let worker = hub.register_worker("t1");
        drop(worker.start(RefreshMode::Normal, RefreshTrigger::Schedule));
        let status = hub.status("t1");
        assert!(!status.running);
        assert!(status.last.and_then(|run| run.error).is_some());

        // A replacement registers before the old worker is dropped: the old one must not
        // unregister it.
        let replacement = hub.register_worker("t1");
        drop(worker);
        assert!(hub.status("t1").available);
        drop(replacement);
        assert!(!hub.status("t1").available);
    }
}
