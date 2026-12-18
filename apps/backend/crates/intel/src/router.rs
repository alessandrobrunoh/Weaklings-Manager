//! Intel routing module.
//!
//! Exposes enemy scouting: browsing the scout library, scouting a battle,
//! similarity comparisons, counter recommendations and the matchup matrix.

use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    routing::{get, post},
};

use chrono::{DateTime, Utc};

use crate::alliance::IntelAlliance;
use crate::analytics::insights::{
    IntelFights, IntelKillboard, IntelMass, IntelRivals, build_fights, build_killboard, build_mass,
    build_rivals,
};
use crate::analytics::{
    IntelComps, IntelOverview, IntelPlayer, IntelRoster, PeriodParams, Window, build_alliance,
    build_comps, build_killers, build_overview, build_player, build_roster,
};
use crate::auto_scout::{BackfillOutcome, scout_snapshots_before};
use crate::cache::ReportCache;
use crate::killers::IntelKillers;
use crate::matchups::{MatchupReport, matchups};
use crate::models::{
    CounterSuggestion, ScoutFilters, ScoutOutcome, ScoutedCompDetail, SimilarityHit,
    UpdateScoutRequest,
};
use crate::report::{
    DateRange, GuildReport, PlayerReport, ReportLeaderboards, ReportParams, build_guild_report,
    build_player_report,
};
use crate::schemas::{ApiResponseScoutBackfillOutcome, PaginatedScoutedComp};
use crate::service::IntelService;
use backend_core::albion_common::BattleLinkingContext;
use backend_core::config::Config;
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::pagination::PaginationParams;
use backend_core::responses::ApiResponse;
use backend_identity::auth::{Permission, Permissions, UserContext};
use backend_identity::tenant::CurrentTenantId;

/// Default page size for `POST /scouts/backfill` when `limit` is omitted.
const DEFAULT_BACKFILL_LIMIT: u64 = 200;

/// Default number of entries returned by the similarity and counter endpoints.
const DEFAULT_SUGGESTION_LIMIT: usize = 5;
/// Hard ceiling so a client cannot ask for an unbounded comparison sweep.
const MAX_SUGGESTION_LIMIT: usize = 50;

/// Query parameters for `GET /scouts`.
///
/// Pagination fields are declared inline rather than flattened, since axum's
/// `Query` extractor cannot deserialize non-string fields through a flattened
/// struct — the same constraint documented in the regear router.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct ListScoutsQuery {
    /// The page number to fetch (1-indexed). Defaults to 1.
    pub page: Option<u64>,
    /// The maximum number of items per page.
    pub limit: Option<u64>,
    /// The filter query parameters.
    #[serde(flatten)]
    pub filters: ScoutFilters,
}

impl ListScoutsQuery {
    fn pagination(&self) -> PaginationParams {
        PaginationParams {
            page: self.page,
            limit: self.limit,
        }
    }
}

/// Query parameters for `POST /scouts/from-battle/{battle_id}`.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct ScoutBattleQuery {
    /// Compute the drafts and return them without writing anything.
    pub dry_run: Option<bool>,
}

/// Query parameters for `POST /scouts/backfill`.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct ScoutBackfillQuery {
    /// Only consider snapshots strictly older than this. Defaults to now.
    /// Pass the previous response's `oldest_considered_start_time` here to
    /// keep paging backward through history.
    pub before: Option<DateTime<Utc>>,
    /// Maximum snapshots to consider in this page. Defaults to
    /// [`DEFAULT_BACKFILL_LIMIT`], capped server-side regardless of what is
    /// requested.
    pub limit: Option<u64>,
}

/// Query parameters for the similarity and counter endpoints.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct SuggestionQuery {
    /// Maximum entries to return.
    pub limit: Option<usize>,
}

impl SuggestionQuery {
    fn resolved(&self) -> usize {
        self.limit
            .unwrap_or(DEFAULT_SUGGESTION_LIMIT)
            .clamp(1, MAX_SUGGESTION_LIMIT)
    }
}

/// Query parameters for `GET /matchups`.
#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct MatchupQuery {
    /// Restrict the matrix to one scouted comp.
    pub scout_id: Option<i64>,
}

