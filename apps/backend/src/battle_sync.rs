//! Background worker that stores every guild battle and keeps the stored copies correct.
//!
//! A battle is stored (snapshot, evidence, enemy facts, loss estimate and its canonical Fight)
//! the first time it is fetched. This worker makes sure that happens for every battle of the
//! guild, not only the ones somebody opened, and repairs what an earlier cycle left behind.
//!
//! Each cycle runs these phases, every one best effort (a failing phase is logged and the next
//! one still runs):
//!
//! 1. `recent`: reads the newest upstream list page and stores the battles not stored yet.
//!    Battles that ended less than [`SNAPSHOT_SETTLE_WINDOW`] ago are fetched again (a few per
//!    tick) because kills reach the upstream late and an early snapshot is partial.
//! 2. `settle`: fetches again stored battles whose snapshot was taken before the battle
//!    settled and never refreshed (the refresh above is capped, so a busy evening left
//!    snapshots partial for good).
//! 3. `backfill`: walks the older upstream pages one per tick, storing the battles missing on
//!    each, until the catalog's last page; then starts over after [`BACKFILL_PASS_INTERVAL`].
//! 4. `segments`: stores the battles that belong to a Fight but have no snapshot (an event
//!    seeds a Fight per linked battle id before the battle is fetched), so no Fight is left
//!    `unknown` with zero players, kills and fame.
//! 5. `fights`: gives every stored battle that has no canonical Fight its seeded Fight.
//! 6. `repair`: re-derives stored battles whose derivation predates [`REPAIR_VERSION`].
//! 7. `intel`: scouts the stored battles and groups orphan fights into events.
//!
//! A cycle runs every [`TICK_INTERVAL`], or at once when `POST /api/battles/refresh` asks for
//! one through the [`BattleRefreshHub`]. A forced run walks every upstream page in one go,
//! refetches every partial snapshot, seeds every missing Fight and re-derives every stored
//! battle.
//!
//! Upstream rate limits: the gameinfo client pauses every caller after a 429. A normal cycle
//! stops its upstream phases while that pause runs and continues on the next tick; a forced
//! run waits the pause out and gives up after [`FORCE_MAX_CONSECUTIVE_FAILURES`] failures in
//! a row.
//!
//! Why so few fights existed before this: the cycle read its battles from a cached walk of
//! twenty upstream pages that failed as a whole when any page failed (a 429 or a timeout on a
//! deep offset), and that error aborted the cycle before anything was stored, backfilled or
//! repaired. The backfill then stored three battles per tick from that same walk, never looked
//! past it, and a battle whose Fight failed to be created never got one.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use chrono::{DateTime, Utc};
use sea_orm::sea_query::{Alias, Cond, Expr, JoinType, OnConflict, Order, Query};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait, QueryFilter,
    QueryOrder, QuerySelect, Set, Statement,
};
use tokio::time::{MissedTickBehavior, interval};

use backend_albion_data::albionbb::service::AlbionBbService;
use backend_albion_data::albiondata::service::AlbionDataService;
use backend_battles::battles::refresh::{
    BattleRefreshHub, RefreshMode, RefreshRun, RefreshTrigger,
};
use backend_battles::battles::service::{BattlesService, UpstreamBattleRef};
use backend_core::albion_common::BattleLinkingContext;
use backend_core::errors::AppError;
use backend_entities::battles::{Column as SnapshotColumn, Entity as SnapshotEntity};
use backend_identity::albion_scope::{self, AlbionScope};

/// Tick interval for the sync worker. Battles that fall off page 1 between
/// ticks are already covered by whichever tick first saw them.
const TICK_INTERVAL: Duration = Duration::from_secs(120);

/// A battle that ended less than this long ago may still be receiving kills upstream (the
/// gameinfo API documents up to ~15 minutes of lag), so its stored snapshot can be partial and
/// is re-fetched.
const SNAPSHOT_SETTLE_WINDOW: chrono::Duration = chrono::Duration::minutes(30);

/// Minimum age of a stored snapshot before a recent battle is re-fetched, so a battle is
/// refreshed every few ticks, not on each one.
const SNAPSHOT_REFRESH_INTERVAL: chrono::Duration = chrono::Duration::minutes(5);

/// Most already-saved recent snapshots re-fetched per tick, on top of the new battles.
const REFRESHES_PER_TICK: usize = 5;

/// Most partial snapshots (taken before the battle settled) re-fetched per tick.
const PARTIAL_REFETCHES_PER_TICK: u64 = 5;

/// Partial snapshots of battles older than this are left alone: the upstream drops old kill
/// feeds, so refetching them would only fail again every tick.
const PARTIAL_REFETCH_HORIZON: chrono::Duration = chrono::Duration::days(30);

/// Older battles stored per tick by the backfill. Each costs a kill feed (one request per 51
/// kills) on top of the page read.
const BACKFILL_PER_TICK: usize = 10;

/// The backfill's first page: page 1 is the `recent` phase's.
const FIRST_BACKFILL_PAGE: u64 = 2;

/// Deepest upstream page the backfill and the forced refresh read (51 battles per page).
const MAX_CATALOG_PAGES: u64 = 200;

/// Pause between two full backfill passes. New battles are covered by the `recent` phase in
/// between; a pass only catches battles that were missed.
const BACKFILL_PASS_INTERVAL: chrono::Duration = chrono::Duration::hours(6);

/// Fight segments without a snapshot stored per tick (each costs a battle fetch and its kill
/// feed). Few, because a battle the upstream has dropped fails again on every tick.
const SEGMENT_HYDRATIONS_PER_TICK: u64 = 5;

/// Fights older than this keep their missing snapshots on a normal cycle (a forced run still
/// tries them): the upstream drops old battles, so asking again every tick would only fail.
const SEGMENT_HYDRATION_HORIZON: chrono::Duration = chrono::Duration::days(30);

/// Fight segments without a snapshot a forced run stores at most.
const FORCE_MAX_SEGMENT_HYDRATIONS: u64 = 500;

/// Stored battles given their missing Fight per tick. Costs no upstream request.
const FIGHT_SEEDS_PER_TICK: u64 = 50;