/// Creates the router for the intel module.
///
/// `/scouts/from-battle/{battle_id}` is registered before `/scouts/{id}` so the
/// literal segment always wins; the same ordering caveat applies here as in the
/// battles router.
pub fn router() -> Router {
    Router::new()
        .route("/scouts", get(list_scouts))
        .route("/scouts/from-battle/{battle_id}", post(scout_battle))
        .route("/scouts/backfill", post(scout_snapshots_backfill))
        .route(
            "/scouts/{id}",
            get(get_scout).patch(update_scout).delete(delete_scout),
        )
        .route("/scouts/{id}/similar", get(similar_scouts))
        .route("/scouts/{id}/counters", get(counters))
        .route("/comps/{comp_id}/threats", get(threats_to_comp))
        .route("/matchups", get(matchup_matrix))
        .route("/leaderboards", get(leaderboards))
        .route("/report", get(guild_report))
        .route("/report/refresh", post(refresh_guild_report))
        .route("/players/{user_id}", get(player_report))
        .route("/overview", get(overview))
        .route("/comps", get(our_comps))
        .route("/weapon-roles", get(weapon_roles))
        .route("/killers", get(killers))
        .route("/alliance", get(alliance))
        .route("/roster", get(roster))
        .route("/roster/{user_id}", get(roster_member))
        .route("/fights", get(fights))
        .route("/mass", get(mass))
        .route("/rivals", get(rivals))
        .route("/killboard", get(killboard))
}

/// Builds the friendly-guild classifier from configuration.
///
/// Guild identity is always configuration-driven; no guild name is ever
/// hardcoded in this module.
async fn guild_context(
    _cfg: &Config,
    control: &sea_orm::DatabaseConnection,
    tenant_id: &str,
) -> Result<BattleLinkingContext, AppError> {
    Ok(
        backend_identity::albion_scope::load_albion_scope(control, tenant_id)
            .await?
            .linking_context(),
    )
}

/// Paginated list of scouted enemy compositions.
///
/// # Errors
///
/// Returns `403 Forbidden` if the caller lacks `intel.view`, or `400` if an
/// unknown `category` is supplied.
#[utoipa::path(
    get,
    path = "/api/intel/scouts",
    tag = "intel",
    summary = "List scouted enemy compositions",
    description = "Browse the scout library. Supports free-text search over scout and guild \
        name, filtering by engagement bracket and opponent guild, and sorting by `saved_at` \
        (default), `threat` or `battles`. Archived scouts are hidden unless requested.",
    security(("session_cookie" = ["intel.view"])),
    params(ListScoutsQuery),
    responses(
        (status = 200, description = "Scouts retrieved", body = ApiResponse<PaginatedScoutedComp>),
        (status = 401, description = "Unauthorized", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn list_scouts(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<ListScoutsQuery>,
) -> Result<Json<ApiResponse<PaginatedScoutedComp>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let service = IntelService::new();
    let paginated = service
        .list_scouts(&db, &query.pagination(), &query.filters)
        .await?;
    Ok(Json(ApiResponse::new(PaginatedScoutedComp::from(
        paginated,
    ))))
}

/// Full dossier for one scouted composition.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, `404` if the scout is unknown.
#[utoipa::path(
    get,
    path = "/api/intel/scouts/{id}",
    tag = "intel",
    summary = "Get one scouted enemy composition",
    description = "Returns the roster, role and weapon histograms, source battles and the \
        win/loss record of our comps against this scout. `weapon_sample_size` reports how many \
        of the observed players actually contributed a weapon.",
    security(("session_cookie" = ["intel.view"])),
    params(("id" = i64, Path, description = "Scouted comp id")),
    responses(
        (status = 200, description = "Scout retrieved", body = ApiResponse<ScoutedCompDetail>),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails),
        (status = 404, description = "Scout not found", body = ProblemDetails)
    )
)]
pub async fn get_scout(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<ScoutedCompDetail>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let detail = IntelService::new().get_scout(&db, id).await?;
    Ok(Json(ApiResponse::new(detail)))
}

/// Updates the officer-editable fields of a scout.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.manage`, `404` if unknown.
#[utoipa::path(
    patch,
    path = "/api/intel/scouts/{id}",
    tag = "intel",
    summary = "Update a scouted enemy composition",
    description = "Renames a scout, edits officer notes, corrects its engagement bracket, or \
        archives it. Archiving hides a scout while preserving its battles and matchup history.",
    security(("session_cookie" = ["intel.manage"])),
    params(("id" = i64, Path, description = "Scouted comp id")),
    request_body = UpdateScoutRequest,
    responses(
        (status = 200, description = "Scout updated", body = ApiResponse<ScoutedCompDetail>),
        (status = 403, description = "Forbidden - lacks intel.manage", body = ProblemDetails),
        (status = 404, description = "Scout not found", body = ProblemDetails)
    )
)]
pub async fn update_scout(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateScoutRequest>,
) -> Result<Json<ApiResponse<ScoutedCompDetail>>, AppError> {
    user.require(&perms, Permission::IntelEdit).await?;
    let detail = IntelService::new().update_scout(&db, id, &body).await?;
    Ok(Json(ApiResponse::new(detail)))
}

/// Permanently deletes a scout and its battle links.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.manage`, `404` if unknown.
#[utoipa::path(
    delete,
    path = "/api/intel/scouts/{id}",
    tag = "intel",
    summary = "Delete a scouted enemy composition",
    description = "Removes the scout and its battle links. Prefer archiving when the intent is \
        to tidy the board, since deletion also discards matchup history.",
    security(("session_cookie" = ["intel.manage"])),
    params(("id" = i64, Path, description = "Scouted comp id")),
    responses(
        (status = 200, description = "Scout deleted"),
        (status = 403, description = "Forbidden - lacks intel.manage", body = ProblemDetails),
        (status = 404, description = "Scout not found", body = ProblemDetails)
    )
)]
pub async fn delete_scout(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<()>>, AppError> {
    user.require(&perms, Permission::IntelDelete).await?;
    IntelService::new().delete_scout(&db, id).await?;
    Ok(Json(ApiResponse::new(())))
}

/// Scouts one stored battle, creating or merging one comp per opposing guild.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.manage`, `404` if no snapshot exists.
#[utoipa::path(
    post,
    path = "/api/intel/scouts/from-battle/{battle_id}",
    tag = "intel",
    summary = "Scout a battle",
    description = "Reads the stored battle snapshot and derives one enemy composition per \
        opposing guild, merging into an existing scout when the fingerprint or the \
        guild-and-bracket pair already matches. Our own guild and configured allies are always \
        excluded. Pass `dry_run=true` to preview without writing. Idempotent: re-scouting a \
        battle already linked to a scout changes nothing.",
    security(("session_cookie" = ["intel.manage"])),
    params(("battle_id" = i64, Path, description = "AlbionBB battle id"), ScoutBattleQuery),
    responses(
        (status = 200, description = "Battle scouted", body = ApiResponse<Vec<ScoutOutcome>>),
        (status = 403, description = "Forbidden - lacks intel.manage", body = ProblemDetails),
        (status = 404, description = "No stored snapshot for that battle", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn scout_battle(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Path(battle_id): Path<i64>,
    Query(query): Query<ScoutBattleQuery>,
) -> Result<Json<ApiResponse<Vec<ScoutOutcome>>>, AppError> {
    user.require(&perms, Permission::IntelCreate).await?;
    let outcomes = IntelService::new()
        .scout_battle(
            &db,
            &guild_context(&cfg, &control.0, &tenant.0).await?,
            battle_id,
            query.dry_run.unwrap_or(false),
            Some(user.user_id),
        )
        .await?;
    Ok(Json(ApiResponse::new(outcomes)))
}

/// Manually scouts one page of battle snapshots older than `before`.
///
/// `scout_recent_snapshots` (the background pass that runs alongside battle
/// sync) only ever looks at the newest 50 snapshots, so a battle that misses
/// that window before being scouted is never picked up automatically. This
/// is the officer-triggered fix: a cursor over history rather than a fixed
/// window. Call once with no `before` to start from now, then keep calling
/// again with `before` set to the previous response's
/// `oldest_considered_start_time` until `considered` comes back `0`, which
/// means the cursor has reached the end of the snapshot history.
///
/// # Errors
///
/// Returns `403 Forbidden` if the caller lacks `intel.create`.
#[utoipa::path(
    post,
    path = "/api/intel/scouts/backfill",
    tag = "intel",
    summary = "Backfill scouting over battle history",
    description = "Pages backward through `guild_battle_snapshots` by `start_time`, scouting \
        whichever snapshots in the page are not already linked in `scouted_comp_battles`. \
        Unlike the automatic pass that only ever looks at the newest 50 snapshots, this lets an \
        officer walk the full history on demand. Call repeatedly, passing each response's \
        `oldest_considered_start_time` back as the next call's `before`, until `considered` is \
        `0`.",
    security(("session_cookie" = ["intel.create"])),
    params(ScoutBackfillQuery),
    responses(
        (status = 200, description = "One backfill page scouted", body = ApiResponseScoutBackfillOutcome),
        (status = 403, description = "Forbidden - lacks intel.create", body = ProblemDetails)
    )
)]
pub async fn scout_snapshots_backfill(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(query): Query<ScoutBackfillQuery>,
) -> Result<Json<ApiResponse<BackfillOutcome>>, AppError> {
    user.require(&perms, Permission::IntelCreate).await?;
    let before = query.before.unwrap_or_else(Utc::now);
    let limit = query.limit.unwrap_or(DEFAULT_BACKFILL_LIMIT);
    let outcome = scout_snapshots_before(
        &db,
        &guild_context(&cfg, &control.0, &tenant.0).await?,
        before,
        limit,
    )
    .await?;
    Ok(Json(ApiResponse::new(outcome)))
}

/// Other scouts ranked by resemblance to this one.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, `404` if the scout is unknown.
#[utoipa::path(
    get,
    path = "/api/intel/scouts/{id}/similar",
    tag = "intel",
    summary = "Find similar enemy compositions",
    description = "Scores every other scout against this one. The blend is 55% role shape and \
        45% weapon mix, scaled down by roster-size mismatch. `full_weapon_coverage` is false \
        when either side's weapons came from a partial kill feed, which understates the score.",
    security(("session_cookie" = ["intel.view"])),
    params(("id" = i64, Path, description = "Scouted comp id"), SuggestionQuery),
    responses(
        (status = 200, description = "Similar scouts", body = ApiResponse<Vec<SimilarityHit>>),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails),
        (status = 404, description = "Scout not found", body = ProblemDetails)
    )
)]
pub async fn similar_scouts(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Query(query): Query<SuggestionQuery>,
) -> Result<Json<ApiResponse<Vec<SimilarityHit>>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let hits = IntelService::new()
        .similar_scouts(&db, id, query.resolved())
        .await?;
    Ok(Json(ApiResponse::new(hits)))
}