/// Version of the derivation [`repair_stored_battles`] applies. Bump it when evidence (roles,
/// credited killers), enemy facts, loss estimates or fight statistics change how they are
/// derived, so stored battles are redone.
///
/// 2: weapon role table without the DPS default, credited killer per kill.
const REPAIR_VERSION: i32 = 2;

/// Stored battles re-derived per tick. They cost no gameinfo request, only price lookups.
const REPAIRS_PER_TICK: u64 = 10;

/// Upper bounds of one forced run, so a huge history cannot keep it going for days.
const FORCE_MAX_PARTIAL_REFETCHES: u64 = 500;
const FORCE_MAX_FIGHT_SEEDS: u64 = 10_000;
const FORCE_MAX_REPAIRS: u64 = 5_000;
const FORCE_REPAIR_BATCH: u64 = 50;

/// A forced run stops after this many failed battle fetches in a row: the upstream is down or
/// keeps rate limiting us, and the next run can continue.
const FORCE_MAX_CONSECUTIVE_FAILURES: u32 = 10;

/// Whether a stored snapshot of a battle should be fetched again.
///
/// True when the battle ended inside [`SNAPSHOT_SETTLE_WINDOW`] and the snapshot is at least
/// [`SNAPSHOT_REFRESH_INTERVAL`] old. A battle with no known end time is left alone.
fn snapshot_needs_refresh(
    ended_at: Option<DateTime<Utc>>,
    fetched_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> bool {
    let Some(ended_at) = ended_at else {
        return false;
    };
    now - ended_at < SNAPSHOT_SETTLE_WINDOW && now - fetched_at >= SNAPSHOT_REFRESH_INTERVAL
}

/// Whether a snapshot was taken before its battle settled, so it may miss late kills.
fn snapshot_is_partial(ended_at: DateTime<Utc>, fetched_at: DateTime<Utc>) -> bool {
    fetched_at - ended_at < SNAPSHOT_SETTLE_WINDOW
}

/// Where the backfill continues on the next tick.
#[derive(Debug, Clone, PartialEq, Eq)]
struct BackfillCursor {
    /// Upstream page the next backfill step reads.
    next_page: u64,
    /// Set when a pass reached the last page: no backfill until then.
    resume_after: Option<DateTime<Utc>>,
}

impl Default for BackfillCursor {
    fn default() -> Self {
        Self {
            next_page: FIRST_BACKFILL_PAGE,
            resume_after: None,
        }
    }
}

impl BackfillCursor {
    /// Ends the current pass: the next one starts from the first backfill page after
    /// [`BACKFILL_PASS_INTERVAL`].
    fn finish_pass(&mut self, now: DateTime<Utc>) {
        self.next_page = FIRST_BACKFILL_PAGE;
        self.resume_after = Some(now + BACKFILL_PASS_INTERVAL);
    }

    /// Whether the backfill may read a page now. Starts a new pass once the pause is over.
    fn ready(&mut self, now: DateTime<Utc>) -> bool {
        match self.resume_after {
            Some(resume_after) if now < resume_after => false,
            Some(_) => {
                *self = Self::default();
                true
            }
            None => true,
        }
    }
}

/// Spawns the battle-sync worker on the current runtime. Returns immediately;
/// the task runs until the process exits or `stop` is set.
pub fn spawn(
    db: DatabaseConnection,
    albionbb: AlbionBbService,
    albiondata: AlbionDataService,
    tenant_id: String,
    control: DatabaseConnection,
    stop: Arc<AtomicBool>,
    refresh_hub: &BattleRefreshHub,
) {
    let refresh = refresh_hub.register_worker(&tenant_id);
    tokio::spawn(async move {
        let mut ticker = interval(TICK_INTERVAL);
        // A cycle can outlast the tick (a forced run, a slow upstream). Bursting the missed
        // ticks afterwards would run cycles back to back and hammer the upstream.
        ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut cursor = BackfillCursor::default();
        loop {
            let requested = tokio::select! {
                _ = ticker.tick() => None,
                mode = refresh.requested() => Some(mode),
            };
            if stop.load(Ordering::Relaxed) {
                tracing::info!(tenant_id, "battle-sync worker stopped");
                break;
            }
            // A request that landed while the timer fired runs now, in its own mode.
            let requested = requested.or_else(|| refresh.take_pending());
            let (mode, trigger) = requested.map_or(
                (RefreshMode::Normal, RefreshTrigger::Schedule),
                |mode| (mode, RefreshTrigger::Manual),
            );
            let run = refresh.start(mode, trigger);
            match prepare_cycle(&control, &tenant_id).await {
                Ok(None) => run.finish(Some(
                    "battle sync is not configured for this tenant (Albion guild or region \
                     missing)"
                        .to_string(),
                )),
                Ok(Some(_)) if stop.load(Ordering::Relaxed) => {
                    run.finish(None);
                    tracing::info!(tenant_id, "battle-sync worker stopped");
                    break;
                }
                Ok(Some(scope)) => {
                    let battles = BattlesService::new(
                        albionbb.clone(),
                        scope.guild_id.clone(),
                        &scope.allied_guild_ids,
                        &scope.allied_guild_names,
                        scope.server(),
                    );
                    let guild_ctx = scope.linking_context();
                    let albiondata = albiondata.with_default_server(scope.region.clone());
                    let problems =
                        run_cycle(&db, &battles, &albiondata, &guild_ctx, &mut cursor, &run).await;
                    if !problems.is_empty() {
                        tracing::warn!(tenant_id, problems = ?problems, "battle-sync cycle had problems");
                    }
                    run.finish((!problems.is_empty()).then(|| problems.join("; ")));
                }
                Err(error) => {
                    tracing::warn!(tenant_id, error = %error, "battle-sync worker skipped cycle");
                    run.finish(Some(error.to_string()));
                }
            }
            if trigger == RefreshTrigger::Manual {
                // The requested run just did the scheduled work too.
                ticker.reset();
            }
        }
    });
}

pub(crate) async fn prepare_cycle(
    control: &DatabaseConnection,
    tenant_id: &str,
) -> Result<Option<AlbionScope>, AppError> {
    let row = control
        .query_one(Statement::from_sql_and_values(
            control.get_database_backend(),
            "SELECT status, kind FROM tenants WHERE id = $1",
            [tenant_id.into()],
        ))
        .await
        .map_err(AppError::Database)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let status: String = row.try_get_by_index(0).map_err(AppError::Database)?;
    let kind: String = row.try_get_by_index(1).map_err(AppError::Database)?;
    if kind.is_empty() || !albion_scope::sync_cycle_should_run(&status, &kind) {
        return Ok(None);
    }
    match albion_scope::load_albion_scope(control, tenant_id).await {
        Ok(scope) => Ok(Some(scope)),
        Err(albion_scope::AlbionScopeError::NotConfigured) => {
            tracing::warn!(
                tenant_id,
                "tenant has no Albion guild id or region configured: battle sync is skipped \
                 until an admin sets them"
            );
            Ok(None)
        }
        Err(albion_scope::AlbionScopeError::Database(err)) => Err(AppError::Database(err)),
    }
}

/// Counts consecutive failures of a forced run and tells it when to give up.
#[derive(Default)]
struct FailureStreak(u32);

impl FailureStreak {
    fn record(&mut self, ok: bool) {
        self.0 = if ok { 0 } else { self.0 + 1 };
    }

    const fn exhausted(&self) -> bool {
        self.0 >= FORCE_MAX_CONSECUTIVE_FAILURES
    }
}

/// What the upstream phases share within one cycle.
struct CycleContext<'a> {
    db: &'a DatabaseConnection,
    battles: &'a BattlesService,
    albiondata: &'a AlbionDataService,
    run: &'a RefreshRun,
    force: bool,
    failures: FailureStreak,
}

impl CycleContext<'_> {
    /// Whether upstream work should stop for this cycle. A normal cycle stops while the
    /// upstream rate-limit pause runs; a forced one waits it out (the client sleeps through
    /// it) and stops only after too many failures in a row.
    fn should_stop_upstream(&self) -> bool {
        if self.force {
            self.failures.exhausted()
        } else {
            self.battles.upstream_rate_limited()
        }
    }

    /// Stores a battle seen for the first time.
    async fn store(&mut self, battle_id: i64) {
        let result = self
            .battles
            .get_battle_detail_with_losses(self.db, battle_id, self.albiondata)
            .await;
        self.failures.record(result.is_ok());
        match result {
            Ok(_) => self.run.update(|run| run.stored += 1),
            Err(error) => {
                self.run.update(|run| run.failed += 1);
                tracing::warn!(battle_id, error = %error, "battle-sync: could not store a battle, will retry");
            }
        }
    }

    /// Fetches a stored battle again. `fresh` drops the cached detail and kill feed first.
    async fn refresh(&mut self, battle_id: i64, fresh: bool) -> Result<(), AppError> {
        let result = if fresh {
            self.battles
                .refetch_battle(self.db, battle_id, self.albiondata)
                .await
        } else {
            self.battles
                .fetch_and_store_battle(self.db, battle_id, self.albiondata)
                .await
        };
        self.failures.record(result.is_ok());
        match result {
            Ok(_) => {
                self.run.update(|run| run.refreshed += 1);
                Ok(())
            }
            Err(error) => {
                self.run.update(|run| run.failed += 1);
                tracing::warn!(battle_id, error = %error, "battle-sync: could not refresh a battle, will retry");
                Err(error)
            }
        }
    }
}

/// One pass over every phase (see the module docs). Returns the problems worth reporting to
/// whoever asked for the run; each one is also logged.
async fn run_cycle(
    db: &DatabaseConnection,
    battles: &BattlesService,
    albiondata: &AlbionDataService,
    guild_ctx: &BattleLinkingContext,
    cursor: &mut BackfillCursor,
    run: &RefreshRun,
) -> Vec<String> {
    let force = run.mode() == RefreshMode::Force;
    let now = Utc::now();
    let mut problems = Vec::new();
    let mut cx = CycleContext {
        db,
        battles,
        albiondata,
        run,
        force,
        failures: FailureStreak::default(),
    };

    run.phase("recent");
    let mut handled = HashSet::new();
    match battles.upstream_battle_page(1).await {
        Ok((refs, exhausted)) => {
            run.update(|run| run.pages_scanned += 1);
            if let Err(error) = sync_recent(&mut cx, &refs, now, &mut handled).await {
                problems.push(format!("recent battles: {error}"));
            }
            if exhausted {
                // The whole catalog fits on the page just read: nothing older to backfill.
                cursor.finish_pass(now);
            }
        }
        Err(error) => problems.push(format!("could not read the newest battles: {error}")),
    }

    run.phase("settle");
    let limit = if force {
        FORCE_MAX_PARTIAL_REFETCHES
    } else {
        PARTIAL_REFETCHES_PER_TICK
    };
    if let Err(error) = refetch_partial_snapshots(&mut cx, now, limit, &handled).await {
        problems.push(format!("partial snapshots: {error}"));
    }

    run.phase("backfill");
    if force {
        if let Some(problem) = backfill_whole_catalog(&mut cx, cursor, now).await {
            problems.push(problem);
        }
    } else if let Some(problem) = backfill_step(&mut cx, cursor, now).await {
        problems.push(problem);
    }
    if cx.should_stop_upstream() {
        problems.push(
            "the Albion API is rate limiting requests; the remaining battles are fetched on the \
             next cycles"
                .to_string(),
        );
    }

    run.phase("segments");
    if let Err(error) = store_unsnapshotted_segments(&mut cx, now, &handled).await {
        problems.push(format!("fight segments without a snapshot: {error}"));
    }

    run.phase("fights");
    let seeds = if force {
        FORCE_MAX_FIGHT_SEEDS
    } else {
        FIGHT_SEEDS_PER_TICK
    };
    match BattlesService::seed_missing_fights(db, seeds).await {
        Ok(0) => {}
        Ok(count) => {
            tracing::info!(fights = count, "battle-sync: seeded fights for stored battles");
            run.update(|run| run.fights_seeded += u32::try_from(count).unwrap_or(u32::MAX));
        }
        Err(error) => problems.push(format!("fight seeding: {error}")),
    }

    run.phase("repair");
    if force {
        if let Err(error) = forget_repairs(db).await {
            problems.push(format!("could not reset the repair stamps: {error}"));
        }
        let mut repaired_total = 0;
        while repaired_total < FORCE_MAX_REPAIRS {
            let (attempted, repaired) =
                repair_stored_battles(db, battles, albiondata, FORCE_REPAIR_BATCH).await;
            repaired_total += attempted;
            run.update(|run| run.repaired += repaired);
            // Nothing left, or a whole batch failed (prices rate limited): the regular
            // cycles pick up the rest.
            if attempted == 0 || repaired == 0 {
                break;
            }
        }
    } else {
        let (_, repaired) = repair_stored_battles(db, battles, albiondata, REPAIRS_PER_TICK).await;
        run.update(|run| run.repaired += repaired);
    }

    run.phase("intel");
    // Scout whatever is now persisted. Runs after the phases above so a battle's snapshot is
    // guaranteed to exist before we try to read it. Failures are logged, never propagated —
    // scouting must not be able to stall snapshot persistence.
    match backend_intel::auto_scout::scout_recent_snapshots(db, guild_ctx).await {
        Ok(0) => {}
        Ok(count) => tracing::info!(battles = count, "battle-sync: scouted new battles"),
        Err(e) => tracing::warn!(error = %e, "battle-sync: intel scouting pass failed"),
    }

    // Group any fights the sync worker seeded without an event attached. Same best-effort,
    // logged-not-propagated style as scouting above.
    match backend_events::events::service::group_orphan_fights(db, guild_ctx, Utc::now()).await {
        Ok(0) => {}
        Ok(count) => tracing::info!(fights_merged = count, "battle-sync: grouped orphan fights"),
        Err(e) => tracing::warn!(error = %e, "battle-sync: orphan fight grouping pass failed"),
    }

    problems
}