/// Our comps ranked as answers to this scout.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, `404` if the scout is unknown.
#[utoipa::path(
    get,
    path = "/api/intel/scouts/{id}/counters",
    tag = "intel",
    summary = "Recommend counters to an enemy composition",
    description = "Ranks our comps against this scout, proven record first and resemblance \
        second. `tested` distinguishes comps we have actually fielded against this opponent \
        from those suggested purely by similarity.",
    security(("session_cookie" = ["intel.view"])),
    params(("id" = i64, Path, description = "Scouted comp id"), SuggestionQuery),
    responses(
        (status = 200, description = "Counter suggestions", body = ApiResponse<Vec<CounterSuggestion>>),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails),
        (status = 404, description = "Scout not found", body = ProblemDetails)
    )
)]
pub async fn counters(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(id): Path<i64>,
    Query(query): Query<SuggestionQuery>,
) -> Result<Json<ApiResponse<Vec<CounterSuggestion>>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let suggestions = IntelService::new()
        .counters(&db, id, query.resolved())
        .await?;
    Ok(Json(ApiResponse::new(suggestions)))
}

/// Scouts ranked by how closely they resemble one of our comps.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, `404` if the comp has no builds.
#[utoipa::path(
    get,
    path = "/api/intel/comps/{comp_id}/threats",
    tag = "intel",
    summary = "Find enemy compositions resembling one of our comps",
    description = "Scores every scout against one of our own comps, expanded from its build \
        quantities into virtual players. Comp variants do not inherit their parent's builds.",
    security(("session_cookie" = ["intel.view"])),
    params(("comp_id" = i64, Path, description = "Our comp id"), SuggestionQuery),
    responses(
        (status = 200, description = "Threatening scouts", body = ApiResponse<Vec<SimilarityHit>>),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails),
        (status = 404, description = "Comp not found or has no builds", body = ProblemDetails)
    )
)]
pub async fn threats_to_comp(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(comp_id): Path<i64>,
    Query(query): Query<SuggestionQuery>,
) -> Result<Json<ApiResponse<Vec<SimilarityHit>>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let hits = IntelService::new()
        .threats_to_comp(&db, comp_id, query.resolved())
        .await?;
    Ok(Json(ApiResponse::new(hits)))
}

/// The full matchup matrix of our comps against scouted comps.
///
/// # Errors
///
/// Returns `403 Forbidden` if the caller lacks `intel.view`.
#[utoipa::path(
    get,
    path = "/api/intel/matchups",
    tag = "intel",
    summary = "Matchup matrix",
    description = "Win/loss tallies per (our comp, scouted comp) pair, taken from the stored \
        battle outcomes. `coverage` reports how many of the underlying battles could be \
        attributed to one of our comps: battles never linked to an event have no comp and are \
        excluded, which is the usual reason a matrix looks sparse.",
    security(("session_cookie" = ["intel.view"])),
    params(MatchupQuery),
    responses(
        (status = 200, description = "Matchup matrix", body = ApiResponse<MatchupReport>),
        (status = 401, description = "Unauthorized", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn matchup_matrix(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(query): Query<MatchupQuery>,
) -> Result<Json<ApiResponse<MatchupReport>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let scope: Vec<i64> = query.scout_id.into_iter().collect();
    let report = matchups(&db, &scope).await?;
    Ok(Json(ApiResponse::new(report)))
}

/// The full guild report for a window.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.report.view`, or `400` if the
/// window bounds are not RFC 3339 or are inverted.
#[utoipa::path(
    get,
    path = "/api/intel/report",
    tag = "intel",
    summary = "Guild report",
    description = "One aggregate behind every Intel dashboard tab: combat performance, \
        operations and attendance, silver flow, per-member and per-comp rows, enemy threat \
        board, weapon meta, an hour-of-day histogram, activity timeline and leaderboards. \
        Defaults to the last 30 days. Served from a short-lived cache; `data_quality` reports \
        how much of the underlying data could be attributed to a comp or a linked member.",
    security(("session_cookie" = ["intel.report.view"])),
    params(ReportParams),
    responses(
        (status = 200, description = "Report computed", body = ApiResponse<GuildReport>),
        (status = 400, description = "Invalid window", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.report.view", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn guild_report(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(cache): Extension<ReportCache>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(params): Query<ReportParams>,
) -> Result<Json<ApiResponse<GuildReport>>, AppError> {
    user.require(&perms, Permission::IntelReportView).await?;
    let range = DateRange::resolve(params.from.as_deref(), params.to.as_deref())?;
    let granularity = params.granularity.as_deref().unwrap_or("week");
    if let Some(cached) = cache.get(&tenant.0, range, granularity) {
        return Ok(Json(ApiResponse::new(cached)));
    }
    let report = build_guild_report(
        &db,
        &guild_context(&cfg, &control.0, &tenant.0).await?,
        range,
        granularity,
    )
    .await?;
    cache.put(&tenant.0, range, granularity, &report);
    Ok(Json(ApiResponse::new(report)))
}

/// Recomputes the report, bypassing and refreshing the cache.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.manage`, or `400` for a bad window.
#[utoipa::path(
    post,
    path = "/api/intel/report/refresh",
    tag = "intel",
    summary = "Recompute the guild report",
    description = "Drops the cached report and recomputes it. Use after an import or a bulk \
        correction, when waiting out the cache would show officers stale figures.",
    security(("session_cookie" = ["intel.manage"])),
    params(ReportParams),
    responses(
        (status = 200, description = "Report recomputed", body = ApiResponse<GuildReport>),
        (status = 400, description = "Invalid window", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.manage", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn refresh_guild_report(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(cache): Extension<ReportCache>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(params): Query<ReportParams>,
) -> Result<Json<ApiResponse<GuildReport>>, AppError> {
    user.require(&perms, Permission::IntelEdit).await?;
    let range = DateRange::resolve(params.from.as_deref(), params.to.as_deref())?;
    let granularity = params.granularity.as_deref().unwrap_or("week");
    cache.invalidate(&tenant.0);
    let report = build_guild_report(
        &db,
        &guild_context(&cfg, &control.0, &tenant.0).await?,
        range,
        granularity,
    )
    .await?;
    cache.put(&tenant.0, range, granularity, &report);
    Ok(Json(ApiResponse::new(report)))
}

/// Member leaderboards for a window.
///
/// Split out from the full report deliberately. Rankings are something every
/// member should see, while the report around them carries silver flow and
/// per-member bank balances that are officer business — so this endpoint is
/// gated at `intel.view` and returns only the boards. The financial boards
/// (`silver_lost`, `split_earnings`, `regear_silver`, `siphoned`) are further
/// gated behind `intel.report.view`: a caller without it gets every other
/// board with the financial ones returned empty rather than 403ing the whole
/// request.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for a bad window.
#[utoipa::path(
    get,
    path = "/api/intel/leaderboards",
    tag = "intel",
    summary = "Member leaderboards",
    description = "Attendance, kills, deaths, kill and death fame, silver lost, split \
        earnings, regear silver and siphoned energy, each ranked over the window and computed \
        from real activity rather than stored counters. Members with nothing to show are \
        omitted rather than padding the tail with zeroes. Defaults to the last 30 days. The \
        silver lost, split earnings, regear silver and siphoned boards are only populated for \
        callers who also hold `intel.report.view`; other callers get empty arrays for those \
        boards.",
    security(("session_cookie" = ["intel.view"])),
    params(ReportParams),
    responses(
        (status = 200, description = "Leaderboards computed", body = ApiResponse<ReportLeaderboards>),
        (status = 400, description = "Invalid window", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn leaderboards(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(cache): Extension<ReportCache>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(params): Query<ReportParams>,
) -> Result<Json<ApiResponse<ReportLeaderboards>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    // Silver flow is officer business (same gate as `/report`); a caller with
    // only `intel.view` gets the combat/attendance boards but not the
    // financial ones.
    let can_see_financials = user
        .has_permission(&perms, Permission::IntelReportView)
        .await;
    let range = DateRange::resolve(params.from.as_deref(), params.to.as_deref())?;
    let granularity = params.granularity.as_deref().unwrap_or("week");
    // Shares the report's cache: an officer who already opened the dashboard
    // has paid for this computation, and vice versa.
    let mut leaderboards = if let Some(cached) = cache.get(&tenant.0, range, granularity) {
        cached.leaderboards
    } else {
        let report = build_guild_report(
            &db,
            &guild_context(&cfg, &control.0, &tenant.0).await?,
            range,
            granularity,
        )
        .await?;
        cache.put(&tenant.0, range, granularity, &report);
        report.leaderboards
    };
    if !can_see_financials {
        leaderboards.silver_lost.clear();
        leaderboards.split_earnings.clear();
        leaderboards.regear_silver.clear();
        leaderboards.siphoned.clear();
    }
    Ok(Json(ApiResponse::new(leaderboards)))
}

/// One member's combat record for a window: their roster row plus a weekly
/// breakdown and their most recent fights.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.report.view` (the same gate as
/// `/report`, since this surfaces the same per-member silver and split
/// figures one row at a time), `400` for an invalid window, or `404` if
/// `user_id` does not exist.
#[utoipa::path(
    get,
    path = "/api/intel/players/{user_id}",
    tag = "intel",
    summary = "Get one member's intel report",
    description = "The guild report's per-member row, expanded with a weekly breakdown \
        (fights, win rate, kills, deaths, kill fame, silver lost) and this member's most \
        recent fights. Defaults to the last 30 days, not served from the guild report's cache.",
    security(("session_cookie" = ["intel.report.view"])),
    params(("user_id" = i64, Path, description = "App user id"), ReportParams),
    responses(
        (status = 200, description = "Player report computed", body = ApiResponse<PlayerReport>),
        (status = 400, description = "Invalid window", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.report.view", body = ProblemDetails),
        (status = 404, description = "No such user", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn player_report(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Path(user_id): Path<i64>,
    Query(params): Query<ReportParams>,
) -> Result<Json<ApiResponse<PlayerReport>>, AppError> {
    user.require(&perms, Permission::IntelReportView).await?;
    let range = DateRange::resolve(params.from.as_deref(), params.to.as_deref())?;
    let report = build_player_report(
        &db,
        &guild_context(&cfg, &control.0, &tenant.0).await?,
        user_id,
        range,
    )
    .await?
    .ok_or_else(|| AppError::NotFound(format!("no user with id {user_id}")))?;
    Ok(Json(ApiResponse::new(report)))
}

/// How the guild is doing over a period.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period or a bad window.
#[utoipa::path(
    get,
    path = "/api/intel/overview",
    tag = "intel",
    summary = "Guild overview for a period",
    description = "Headline combat numbers over the selected period (`7d`, `30d`, `90d`, `all`, \
        or a custom `from`/`to`), the same numbers for the preceding period of equal length, a \
        weekly trend, the newest fights and the opponents met most often. Outcomes are the \
        stored fight outcomes. Rates are null, not zero, when there is nothing to divide by. \
        Estimated silver lost is only returned to callers who also hold `intel.report.view`.",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Overview computed", body = ApiResponse<IntelOverview>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn overview(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelOverview>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let financials = user
        .has_permission(&perms, Permission::IntelReportView)
        .await;
    let window = Window::resolve(&params)?;
    Ok(Json(ApiResponse::new(
        build_overview(&db, &window, financials).await?,
    )))
}

/// The comps we fielded over a period.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/comps",
    tag = "intel",
    summary = "Our comps for a period",
    description = "Every comp fielded in a fight during the period, with usage, record, K/D, \
        average players, last use and its best and worst matchups against enemy guilds. A fight \
        is attributed to a comp through its event; fights with no event are reported as \
        `unattributed_fights` rather than guessed.",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Comps computed", body = ApiResponse<IntelComps>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn our_comps(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelComps>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let financials = user
        .has_permission(&perms, Permission::IntelReportView)
        .await;
    let window = Window::resolve(&params)?;
    Ok(Json(ApiResponse::new(
        build_comps(&db, &window, financials).await?,
    )))
}

/// Who kills us and whom we kill over a period.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.opponents.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/killers",
    tag = "intel",
    summary = "Who kills us and whom we kill",
    description = "Both directions of the kill ledger over the period's fights: the credited \
        killers (top damage dealer of the killing side, else the last hit), their weapons, and \
        the guilds involved. Allies count as us. Read from the stored kills of each battle.",
    security(("session_cookie" = ["intel.opponents.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Ledger computed", body = ApiResponse<IntelKillers>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.opponents.view", body = ProblemDetails)
    )
)]
pub async fn killers(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelKillers>>, AppError> {
    user.require(&perms, Permission::IntelOpponentsView).await?;
    let window = Window::resolve(&params)?;
    Ok(Json(ApiResponse::new(build_killers(&db, &window).await?)))
}

/// Each guild of our side over a period, and our record alone or together.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, `400` for an unknown period, or an error when
/// the tenant has no Albion guild or alliance configured.
#[utoipa::path(
    get,
    path = "/api/intel/alliance",
    tag = "intel",
    summary = "Weight of each guild of our side",
    description = "Per friendly guild over the period's fights: fights present, our record in \
        them, average players, kills, deaths, fame, and its share of our side's players and \
        kills. Also our record when one guild fought alone versus two or more together. A \
        fight's segments are merged per guild (largest player count, summed kills).",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Alliance computed", body = ApiResponse<IntelAlliance>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn alliance(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Extension(control): Extension<backend_identity::tenant::ControlDb>,
    Extension(tenant): Extension<CurrentTenantId>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelAlliance>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let window = Window::resolve(&params)?;
    let side = backend_identity::albion_scope::load_friendly_side(&control.0, &tenant.0).await?;
    Ok(Json(ApiResponse::new(
        build_alliance(&db, &window, &side).await?,
    )))
}

/// One row of the weapon → role table the battle analytics classify players with.
#[derive(Debug, Clone, serde::Serialize, utoipa::ToSchema)]
pub struct WeaponRoleRow {
    /// Item id without tier and enchantment (`2H_HOLYSTAFF_UNDEAD`).
    pub weapon: String,
    /// `tank`, `healer`, `support` or `dps`.
    pub role: String,
    /// What the weapon does inside its role: `melee`/`ranged` for DPS, the weapon line otherwise.
    pub kind: String,
    /// `false` for new or ambiguous weapons whose role should be double-checked.
    pub sure: bool,
}

/// The weapon → role table.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`.
#[utoipa::path(
    get,
    path = "/api/intel/weapon-roles",
    tag = "intel",
    summary = "Weapon role table",
    description = "The static table that assigns a ZvZ role to every main-hand weapon in battle \
        analytics, sorted by role then weapon. Weapons missing from it fall back to their weapon \
        family, or to `unknown`; the guild's own curated builds take precedence over it.",
    security(("session_cookie" = ["intel.view"])),
    responses(
        (status = 200, description = "Table", body = ApiResponse<Vec<WeaponRoleRow>>),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn weapon_roles(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
) -> Result<Json<ApiResponse<Vec<WeaponRoleRow>>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let mut rows: Vec<WeaponRoleRow> = backend_battles::battles::roles::WEAPON_ROLES
        .iter()
        .map(|row| WeaponRoleRow {
            weapon: row.item.to_owned(),
            role: row.role.as_str().to_owned(),
            kind: row.kind.to_owned(),
            sure: row.sure,
        })
        .collect();
    rows.sort_by(|a, b| a.role.cmp(&b.role).then_with(|| a.weapon.cmp(&b.weapon)));
    Ok(Json(ApiResponse::new(rows)))
}

/// Our players over a period.
///
/// A caller holding only `intel.view` gets their own row; `intel.report.view` unlocks the whole
/// roster. The restriction is applied here, not in the client.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/roster",
    tag = "intel",
    summary = "Our players for a period",
    description = "One row per guild member: fights attended and attendance rate, kills, deaths, \
        K/D, kill and death fame, average item power, most-played weapons and role, and the \
        last fight. Attendance is measured against fights that have a computed rollup. Members \
        are matched to battle characters through their linked Albion character; characters \
        nobody has linked are listed in `unlinked_players`. Callers with only `intel.view` \
        receive just their own row (`scope` is `self`); `intel.report.view` returns everyone.",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Roster computed", body = ApiResponse<IntelRoster>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn roster(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelRoster>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let sees_everyone = user
        .has_permission(&perms, Permission::IntelReportView)
        .await;
    let window = Window::resolve(&params)?;
    let only_user = (!sees_everyone).then_some(user.user_id);
    Ok(Json(ApiResponse::new(
        build_roster(&db, &window, only_user).await?,
    )))
}

/// One member's intel over a period.
///
/// # Errors
///
/// Returns `403 Forbidden` when the caller lacks `intel.view`, or asks for another member
/// without `intel.report.view`; `400` for an unknown period; `404` if the member does not exist.
#[utoipa::path(
    get,
    path = "/api/intel/roster/{user_id}",
    tag = "intel",
    summary = "One player's intel for a period",
    description = "The member's roster row plus a weekly breakdown, their fights (newest \
        first), weapons and roles played, the builds they signed up with and the comps they \
        fought in. Any member may read their own page with `intel.view`; reading someone else's \
        needs `intel.report.view`.",
    security(("session_cookie" = ["intel.view"])),
    params(("user_id" = i64, Path, description = "App user id"), PeriodParams),
    responses(
        (status = 200, description = "Player computed", body = ApiResponse<IntelPlayer>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - another member's page needs intel.report.view", body = ProblemDetails),
        (status = 404, description = "No such user", body = ProblemDetails)
    )
)]
pub async fn roster_member(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Path(user_id): Path<i64>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelPlayer>>, AppError> {
    if user.user_id == user_id {
        user.require(&perms, Permission::IntelView).await?;
    } else {
        user.require(&perms, Permission::IntelReportView).await?;
    }
    let window = Window::resolve(&params)?;
    let player = build_player(&db, &window, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("no user with id {user_id}")))?;
    Ok(Json(ApiResponse::new(player)))
}

/// Every fight of a period, analysed.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/fights",
    tag = "intel",
    summary = "Our fights for a period, analysed",
    description = "Every fight of the period, newest first (capped at 500, `total` counts all), \
        each with its row figures plus first blood (side of the first stored kill), healers and \
        tanks we lost, enemy healers we killed, distinct enemy guilds and duration. Also the \
        win factors (turnout and item power gap in wins versus defeats) and the kills of every \
        fight pooled by minute since its start. Each fight lists the enemy guild and alliance \
        names it involved. `participant` (a member's user id) keeps only the fights that \
        member took part in, before the cap; another member's fights need \
        `intel.report.view`. Estimated silver lost needs `intel.report.view`.",
    security(("session_cookie" = ["intel.view"])),
    params(IntelFightsParams),
    responses(
        (status = 200, description = "Fights computed", body = ApiResponse<IntelFights>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view, or another member's fights without intel.report.view", body = ProblemDetails)
    )
)]
pub async fn fights(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<IntelFightsParams>,
) -> Result<Json<ApiResponse<IntelFights>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let financials = user
        .has_permission(&perms, Permission::IntelReportView)
        .await;
    if params.participant.is_some_and(|id| id != user.user_id) {
        user.require(&perms, Permission::IntelReportView).await?;
    }
    let window = Window::resolve(&params.period())?;
    Ok(Json(ApiResponse::new(
        build_fights(&db, &window, financials, params.participant).await?,
    )))
}

/// Query parameters of `GET /api/intel/fights`: the period plus an optional member.
///
/// Declared inline rather than flattening [`PeriodParams`], because axum's query extractor
/// cannot read a non-string field through a flattened struct.
#[derive(Debug, Clone, serde::Deserialize, utoipa::IntoParams)]
pub struct IntelFightsParams {
    /// `7d`, `30d` (default), `90d` or `all`. Ignored when `from` or `to` is given.
    pub period: Option<String>,
    /// Custom window start, RFC 3339.
    pub from: Option<String>,
    /// Custom window end, RFC 3339. Defaults to now.
    pub to: Option<String>,
    /// Keep only the fights this member (app user id) took part in.
    pub participant: Option<i64>,
}

impl IntelFightsParams {
    fn period(&self) -> PeriodParams {
        PeriodParams {
            period: self.period.clone(),
            from: self.from.clone(),
            to: self.to.clone(),
        }
    }
}

/// When, how much and who masses over a period.
///
/// A caller holding only `intel.view` gets only their own member row and no pairs or absent
/// list; `intel.report.view` unlocks everyone.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/mass",
    tag = "intel",
    summary = "When, how much and who masses",
    description = "Fights per weekday and UTC hour, sessions (fights less than 40 minutes \
        apart) with length and distinct members, turnout per fight, and per member: fights, \
        sessions attended, win rate, first and last fight, fights per hour and weekday. With \
        `intel.report.view` (`scope` `all`) also the pairs of members sharing the most fights \
        and the active members who never fought; otherwise (`scope` `self`) the member list \
        holds only the caller.",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Mass computed", body = ApiResponse<IntelMass>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn mass(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelMass>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let sees_everyone = user
        .has_permission(&perms, Permission::IntelReportView)
        .await;
    let window = Window::resolve(&params)?;
    let only_user = (!sees_everyone).then_some(user.user_id);
    Ok(Json(ApiResponse::new(
        build_mass(&db, &window, only_user).await?,
    )))
}