/// `fetched_at` of the stored snapshots among `battle_ids`.
async fn stored_snapshots(
    db: &DatabaseConnection,
    battle_ids: &[i64],
) -> Result<HashMap<i64, DateTime<Utc>>, AppError> {
    if battle_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = SnapshotEntity::find()
        .select_only()
        .column(SnapshotColumn::BattleId)
        .column(SnapshotColumn::FetchedAt)
        .filter(SnapshotColumn::BattleId.is_in(battle_ids.to_vec()))
        .into_tuple::<(i64, chrono::DateTime<chrono::FixedOffset>)>()
        .all(db)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(battle_id, fetched_at)| (battle_id, fetched_at.with_timezone(&Utc)))
        .collect())
}

/// Stores the newest page's new battles and refreshes its recent, stale ones.
async fn sync_recent(
    cx: &mut CycleContext<'_>,
    refs: &[UpstreamBattleRef],
    now: DateTime<Utc>,
    handled: &mut HashSet<i64>,
) -> Result<(), AppError> {
    let ids = refs.iter().map(|battle| battle.battle_id).collect::<Vec<_>>();
    let stored = stored_snapshots(cx.db, &ids).await?;
    let mut refreshed = 0usize;
    for battle in refs {
        if cx.should_stop_upstream() {
            break;
        }
        match stored.get(&battle.battle_id) {
            None => cx.store(battle.battle_id).await,
            Some(&fetched_at) => {
                // Kills keep arriving for a while after a battle ends, so a snapshot taken
                // early is partial. Re-hydrate recent ones, a handful per tick at most (all of
                // them on a forced run). The list page just refreshed the cached detail.
                let stale = snapshot_needs_refresh(battle.ended_at, fetched_at, now)
                    || (cx.force && battle.ended_at.is_some_and(|ended| now - ended < SNAPSHOT_SETTLE_WINDOW));
                if !stale || (!cx.force && refreshed >= REFRESHES_PER_TICK) {
                    continue;
                }
                refreshed += 1;
                let _ = cx.refresh(battle.battle_id, false).await;
            }
        }
        handled.insert(battle.battle_id);
    }
    Ok(())
}

/// Fetches again stored battles whose snapshot predates their settling, newest first.
///
/// A battle the upstream no longer knows (404) has its snapshot stamped as fetched now, so it
/// is not asked for again every tick.
async fn refetch_partial_snapshots(
    cx: &mut CycleContext<'_>,
    now: DateTime<Utc>,
    limit: u64,
    skip: &HashSet<i64>,
) -> Result<(), AppError> {
    let settled_before = (now - SNAPSHOT_SETTLE_WINDOW).fixed_offset();
    let horizon = (now - PARTIAL_REFETCH_HORIZON).fixed_offset();
    let candidates = SnapshotEntity::find()
        .select_only()
        .column(SnapshotColumn::BattleId)
        .column(SnapshotColumn::EndTime)
        .column(SnapshotColumn::FetchedAt)
        .filter(SnapshotColumn::EndTime.lt(settled_before))
        .filter(SnapshotColumn::EndTime.gte(horizon))
        .order_by_desc(SnapshotColumn::StartTime)
        .into_tuple::<(
            i64,
            Option<chrono::DateTime<chrono::FixedOffset>>,
            chrono::DateTime<chrono::FixedOffset>,
        )>()
        .all(cx.db)
        .await?;
    let partial = candidates
        .into_iter()
        .filter(|(battle_id, ended, fetched)| {
            !skip.contains(battle_id)
                && ended.is_some_and(|ended| {
                    snapshot_is_partial(ended.with_timezone(&Utc), fetched.with_timezone(&Utc))
                })
        })
        .map(|(battle_id, _, _)| battle_id)
        .take(usize::try_from(limit).unwrap_or(usize::MAX))
        .collect::<Vec<_>>();
    for battle_id in partial {
        if cx.should_stop_upstream() {
            break;
        }
        if let Err(AppError::NotFound(_)) = cx.refresh(battle_id, true).await {
            mark_snapshot_final(cx.db, battle_id).await;
        }
    }
    Ok(())
}

/// Stores the battles that sit in a Fight but were never stored, newest Fight first.
///
/// An event links its battles (and seeds a Fight for each) from ids alone; the event linker
/// hydrates only a few per tick and only while the link is open. A battle it never reached, or
/// one that is not on the guild's upstream list, kept a Fight with no snapshot: the Fight
/// listed as `unknown` with zero players, kills and fame, and no phase ever stored it.
/// Storing the battle also recomputes its Fight's statistics and outcome.
async fn store_unsnapshotted_segments(
    cx: &mut CycleContext<'_>,
    now: DateTime<Utc>,
    skip: &HashSet<i64>,
) -> Result<(), AppError> {
    if cx.should_stop_upstream() {
        return Ok(());
    }
    let (limit, horizon) = if cx.force {
        (FORCE_MAX_SEGMENT_HYDRATIONS, None)
    } else {
        (
            SEGMENT_HYDRATIONS_PER_TICK,
            Some((now - SEGMENT_HYDRATION_HORIZON).fixed_offset()),
        )
    };
    let backend = cx.db.get_database_backend();
    let mut query = Query::select()
        .column((Alias::new("fb"), Alias::new("battle_id")))
        .from_as(Alias::new("fight_battles"), Alias::new("fb"))
        .join_as(
            JoinType::InnerJoin,
            Alias::new("fights"),
            Alias::new("f"),
            Expr::col((Alias::new("f"), Alias::new("id")))
                .equals((Alias::new("fb"), Alias::new("fight_id"))),
        )
        .join_as(
            JoinType::LeftJoin,
            Alias::new("guild_battle_snapshots"),
            Alias::new("s"),
            Expr::col((Alias::new("s"), Alias::new("battle_id")))
                .equals((Alias::new("fb"), Alias::new("battle_id"))),
        )
        .and_where(Expr::col((Alias::new("s"), Alias::new("battle_id"))).is_null())
        .order_by((Alias::new("f"), Alias::new("started_at")), Order::Desc)
        .order_by((Alias::new("fb"), Alias::new("battle_id")), Order::Desc)
        .limit(limit)
        .to_owned();
    if let Some(horizon) = horizon {
        query.and_where(Expr::col((Alias::new("f"), Alias::new("started_at"))).gte(horizon));
    }
    let rows = cx.db.query_all(backend.build(&query)).await?;
    for row in rows {
        if cx.should_stop_upstream() {
            break;
        }
        let battle_id: i64 = row.try_get_by_index(0)?;
        if skip.contains(&battle_id) {
            continue;
        }
        cx.store(battle_id).await;
    }
    Ok(())
}

/// Stamps a snapshot as fetched now, so it counts as final.
async fn mark_snapshot_final(db: &DatabaseConnection, battle_id: i64) {
    let Ok(Some(snapshot)) = SnapshotEntity::find()
        .filter(SnapshotColumn::BattleId.eq(battle_id))
        .one(db)
        .await
    else {
        return;
    };
    let mut active: backend_entities::battles::ActiveModel = snapshot.into();
    active.fetched_at = Set(Utc::now().fixed_offset());
    if let Err(error) = active.update(db).await {
        tracing::warn!(battle_id, error = %error, "battle-sync: could not mark a snapshot final");
    }
}

/// Reads one older upstream page and stores up to [`BACKFILL_PER_TICK`] of its missing
/// battles. Moves to the next page once every missing battle of this one was tried.
async fn backfill_step(
    cx: &mut CycleContext<'_>,
    cursor: &mut BackfillCursor,
    now: DateTime<Utc>,
) -> Option<String> {
    if !cursor.ready(now) || cx.should_stop_upstream() {
        return None;
    }
    let page = cursor.next_page;
    let (refs, exhausted) = match cx.battles.upstream_battle_page(page).await {
        Ok(result) => result,
        Err(error) => return Some(format!("backfill page {page}: {error}")),
    };
    cx.run.update(|run| run.pages_scanned += 1);
    let missing = match missing_battles(cx.db, &refs).await {
        Ok(missing) => missing,
        Err(error) => return Some(format!("backfill page {page}: {error}")),
    };
    let mut tried = 0;
    for battle_id in &missing {
        if tried >= BACKFILL_PER_TICK || cx.should_stop_upstream() {
            break;
        }
        cx.store(*battle_id).await;
        tried += 1;
    }
    // A battle that failed is not retried before the next pass, so one broken battle cannot
    // hold the backfill on its page forever.
    if tried == missing.len() {
        if exhausted || page >= MAX_CATALOG_PAGES {
            tracing::info!(pages = page, "battle-sync: backfill pass finished");
            cursor.finish_pass(now);
        } else {
            cursor.next_page = page + 1;
        }
    }
    None
}

/// Walks every upstream page and stores every missing battle (the forced refresh).
async fn backfill_whole_catalog(
    cx: &mut CycleContext<'_>,
    cursor: &mut BackfillCursor,
    now: DateTime<Utc>,
) -> Option<String> {
    for page in FIRST_BACKFILL_PAGE..=MAX_CATALOG_PAGES {
        if cx.should_stop_upstream() {
            return Some(format!("stopped at page {page} after repeated failures"));
        }
        let (refs, exhausted) = match cx.battles.upstream_battle_page(page).await {
            Ok(result) => result,
            Err(error) => return Some(format!("catalog page {page}: {error}")),
        };
        cx.run.update(|run| run.pages_scanned += 1);
        let missing = match missing_battles(cx.db, &refs).await {
            Ok(missing) => missing,
            Err(error) => return Some(format!("catalog page {page}: {error}")),
        };
        for battle_id in missing {
            if cx.should_stop_upstream() {
                break;
            }
            cx.store(battle_id).await;
        }
        if exhausted {
            break;
        }
    }
    cursor.finish_pass(now);
    None
}

/// The battles of `refs` that are not stored yet, in page order.
async fn missing_battles(
    db: &DatabaseConnection,
    refs: &[UpstreamBattleRef],
) -> Result<Vec<i64>, AppError> {
    let ids = refs.iter().map(|battle| battle.battle_id).collect::<Vec<_>>();
    let stored = stored_snapshots(db, &ids).await?;
    Ok(ids
        .into_iter()
        .filter(|battle_id| !stored.contains_key(battle_id))
        .collect())
}

/// Drops every repair stamp, so the repair phase re-derives every stored battle.
async fn forget_repairs(db: &DatabaseConnection) -> Result<(), AppError> {
    let backend = db.get_database_backend();
    let delete = Query::delete()
        .from_table(Alias::new("battle_repairs"))
        .to_owned();
    db.execute(backend.build(&delete)).await?;
    Ok(())
}