/// Our record against every enemy guild and alliance met over a period.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/rivals",
    tag = "intel",
    summary = "Our record against every rival",
    description = "Per enemy guild met in the period's fights: fights met and as main opponent, \
        our record, kills each way and the fame involved, their average players and item power, \
        last meeting. The same per enemy alliance, and fights per week against the five most \
        met guilds.",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Rivals computed", body = ApiResponse<IntelRivals>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn rivals(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelRivals>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let window = Window::resolve(&params)?;
    Ok(Json(ApiResponse::new(build_rivals(&db, &window).await?)))
}

/// Our kills and deaths over a period.
///
/// # Errors
///
/// Returns `403 Forbidden` without `intel.view`, or `400` for an unknown period.
#[utoipa::path(
    get,
    path = "/api/intel/killboard",
    tag = "intel",
    summary = "Our kills and deaths",
    description = "The stored kills of the period's fights from our side: totals, per day and \
        per UTC hour, our top killers (credited), last hits and deaths per player, the weapons \
        we kill with and die holding, item power gaps, victim roles, enemy healers killed, the \
        items we lose most and the richest kills and costliest deaths. Enemy player names in \
        the last two lists are null without `intel.opponents.view`.",
    security(("session_cookie" = ["intel.view"])),
    params(PeriodParams),
    responses(
        (status = 200, description = "Killboard computed", body = ApiResponse<IntelKillboard>),
        (status = 400, description = "Invalid period", body = ProblemDetails),
        (status = 403, description = "Forbidden - lacks intel.view", body = ProblemDetails)
    )
)]
pub async fn killboard(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<sea_orm::DatabaseConnection>,
    Query(params): Query<PeriodParams>,
) -> Result<Json<ApiResponse<IntelKillboard>>, AppError> {
    user.require(&perms, Permission::IntelView).await?;
    let show_enemy_names = user
        .has_permission(&perms, Permission::IntelOpponentsView)
        .await;
    let window = Window::resolve(&params)?;
    Ok(Json(ApiResponse::new(
        build_killboard(&db, &window, show_enemy_names).await?,
    )))
}