/// Re-derives up to `limit` stored battles whose enemy facts and loss estimates predate
/// [`REPAIR_VERSION`], from their persisted evidence, and stamps each one in `battle_repairs`.
/// Returns how many battles were tried and how many were repaired.
///
/// A battle whose re-derivation fails (a rate-limited price lookup, say) is not stamped and is
/// tried again on a later tick.
async fn repair_stored_battles(
    db: &DatabaseConnection,
    battles: &BattlesService,
    albiondata: &AlbionDataService,
    limit: u64,
) -> (u64, u32) {
    let backend = db.get_database_backend();
    let pending = Query::select()
        .column((Alias::new("s"), Alias::new("battle_id")))
        .from_as(Alias::new("guild_battle_snapshots"), Alias::new("s"))
        .join_as(
            JoinType::LeftJoin,
            Alias::new("battle_repairs"),
            Alias::new("r"),
            Expr::col((Alias::new("r"), Alias::new("battle_id")))
                .equals((Alias::new("s"), Alias::new("battle_id"))),
        )
        .cond_where(
            Cond::any()
                .add(Expr::col((Alias::new("r"), Alias::new("battle_id"))).is_null())
                .add(Expr::col((Alias::new("r"), Alias::new("version"))).lt(REPAIR_VERSION)),
        )
        .order_by((Alias::new("s"), Alias::new("start_time")), Order::Desc)
        .limit(limit)
        .to_owned();
    let rows = match db.query_all(backend.build(&pending)).await {
        Ok(rows) => rows,
        Err(e) => {
            tracing::warn!(error = %e, "battle-sync: could not list battles to repair");
            return (0, 0);
        }
    };
    let mut attempted = 0;
    let mut repaired = 0;
    for row in rows {
        let Ok(battle_id) = row.try_get_by_index::<i64>(0) else {
            continue;
        };
        attempted += 1;
        if let Err(e) = battles
            .rederive_stored_battle(db, battle_id, albiondata)
            .await
        {
            tracing::warn!(battle_id, error = %e, "battle-sync: repair failed, will retry");
            continue;
        }
        let stamp = Query::insert()
            .into_table(Alias::new("battle_repairs"))
            .columns([
                Alias::new("battle_id"),
                Alias::new("version"),
                Alias::new("repaired_at"),
            ])
            .values_panic([
                battle_id.into(),
                REPAIR_VERSION.into(),
                Utc::now().fixed_offset().into(),
            ])
            .on_conflict(
                OnConflict::column(Alias::new("battle_id"))
                    .update_columns([Alias::new("version"), Alias::new("repaired_at")])
                    .to_owned(),
            )
            .to_owned();
        if let Err(e) = db.execute(backend.build(&stamp)).await {
            tracing::warn!(battle_id, error = %e, "battle-sync: could not record a repair");
            continue;
        }
        repaired += 1;
    }
    (attempted, repaired)
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, Duration as ChronoDuration, Utc};
    use sea_orm::{ActiveModelTrait, ActiveValue::Set};

    use super::*;
    use backend_albion_data::albionbb::client::AlbionBbApiClient;
    use backend_albion_data::albionbb::test_support::{json_ok, serve};
    use backend_entities::battles::BattleLossEstimate;

    fn minutes_ago(now: DateTime<Utc>, minutes: i64) -> DateTime<Utc> {
        now - ChronoDuration::minutes(minutes)
    }

    #[test]
    fn only_recently_ended_and_not_freshly_fetched_snapshots_are_refreshed() {
        let now = Utc::now();
        // Ended 10 minutes ago, fetched 8 minutes ago: kills may still have arrived since.
        assert!(snapshot_needs_refresh(
            Some(minutes_ago(now, 10)),
            minutes_ago(now, 8),
            now
        ));
        // Fetched a minute ago: too soon to ask again.
        assert!(!snapshot_needs_refresh(
            Some(minutes_ago(now, 10)),
            minutes_ago(now, 1),
            now
        ));
        // Ended 45 minutes ago: settled, the stored snapshot is final.
        assert!(!snapshot_needs_refresh(
            Some(minutes_ago(now, 45)),
            minutes_ago(now, 40),
            now
        ));
        // Unknown end time: left alone.
        assert!(!snapshot_needs_refresh(None, minutes_ago(now, 40), now));
    }

    #[test]
    fn a_snapshot_taken_before_the_battle_settled_is_partial() {
        let now = Utc::now();
        assert!(snapshot_is_partial(minutes_ago(now, 120), minutes_ago(now, 110)));
        assert!(!snapshot_is_partial(minutes_ago(now, 120), minutes_ago(now, 80)));
    }

    #[test]
    fn the_backfill_cursor_pauses_after_a_pass_and_starts_over() {
        let now = Utc::now();
        let mut cursor = BackfillCursor {
            next_page: 7,
            resume_after: None,
        };
        assert!(cursor.ready(now));
        cursor.finish_pass(now);
        assert_eq!(cursor.next_page, FIRST_BACKFILL_PAGE);
        assert!(!cursor.ready(now + ChronoDuration::hours(1)));
        assert!(cursor.ready(now + BACKFILL_PASS_INTERVAL));
        assert_eq!(cursor, BackfillCursor::default());
    }

    /// A gameinfo battle-list entry with twenty `guild-1` players, keyed by id.
    fn battle_json(id: i64, started: DateTime<Utc>, ended: DateTime<Utc>) -> String {
        let players = (0..20)
            .map(|n| {
                format!(
                    r#""p{n}": {{"id": "p{n}", "name": "P{n}", "guildId": "guild-1", "guildName": "Guild One"}}"#
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!(
            r#"{{"id": {id}, "startTime": "{}", "endTime": "{}", "totalFame": 1000, "totalKills": 5,
            "guilds": {{"guild-1": {{"id": "guild-1", "name": "Guild One", "killFame": 1000}}}},
            "players": {{{players}}}}}"#,
            started.to_rfc3339(),
            ended.to_rfc3339()
        )
    }

    async fn insert_snapshot(
        db: &DatabaseConnection,
        battle_id: i64,
        started: DateTime<Utc>,
        ended: DateTime<Utc>,
        fetched: DateTime<Utc>,
    ) {
        backend_entities::battles::ActiveModel {
            battle_id: Set(battle_id),
            start_time: Set(started.fixed_offset()),
            end_time: Set(Some(ended.fixed_offset())),
            total_players: Set(20),
            total_kills: Set(1),
            total_fame: Set(1000),
            guilds_json: Set("[]".to_string()),
            players_json: Set("[]".to_string()),
            kills_json: Set("[]".to_string()),
            losses_json: Set(
                serde_json::to_string(&BattleLossEstimate::default()).expect("empty loss estimate")
            ),
            fetched_at: Set(fetched.fixed_offset()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("snapshot should be inserted");
    }

    async fn snapshot_fetched_at(db: &DatabaseConnection, battle_id: i64) -> DateTime<Utc> {
        SnapshotEntity::find()
            .filter(SnapshotColumn::BattleId.eq(battle_id))
            .one(db)
            .await
            .expect("snapshot query")
            .expect("snapshot exists")
            .fetched_at
            .with_timezone(&Utc)
    }

    fn service_for(base_url: &str) -> BattlesService {
        let albionbb = AlbionBbService::new(AlbionBbApiClient::new(
            Some(base_url.to_string()),
            None,
        ));
        BattlesService::new(albionbb, "guild-1".to_string(), &[], &[], "eu".to_string())
    }

    /// A battle stored before the side fix has its enemy player (known only by guild name)
    /// missing. One repair pass derives it again from the stored evidence and stamps the battle,
    /// and a second pass leaves it alone.
    #[tokio::test]
    async fn a_repair_pass_rederives_a_stored_battle_once() {
        use backend_entities::battles_evidence::{battle_guild_stat, battle_player_stat};
        use backend_entities::enemies::enemy_player;

        let db = backend_migration::testkit::migrated_sqlite().await;
        let now = Utc::now();
        insert_snapshot(&db, 7, minutes_ago(now, 90), minutes_ago(now, 80), now).await;
        // The repair re-normalizes evidence from the snapshot JSON first, so the stored payload
        // carries the same guilds and the name-only enemy player as the evidence rows below.
        {
            use sea_orm::{ActiveModelTrait, IntoActiveModel};
            let mut snapshot = SnapshotEntity::find()
                .filter(SnapshotColumn::BattleId.eq(7))
                .one(&db)
                .await
                .expect("snapshot query")
                .expect("snapshot exists")
                .into_active_model();
            snapshot.guilds_json = Set(serde_json::json!([
                { "id": "guild-1", "name": "Weaklings", "players": 1, "kills": 0, "deaths": 0,
                  "kill_fame": 0, "winner": false },
                { "id": "foe-1", "name": "D R A U G R", "players": 1, "kills": 0, "deaths": 0,
                  "kill_fame": 0, "winner": false }
            ])
            .to_string());
            snapshot.players_json = Set(serde_json::json!([
                { "id": "foe", "name": "FoeGuy", "guild_id": "", "guild_name": "D R A U G R",
                  "kills": 0, "deaths": 0, "kill_fame": 0, "death_fame": 0, "item_power": 1300.0 }
            ])
            .to_string());
            snapshot.update(&db).await.expect("snapshot update");
        }
        for (id, name, friendly) in [
            ("guild-1", "Weaklings", true),
            ("foe-1", "D R A U G R", false),
        ] {
            battle_guild_stat::ActiveModel {
                battle_id: Set(7),
                guild_id: Set(id.to_string()),
                guild_name: Set(name.to_string()),
                alliance_id: Set(None),
                alliance_name: Set(None),
                is_friendly: Set(friendly),
                players: Set(1),
                kills: Set(0),
                deaths: Set(0),
                kill_fame: Set(0),
                avg_item_power: Set(0.0),
                winner: Set(false),
                created_at: Set(now.fixed_offset()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("guild row");
        }
        battle_player_stat::ActiveModel {
            battle_id: Set(7),
            player_key: Set("id:foe".to_string()),
            player_id: Set(Some("foe".to_string())),
            player_name: Set("FoeGuy".to_string()),
            identity_source: Set("player_id".to_string()),
            guild_id: Set(String::new()),
            guild_name: Set("D R A U G R".to_string()),
            alliance_name: Set(None),
            is_friendly: Set(false),
            kills: Set(0),
            deaths: Set(0),
            kill_fame: Set(0),
            death_fame: Set(0),
            item_power: Set(1300.0),
            main_hand_item_id: Set(None),
            role: Set(None),
            role_confidence: Set(None),
            created_at: Set(now.fixed_offset()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("player row");

        let battles = service_for("http://127.0.0.1:9");
        let albiondata = AlbionDataService::default();

        let (attempted, repaired) = repair_stored_battles(&db, &battles, &albiondata, 10).await;
        assert_eq!((attempted, repaired), (1, 1));
        assert_eq!(
            enemy_player::Entity::find()
                .all(&db)
                .await
                .expect("query")
                .len(),
            1,
            "the name-only enemy player is stored"
        );

        // Stamped: a second pass does not pick the battle up again.
        let backend = db.get_database_backend();
        let stamped = db
            .query_one(Statement::from_string(
                backend,
                "SELECT version FROM battle_repairs WHERE battle_id = 7",
            ))
            .await
            .expect("query")
            .expect("stamp row");
        assert_eq!(
            stamped.try_get_by_index::<i32>(0).expect("version"),
            REPAIR_VERSION
        );
        assert_eq!(
            repair_stored_battles(&db, &battles, &albiondata, 10).await,
            (0, 0)
        );
    }

    #[tokio::test]
    async fn a_cycle_refetches_the_snapshot_of_a_battle_that_ended_recently() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let now = Utc::now();
        // Battle 1 ended 10 minutes ago and was saved an hour ago: partial, to be refreshed.
        let (recent_start, recent_end) = (minutes_ago(now, 20), minutes_ago(now, 10));
        let recent_saved = minutes_ago(now, 60);
        insert_snapshot(&db, 1, recent_start, recent_end, recent_saved).await;
        // Battle 2 ended two hours ago and was saved after it settled: final, never fetched
        // again.
        let (old_start, old_end) = (minutes_ago(now, 140), minutes_ago(now, 120));
        let old_saved = minutes_ago(now, 80);
        insert_snapshot(&db, 2, old_start, old_end, old_saved).await;

        // Requests in order: the newest (short) page, which also caches both details, then the
        // kill feed of the one battle refreshed. The short page ends the catalog, so the
        // backfill reads nothing.
        let upstream = serve(vec![
            json_ok(&format!(
                "[{},{}]",
                battle_json(1, recent_start, recent_end),
                battle_json(2, old_start, old_end)
            )),
            json_ok("[]"),
        ])
        .await;
        let battles = service_for(&upstream.base_url);
        let context = BattleLinkingContext::new("guild-1", &[], &[]);
        let hub = BattleRefreshHub::new();
        let worker = hub.register_worker("t1");
        let run = worker.start(RefreshMode::Normal, RefreshTrigger::Schedule);
        let mut cursor = BackfillCursor::default();

        let problems = run_cycle(
            &db,
            &battles,
            &AlbionDataService::default(),
            &context,
            &mut cursor,
            &run,
        )
        .await;
        assert!(problems.is_empty(), "{problems:?}");

        assert_eq!(
            upstream.request_count(),
            2,
            "exactly one kill feed was fetched: the recent battle was refreshed, the old one not"
        );
        assert!(snapshot_fetched_at(&db, 1).await > recent_saved + ChronoDuration::minutes(30));
        let untouched = snapshot_fetched_at(&db, 2).await;
        assert!(
            (untouched - old_saved).num_seconds().abs() < 1,
            "the settled battle keeps its snapshot, fetched_at is {untouched}"
        );
        assert!(cursor.resume_after.is_some(), "the one-page catalog is fully covered");
        run.finish(None);
        let last = hub.status("t1").last.expect("finished run");
        assert_eq!(last.refreshed, 1);
        assert_eq!(last.pages_scanned, 1);
        assert_eq!(last.fights_seeded, 1, "the old battle had no Fight and got one");
    }

    #[tokio::test]
    async fn a_backfill_step_stores_the_missing_battles_of_an_older_page() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let now = Utc::now();
        let (start, end) = (minutes_ago(now, 600), minutes_ago(now, 590));
        // Battle 10 is stored already; battle 11 was missed.
        insert_snapshot(&db, 10, start, end, minutes_ago(now, 500)).await;

        // Page 2 (short, so the last page), then the kill feed of battle 11.
        let upstream = serve(vec![
            json_ok(&format!(
                "[{},{}]",
                battle_json(10, start, end),
                battle_json(11, start, end)
            )),
            json_ok("[]"),
        ])
        .await;
        let battles = service_for(&upstream.base_url);
        let hub = BattleRefreshHub::new();
        let worker = hub.register_worker("t1");
        let run = worker.start(RefreshMode::Normal, RefreshTrigger::Schedule);
        let albiondata = AlbionDataService::default();
        let mut cx = CycleContext {
            db: &db,
            battles: &battles,
            albiondata: &albiondata,
            run: &run,
            force: false,
            failures: FailureStreak::default(),
        };
        let mut cursor = BackfillCursor::default();

        assert_eq!(backfill_step(&mut cx, &mut cursor, now).await, None);
        assert_eq!(upstream.request_count(), 2);
        assert!(
            stored_snapshots(&db, &[11]).await.expect("query").contains_key(&11),
            "the missed battle is stored"
        );
        assert!(cursor.resume_after.is_some(), "the short page ended the pass");

        // Inside the pause the backfill reads nothing.
        assert_eq!(backfill_step(&mut cx, &mut cursor, now).await, None);
        assert_eq!(upstream.request_count(), 2);
    }

    /// A Fight seeded with one battle id, the way an event links its battles.
    async fn insert_seeded_fight(
        db: &DatabaseConnection,
        battle_id: i64,
        started: DateTime<Utc>,
    ) -> i64 {
        use backend_entities::events::{fight, fight_battle};
        let fight_id = fight::ActiveModel {
            event_id: Set(None),
            started_at: Set(started.fixed_offset()),
            ended_at: Set(None),
            grouping_method: Set("seeded".to_string()),
            grouping_confidence: Set(0.0),
            grouping_version: Set("1".to_string()),
            needs_review: Set(false),
            created_at: Set(started.fixed_offset()),
            updated_at: Set(started.fixed_offset()),
            outcome: Set("unknown".to_string()),
            outcome_method: Set(None),
            analytics_computed_at: Set(None),
            analytics_stale: Set(true),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert fight")
        .id;
        fight_battle::ActiveModel {
            fight_id: Set(fight_id),
            battle_id: Set(battle_id),
            sequence_number: Set(1),
            created_at: Set(started.fixed_offset()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert fight segment");
        fight_id
    }

    /// An event seeded Fights from battle ids alone. The segments phase stores the recent
    /// segment that has no snapshot, leaves the stored one and (on a normal cycle) the one
    /// older than the horizon alone.
    #[tokio::test]
    async fn the_segments_phase_stores_fight_battles_that_have_no_snapshot() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let now = Utc::now();
        let (start, end) = (minutes_ago(now, 120), minutes_ago(now, 110));
        insert_seeded_fight(&db, 21, start).await;
        insert_seeded_fight(&db, 22, now - ChronoDuration::days(45)).await;
        insert_seeded_fight(&db, 23, start).await;
        insert_snapshot(&db, 23, start, end, minutes_ago(now, 60)).await;

        // Only battle 21 is fetched: its detail, then its (empty) kill feed.
        let upstream = serve(vec![json_ok(&battle_json(21, start, end)), json_ok("[]")]).await;
        let battles = service_for(&upstream.base_url);
        let hub = BattleRefreshHub::new();
        let worker = hub.register_worker("t1");
        let run = worker.start(RefreshMode::Normal, RefreshTrigger::Schedule);
        let albiondata = AlbionDataService::default();
        let mut cx = CycleContext {
            db: &db,
            battles: &battles,
            albiondata: &albiondata,
            run: &run,
            force: false,
            failures: FailureStreak::default(),
        };

        store_unsnapshotted_segments(&mut cx, now, &HashSet::new())
            .await
            .expect("segments phase runs");

        assert_eq!(upstream.request_count(), 2);
        let stored = stored_snapshots(&db, &[21, 22]).await.expect("query");
        assert!(stored.contains_key(&21), "the recent segment is stored");
        assert!(!stored.contains_key(&22), "the old segment waits for a forced run");
        run.finish(None);
        assert_eq!(hub.status("t1").last.expect("finished run").stored, 1);
    }
}
