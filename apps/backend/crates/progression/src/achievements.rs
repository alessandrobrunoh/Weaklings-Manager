//! Profile achievements: the catalog, manual grants and revokes, the automatic evaluator, and the
//! Discord announcement queue for rare unlocks.
//!
//! XP rules:
//! * The XP of an achievement is its catalog `xp_reward`; granting never chooses an amount.
//! * XP lands in the season current at unlock, under the unlock's `grant_key`.
//! * Revoking during that season writes a negative ledger row; after the season it changes no XP.
//! * The first evaluation of a definition is retroactive: what it unlocks pays no XP and is never
//!   announced. Final leaderboard titles never pay XP.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, FixedOffset, Utc};
use sea_orm::sea_query::{Alias, Expr, Func};
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, ConnectionTrait, DatabaseConnection,
    EntityTrait, FromQueryResult, PaginatorTrait, QueryFilter, QueryOrder, QuerySelect,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use backend_core::errors::AppError;
use backend_entities::achievements::{achievement_definition, user_achievement};
use backend_entities::albion::albion_link;
use backend_entities::battles_evidence::battle_player_stat;
use backend_entities::progression::{
    ProgressionAccountColumn, ProgressionAccountEntity, ProgressionSeasonColumn,
    ProgressionSeasonEntity, ProgressionSeasonModel, ProgressionXpLedgerColumn,
    ProgressionXpLedgerEntity,
};
use backend_entities::status::progression::XpSource;
use backend_entities::users::{Column as UserColumn, Entity as UserEntity};
use backend_identity::audit::service::AuditService;
use backend_identity::users::display_name;

use super::models::{AwardOutcome, AwardSpec};
use super::service::{ProgressionService, find_covering_season, guild_ranks, load_settings};

/// Share of active members below which an unlock counts as rare.
const RARE_SHARE: f64 = 0.10;

/// Every metric the evaluator knows, for validation and the admin editor.
pub const METRICS: [&str; 15] = [
    "season_kills",
    "season_fights",
    "season_vods",
    "season_peak_rank",
    "season_pass_complete",
    "season_final_rank",
    "lifetime_kills",
    "lifetime_kill_fame",
    "lifetime_battles",
    "lifetime_events_organized",
    "lifetime_splits_organized",
    "lifetime_certified_weapons",
    "lifetime_seasons",
    "membership_days",
    "lifetime_messages",
];

/// A catalog entry.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AchievementDefinitionView {
    pub id: i64,
    pub key: String,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub category: String,
    pub tier: Option<i32>,
    /// `seasonal` or `permanent`.
    pub scope: String,
    /// `auto` or `manual`.
    pub kind: String,
    pub metric: Option<String>,
    pub threshold: Option<i64>,
    pub xp_reward: i32,
    pub hidden: bool,
    pub repeatable: bool,
    pub announce: bool,
    pub archived_at: Option<String>,
    /// Members holding it (this season for seasonal ones).
    pub holders: i64,
    /// `holders` as a share of active members, in percent.
    pub rarity_percent: f64,
}

/// Body to create a definition.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateAchievementDefinitionRequest {
    pub key: String,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub category: String,
    pub tier: Option<i32>,
    pub scope: String,
    pub kind: String,
    pub metric: Option<String>,
    pub threshold: Option<i64>,
    pub xp_reward: i32,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub repeatable: bool,
    #[serde(default)]
    pub announce: bool,
}

/// Partial update of a definition. Key, scope, kind and metric are fixed once created.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateAchievementDefinitionRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub category: Option<String>,
    pub tier: Option<i32>,
    pub threshold: Option<i64>,
    pub xp_reward: Option<i32>,
    pub hidden: Option<bool>,
    pub repeatable: Option<bool>,
    pub announce: Option<bool>,
    /// `true` retires it (existing unlocks stay on profiles), `false` restores it.
    pub archived: Option<bool>,
}

/// One unlock on a profile.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct UserAchievementView {
    pub id: i64,
    pub definition_id: i64,
    pub key: String,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub category: String,
    pub tier: Option<i32>,
    pub scope: String,
    pub kind: String,
    pub season_id: Option<i64>,
    pub season_name: Option<String>,
    pub earned_at: String,
    /// `auto`, `manual`, `backfill` or `pass_reward`.
    pub source: String,
    pub reason: Option<String>,
    pub granted_by: Option<String>,
    pub xp_awarded: i64,
    pub rarity_percent: f64,
}

/// Progress toward the next tier of an automatic family.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AchievementProgressView {
    pub definition_id: i64,
    pub key: String,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub category: String,
    pub tier: Option<i32>,
    pub scope: String,
    pub current: i64,
    pub threshold: i64,
    /// Season XP the unlock pays.
    pub xp_reward: i32,
}

/// A member's achievements.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProfileAchievementsView {
    pub user_id: i64,
    pub earned: Vec<UserAchievementView>,
    /// The three rarest unlocks.
    pub showcase: Vec<UserAchievementView>,
    pub progress: Vec<AchievementProgressView>,
    /// Visible catalog size, for "12 / 48".
    pub catalog_size: i64,
}

/// Body to grant an achievement by hand.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct GrantAchievementRequest {
    pub user_id: i64,
    pub definition_id: i64,
    /// Required.
    pub reason: String,
}

/// Body to revoke an unlock.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RevokeAchievementRequest {
    /// Required.
    pub reason: String,
}

/// One rare unlock the bot still has to post.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AchievementAnnouncementView {
    pub id: i64,
    pub user_id: i64,
    pub discord_id: Option<String>,
    pub username: String,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub tier: Option<i32>,
    pub scope: String,
    pub rarity_percent: f64,
    pub xp_awarded: i64,
}

/// `GET /api/progression/achievements/announcements/pending`.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PendingAchievementAnnouncements {
    /// Where to post; `None` means nothing is posted (and the queue is left untouched).
    pub channel_id: Option<String>,
    pub items: Vec<AchievementAnnouncementView>,
}

/// Summary of one evaluator run.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct EvaluationSummary {
    pub unlocked: i64,
    pub backfilled: i64,
    pub xp_awarded: i64,
}

// ---------------------------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------------------------

/// The catalog with holders and rarity. Hidden definitions are left out unless `include_hidden`.
pub async fn list_definitions(
    db: &DatabaseConnection,
    include_hidden: bool,
    include_archived: bool,
) -> Result<Vec<AchievementDefinitionView>, AppError> {
    let mut query = achievement_definition::Entity::find()
        .order_by_asc(achievement_definition::Column::Category)
        .order_by_asc(achievement_definition::Column::Key);
    if !include_archived {
        query = query.filter(achievement_definition::Column::ArchivedAt.is_null());
    }
    if !include_hidden {
        query = query.filter(achievement_definition::Column::Hidden.eq(false));
    }
    let rows = query.all(db).await?;
    let stats = Rarity::load(db).await?;
    Ok(rows
        .iter()
        .map(|row| definition_view(row, &stats))
        .collect())
}

/// Adds a definition.
pub async fn create_definition(
    db: &DatabaseConnection,
    actor_user_id: i64,
    req: &CreateAchievementDefinitionRequest,
) -> Result<AchievementDefinitionView, AppError> {
    let key = req.key.trim().to_lowercase();
    if key.is_empty()
        || key.len() > 48
        || !key
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(AppError::Validation(
            "key must be 1-48 characters of a-z, 0-9 and _".into(),
        ));
    }
    if achievement_definition::Entity::find()
        .filter(achievement_definition::Column::Key.eq(key.clone()))
        .one(db)
        .await?
        .is_some()
    {
        return Err(AppError::Conflict(format!(
            "achievement {key} already exists"
        )));
    }
    let name = text(&req.name, "name", 60)?;
    let category = text(&req.category, "category", 24)?;
    if !matches!(req.scope.as_str(), "seasonal" | "permanent") {
        return Err(AppError::Validation(
            "scope must be seasonal or permanent".into(),
        ));
    }
    let (metric, threshold) = match req.kind.as_str() {
        "manual" => (None, None),
        "auto" => {
            let metric = req
                .metric
                .as_deref()
                .filter(|metric| METRICS.contains(metric))
                .ok_or_else(|| {
                    AppError::Validation("auto achievements need a known metric".into())
                })?;
            if metric.starts_with("season_") != (req.scope == "seasonal")
                && metric != "membership_days"
            {
                return Err(AppError::Validation(
                    "season_* metrics need the seasonal scope and lifetime ones the permanent scope"
                        .into(),
                ));
            }
            let threshold = req
                .threshold
                .filter(|value| *value >= 1)
                .ok_or_else(|| AppError::Validation("threshold must be at least 1".into()))?;
            (Some(metric.to_owned()), Some(threshold))
        }
        _ => return Err(AppError::Validation("kind must be auto or manual".into())),
    };
    validate_xp(req.xp_reward)?;
    let now: DateTime<FixedOffset> = Utc::now().into();
    let row = achievement_definition::ActiveModel {
        key: Set(key),
        name: Set(name),
        description: Set(optional(req.description.as_deref(), 280)),
        icon: Set(optional(req.icon.as_deref(), 40)),
        category: Set(category),
        tier: Set(req.tier),
        scope: Set(req.scope.clone()),
        kind: Set(req.kind.clone()),
        metric: Set(metric.clone()),
        threshold: Set(threshold),
        xp_reward: Set(if metric.as_deref() == Some("season_final_rank") {
            0
        } else {
            req.xp_reward
        }),
        hidden: Set(req.hidden),
        repeatable: Set(req.repeatable && req.kind == "manual"),
        announce: Set(req.announce),
        archived_at: Set(None),
        backfilled_at: Set(None),
        created_at: Set(now),
        updated_at: Set(now),
        updated_by_user_id: Set(Some(actor_user_id)),
        ..Default::default()
    }
    .insert(db)
    .await?;
    audit(
        db,
        "ACHIEVEMENT_DEFINITION_CREATE",
        "ACHIEVEMENT_DEFINITION",
        row.id,
        actor_user_id,
        serde_json::to_value(req).ok(),
    )
    .await;
    Ok(definition_view(&row, &Rarity::load(db).await?))
}

/// Edits or retires a definition.
pub async fn update_definition(
    db: &DatabaseConnection,
    actor_user_id: i64,
    id: i64,
    req: &UpdateAchievementDefinitionRequest,
) -> Result<AchievementDefinitionView, AppError> {
    let existing = achievement_definition::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("achievement {id} not found")))?;
    let mut active: achievement_definition::ActiveModel = existing.clone().into();
    if let Some(name) = &req.name {
        active.name = Set(text(name, "name", 60)?);
    }
    if let Some(description) = &req.description {
        active.description = Set(optional(Some(description), 280));
    }
    if let Some(icon) = &req.icon {
        active.icon = Set(optional(Some(icon), 40));
    }
    if let Some(category) = &req.category {
        active.category = Set(text(category, "category", 24)?);
    }
    if let Some(tier) = req.tier {
        active.tier = Set((tier > 0).then_some(tier));
    }
    if let Some(threshold) = req.threshold {
        if existing.kind != "auto" || threshold < 1 {
            return Err(AppError::Validation(
                "only automatic achievements have a threshold, and it must be at least 1".into(),
            ));
        }
        active.threshold = Set(Some(threshold));
    }
    if let Some(xp) = req.xp_reward {
        validate_xp(xp)?;
        if existing.metric.as_deref() == Some("season_final_rank") && xp != 0 {
            return Err(AppError::Validation(
                "final leaderboard titles never give XP".into(),
            ));
        }
        active.xp_reward = Set(xp);
    }
    if let Some(hidden) = req.hidden {
        active.hidden = Set(hidden);
    }
    if let Some(repeatable) = req.repeatable {
        if repeatable && existing.kind != "manual" {
            return Err(AppError::Validation(
                "only manual achievements can be repeatable".into(),
            ));
        }
        active.repeatable = Set(repeatable);
    }
    if let Some(announce) = req.announce {
        active.announce = Set(announce);
    }
    if let Some(archived) = req.archived {
        active.archived_at = Set(archived.then(|| Utc::now().into()));
    }
    active.updated_at = Set(Utc::now().into());
    active.updated_by_user_id = Set(Some(actor_user_id));
    let row = active.update(db).await?;
    audit(
        db,
        "ACHIEVEMENT_DEFINITION_UPDATE",
        "ACHIEVEMENT_DEFINITION",
        row.id,
        actor_user_id,
        serde_json::to_value(req).ok(),
    )
    .await;
    Ok(definition_view(&row, &Rarity::load(db).await?))
}

// ---------------------------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------------------------

/// A member's unlocks, showcase and progress toward the next tiers.
pub async fn profile(
    db: &DatabaseConnection,
    user_id: i64,
) -> Result<ProfileAchievementsView, AppError> {
    let definitions: HashMap<i64, achievement_definition::Model> =
        achievement_definition::Entity::find()
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.id, row))
            .collect();
    let rows = user_achievement::Entity::find()
        .filter(user_achievement::Column::UserId.eq(user_id))
        .filter(user_achievement::Column::RevokedAt.is_null())
        .order_by_desc(user_achievement::Column::EarnedAt)
        .all(db)
        .await?;
    let stats = Rarity::load(db).await?;
    let earned = unlock_views(db, &rows, &definitions, &stats).await?;
    let mut showcase = earned.clone();
    showcase.sort_by(|a, b| {
        a.rarity_percent
            .total_cmp(&b.rarity_percent)
            .then(b.earned_at.cmp(&a.earned_at))
    });
    showcase.truncate(3);

    let covering = find_covering_season(db, Utc::now().into()).await?;
    let earned_keys: HashSet<(i64, Option<i64>)> = rows
        .iter()
        .map(|row| (row.definition_id, row.season_id))
        .collect();
    let mut candidates: Vec<&achievement_definition::Model> = definitions
        .values()
        .filter(|def| {
            def.kind == "auto"
                && !def.hidden
                && def.archived_at.is_none()
                && def.metric.as_deref().is_some_and(|metric| {
                    !matches!(
                        metric,
                        "season_final_rank" | "season_peak_rank" | "season_pass_complete"
                    )
                })
        })
        .filter(|def| {
            let season = (def.scope == "seasonal")
                .then(|| covering.as_ref().map(|s| s.id))
                .flatten();
            if def.scope == "seasonal" && season.is_none() {
                return false;
            }
            !earned_keys.contains(&(def.id, season))
        })
        .collect();
    candidates.sort_by(|a, b| {
        (family(&a.key), a.threshold.unwrap_or(0)).cmp(&(family(&b.key), b.threshold.unwrap_or(0)))
    });
    let mut seen = HashSet::new();
    let next_tiers: Vec<&achievement_definition::Model> = candidates
        .into_iter()
        .filter(|def| seen.insert(family(&def.key).to_owned()))
        .collect();
    let mut progress = Vec::new();
    if !next_tiers.is_empty() {
        let metrics = MetricSource::new(db, covering.clone()).await?;
        for def in next_tiers {
            let metric = def.metric.as_deref().unwrap_or_default();
            let current = metrics.value(db, metric, user_id).await?;
            progress.push(AchievementProgressView {
                definition_id: def.id,
                key: def.key.clone(),
                name: def.name.clone(),
                description: def.description.clone(),
                icon: def.icon.clone(),
                category: def.category.clone(),
                tier: def.tier,
                scope: def.scope.clone(),
                current,
                threshold: def.threshold.unwrap_or(1),
                xp_reward: def.xp_reward,
            });
        }
    }
    let catalog_size = i64::try_from(
        definitions
            .values()
            .filter(|def| def.archived_at.is_none() && !def.hidden)
            .count(),
    )
    .unwrap_or(0);
    Ok(ProfileAchievementsView {
        user_id,
        earned,
        showcase,
        progress,
        catalog_size,
    })
}

// ---------------------------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------------------------

/// Grants an achievement by hand. Officers cannot grant to themselves; the XP is the catalog's.
pub async fn grant(
    db: &DatabaseConnection,
    actor_user_id: i64,
    req: &GrantAchievementRequest,
) -> Result<UserAchievementView, AppError> {
    if req.user_id == actor_user_id {
        return Err(AppError::Forbidden(
            "you cannot grant an achievement to yourself".into(),
        ));
    }
    let reason = text(&req.reason, "reason", 280)?;
    UserEntity::find_by_id(req.user_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("user {} not found", req.user_id)))?;
    let def = achievement_definition::Entity::find_by_id(req.definition_id)
        .one(db)
        .await?
        .ok_or_else(|| {
            AppError::NotFound(format!("achievement {} not found", req.definition_id))
        })?;
    if def.archived_at.is_some() {
        return Err(AppError::Validation("this achievement is retired".into()));
    }
    if def.metric.as_deref() == Some("season_final_rank") {
        return Err(AppError::Validation(
            "final leaderboard titles are assigned when a season ends".into(),
        ));
    }
    let row = unlock(
        db,
        &def,
        req.user_id,
        None,
        Unlock {
            source: "manual",
            reason: Some(reason.clone()),
            granted_by: Some(actor_user_id),
            pays_xp: true,
            may_announce: true,
        },
    )
    .await?;
    audit(
        db,
        "ACHIEVEMENT_GRANT",
        "USER_ACHIEVEMENT",
        row.id,
        actor_user_id,
        Some(serde_json::json!({
            "target_user_id": req.user_id,
            "definition_id": def.id,
            "key": def.key,
            "reason": reason,
            "xp_awarded": row.xp_awarded,
        })),
    )
    .await;
    let stats = Rarity::load(db).await?;
    let definitions = HashMap::from([(def.id, def)]);
    Ok(unlock_views(db, &[row], &definitions, &stats)
        .await?
        .remove(0))
}

/// Grants a manual achievement as a Guild Pass reward. Skips when already held.
pub async fn grant_from_system(
    db: &DatabaseConnection,
    user_id: i64,
    definition_id: i64,
    source: &str,
    reason: &str,
) -> Result<(), AppError> {
    let Some(def) = achievement_definition::Entity::find_by_id(definition_id)
        .one(db)
        .await?
    else {
        return Ok(());
    };
    match unlock(
        db,
        &def,
        user_id,
        None,
        Unlock {
            source,
            reason: Some(reason.to_owned()),
            granted_by: None,
            pays_xp: true,
            may_announce: true,
        },
    )
    .await
    {
        Ok(_) | Err(AppError::Conflict(_)) => Ok(()),
        Err(error) => Err(error),
    }
}

/// Revokes an unlock. Automatic ones are blocked so the evaluator never grants them again.
pub async fn revoke(
    db: &DatabaseConnection,
    actor_user_id: i64,
    id: i64,
    req: &RevokeAchievementRequest,
) -> Result<(), AppError> {
    let reason = text(&req.reason, "reason", 280)?;
    let row = user_achievement::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("achievement unlock {id} not found")))?;
    if row.revoked_at.is_some() {
        return Err(AppError::Validation(
            "this unlock was already revoked".into(),
        ));
    }
    if row.user_id == actor_user_id {
        return Err(AppError::Forbidden(
            "you cannot revoke your own achievements".into(),
        ));
    }
    let def = achievement_definition::Entity::find_by_id(row.definition_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::Internal("achievement definition missing".into()))?;

    let mut reversed = 0;
    if row.xp_awarded > 0
        && let Some(award) = ProgressionXpLedgerEntity::find()
            .filter(ProgressionXpLedgerColumn::IdempotencyKey.eq(row.grant_key.clone()))
            .filter(ProgressionXpLedgerColumn::Source.eq(XpSource::Achievement.as_str()))
            .one(db)
            .await?
    {
        reversed = ProgressionService::new()
            .reverse_xp(
                db,
                row.user_id,
                award.season_id,
                row.xp_awarded,
                XpSource::Achievement,
                format!("{}:revoke", row.grant_key),
                Some(actor_user_id),
            )
            .await?;
    }
    let mut active: user_achievement::ActiveModel = row.clone().into();
    active.revoked_at = Set(Some(Utc::now().into()));
    active.revoked_by_user_id = Set(Some(actor_user_id));
    active.revoke_reason = Set(Some(reason.clone()));
    active.blocked = Set(def.kind == "auto");
    active.xp_awarded = Set(row.xp_awarded - reversed);
    if row.announce_state == "pending" {
        active.announce_state = Set("none".into());
    }
    active.update(db).await?;
    audit(
        db,
        "ACHIEVEMENT_REVOKE",
        "USER_ACHIEVEMENT",
        id,
        actor_user_id,
        Some(serde_json::json!({
            "target_user_id": row.user_id,
            "key": def.key,
            "reason": reason,
            "xp_reversed": reversed,
        })),
    )
    .await;
    Ok(())
}

struct Unlock<'a> {
    source: &'a str,
    reason: Option<String>,
    granted_by: Option<i64>,
    pays_xp: bool,
    may_announce: bool,
}

/// Records one unlock and pays its XP. `season` overrides the covering season (final ranks).
async fn unlock(
    db: &DatabaseConnection,
    def: &achievement_definition::Model,
    user_id: i64,
    season: Option<i64>,
    how: Unlock<'_>,
) -> Result<user_achievement::Model, AppError> {
    let now: DateTime<FixedOffset> = Utc::now().into();
    let season_id = if def.scope == "seasonal" {
        match season {
            Some(id) => Some(id),
            None => Some(
                find_covering_season(db, now)
                    .await?
                    .ok_or_else(|| {
                        AppError::Validation("seasonal achievements need an active season".into())
                    })?
                    .id,
            ),
        }
    } else {
        None
    };
    let grant_key = if def.repeatable {
        format!("achievement:{}:{}", def.id, Uuid::new_v4())
    } else {
        match season_id {
            Some(season) => format!("achievement:{}:{season}:{user_id}", def.id),
            None => format!("achievement:{}:{user_id}", def.id),
        }
    };
    if let Some(existing) = user_achievement::Entity::find()
        .filter(user_achievement::Column::GrantKey.eq(grant_key.clone()))
        .one(db)
        .await?
    {
        if existing.revoked_at.is_none() || existing.blocked && how.source != "manual" {
            return Err(AppError::Conflict(
                "the member already has this achievement".into(),
            ));
        }
        // A manual re-grant restores the unlock without paying its XP a second time.
        let mut active: user_achievement::ActiveModel = existing.into();
        active.revoked_at = Set(None);
        active.revoked_by_user_id = Set(None);
        active.revoke_reason = Set(None);
        active.blocked = Set(false);
        active.reason = Set(how.reason);
        active.granted_by_user_id = Set(how.granted_by);
        return Ok(active.update(db).await?);
    }

    let row = user_achievement::ActiveModel {
        user_id: Set(user_id),
        definition_id: Set(def.id),
        season_id: Set(season_id),
        earned_at: Set(now),
        source: Set(how.source.to_owned()),
        granted_by_user_id: Set(how.granted_by),
        reason: Set(how.reason),
        grant_key: Set(grant_key.clone()),
        xp_awarded: Set(0),
        blocked: Set(false),
        announce_state: Set("none".into()),
        created_at: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await?;

    let mut xp_awarded = 0;
    if how.pays_xp && def.xp_reward > 0 {
        let outcome = Box::pin(ProgressionService::new().award(
            db,
            AwardSpec {
                user_id,
                source: XpSource::Achievement,
                base_amount: Some(i64::from(def.xp_reward)),
                idempotency_key: grant_key,
                actor_user_id: how.granted_by,
            },
        ))
        .await?;
        if let AwardOutcome::Applied { applied, .. } = outcome {
            xp_awarded = applied;
        }
    }
    let announce = how.may_announce && is_rare(db, def, season_id).await?;
    if xp_awarded == 0 && !announce {
        return Ok(row);
    }
    let mut active: user_achievement::ActiveModel = row.into();
    active.xp_awarded = Set(xp_awarded);
    if announce {
        active.announce_state = Set("pending".into());
    }
    Ok(active.update(db).await?)
}

async fn is_rare(
    db: &DatabaseConnection,
    def: &achievement_definition::Model,
    season_id: Option<i64>,
) -> Result<bool, AppError> {
    if def.announce {
        return Ok(true);
    }
    let active = active_member_count(db).await?;
    if active == 0 {
        return Ok(false);
    }
    let mut holders = user_achievement::Entity::find()
        .filter(user_achievement::Column::DefinitionId.eq(def.id))
        .filter(user_achievement::Column::RevokedAt.is_null());
    if let Some(season) = season_id {
        holders = holders.filter(user_achievement::Column::SeasonId.eq(season));
    }
    let holders = holders.count(db).await?;
    #[allow(clippy::cast_precision_loss)]
    let share = holders as f64 / active as f64;
    Ok(share < RARE_SHARE)
}

// ---------------------------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------------------------

/// Grants every automatic achievement whose metric reached its threshold. Idempotent through the
/// grant keys; run by the worker and on demand by admins.
pub async fn evaluate(db: &DatabaseConnection) -> Result<EvaluationSummary, AppError> {
    let definitions = achievement_definition::Entity::find()
        .filter(achievement_definition::Column::Kind.eq("auto"))
        .filter(achievement_definition::Column::ArchivedAt.is_null())
        .all(db)
        .await?;
    let mut summary = EvaluationSummary::default();
    if definitions.is_empty() {
        return Ok(summary);
    }
    let now: DateTime<FixedOffset> = Utc::now().into();
    let covering = find_covering_season(db, now).await?;
    let metrics = MetricSource::new(db, covering.clone()).await?;
    let existing: HashSet<String> = user_achievement::Entity::find()
        .all(db)
        .await?
        .into_iter()
        .map(|row| row.grant_key)
        .collect();

    for def in &definitions {
        let Some(metric) = def.metric.as_deref() else {
            continue;
        };
        let threshold = def.threshold.unwrap_or(1);
        let backfill = def.backfilled_at.is_none();
        let candidates: Vec<(i64, Option<i64>)> = if metric == "season_final_rank" {
            final_rank_candidates(db, threshold, now).await?
        } else if def.scope == "seasonal" {
            let Some(season) = &covering else {
                continue;
            };
            metrics
                .all(db, metric)
                .await?
                .into_iter()
                .filter(|(_, value)| *value >= threshold)
                .map(|(user, _)| (user, Some(season.id)))
                .collect()
        } else {
            metrics
                .all(db, metric)
                .await?
                .into_iter()
                .filter(|(_, value)| *value >= threshold)
                .map(|(user, _)| (user, None))
                .collect()
        };
        for (user_id, season_id) in candidates {
            if !metrics.active_users.contains(&user_id) {
                continue;
            }
            let key = match season_id {
                Some(season) => format!("achievement:{}:{season}:{user_id}", def.id),
                None => format!("achievement:{}:{user_id}", def.id),
            };
            if existing.contains(&key) {
                continue;
            }
            let result = unlock(
                db,
                def,
                user_id,
                season_id,
                Unlock {
                    source: if backfill { "backfill" } else { "auto" },
                    reason: None,
                    granted_by: None,
                    pays_xp: !backfill && metric != "season_final_rank",
                    may_announce: !backfill,
                },
            )
            .await;
            match result {
                Ok(row) => {
                    if backfill {
                        summary.backfilled += 1;
                    } else {
                        summary.unlocked += 1;
                        summary.xp_awarded += row.xp_awarded;
                    }
                }
                Err(AppError::Conflict(_)) => {}
                Err(error) => return Err(error),
            }
        }
        if backfill {
            let mut active: achievement_definition::ActiveModel = def.clone().into();
            active.backfilled_at = Set(Some(now));
            active.update(db).await?;
        }
    }
    Ok(summary)
}

/// `(user, season)` pairs that finished an ended season within `worst_rank`.
async fn final_rank_candidates(
    db: &DatabaseConnection,
    worst_rank: i64,
    now: DateTime<FixedOffset>,
) -> Result<Vec<(i64, Option<i64>)>, AppError> {
    let seasons = ProgressionSeasonEntity::find()
        .filter(ProgressionSeasonColumn::EndsAt.lte(now))
        .all(db)
        .await?;
    let settings = super::service::load_settings(db).await?;
    let exempt = super::exempt::exempt_user_ids(db, &settings).await?;
    let mut out = Vec::new();
    for season in seasons {
        let top = ProgressionAccountEntity::find()
            .filter(ProgressionAccountColumn::SeasonId.eq(season.id))
            .filter(ProgressionAccountColumn::UserId.is_not_in(exempt.iter().copied()))
            .filter(ProgressionAccountColumn::Xp.gt(0))
            .order_by_desc(ProgressionAccountColumn::Xp)
            .order_by_asc(ProgressionAccountColumn::UserId)
            .limit(u64::try_from(worst_rank).unwrap_or(0))
            .all(db)
            .await?;
        out.extend(top.into_iter().map(|row| (row.user_id, Some(season.id))));
    }
    Ok(out)
}

#[derive(Debug, FromQueryResult)]
struct PlayerTotals {
    player_id: Option<String>,
    player_name: String,
    kills: i64,
    kill_fame: i64,
    battles: i64,
}

/// Computes metric values on demand and caches them for one evaluator run.
struct MetricSource {
    season: Option<ProgressionSeasonModel>,
    active_users: HashSet<i64>,
    /// `users.created_at` of active members.
    joined: HashMap<i64, DateTime<FixedOffset>>,
    /// Albion player id / lowercase name → user id.
    by_player_id: HashMap<String, i64>,
    by_player_name: HashMap<String, i64>,
    cache: std::sync::Mutex<HashMap<String, HashMap<i64, i64>>>,
}

impl MetricSource {
    async fn new(
        db: &DatabaseConnection,
        season: Option<ProgressionSeasonModel>,
    ) -> Result<Self, AppError> {
        let users = UserEntity::find()
            .filter(UserColumn::Active.eq(true))
            .all(db)
            .await?;
        let users: Vec<_> = users
            .into_iter()
            .filter(|user| user.blocked_at.is_none())
            .collect();
        let by_discord: HashMap<String, i64> = users
            .iter()
            .filter_map(|user| user.discord_id.clone().map(|id| (id, user.id)))
            .collect();
        let links = albion_link::Entity::find().all(db).await?;
        let mut by_player_id = HashMap::new();
        let mut by_player_name = HashMap::new();
        for link in links {
            if let Some(user) = by_discord.get(&link.discord_id) {
                by_player_id.insert(link.albion_player_id.clone(), *user);
                by_player_name.insert(link.albion_player_name.to_lowercase(), *user);
            }
        }
        Ok(Self {
            season,
            active_users: users.iter().map(|user| user.id).collect(),
            joined: users
                .iter()
                .map(|user| (user.id, user.created_at))
                .collect(),
            by_player_id,
            by_player_name,
            cache: std::sync::Mutex::new(HashMap::new()),
        })
    }

    async fn value(
        &self,
        db: &DatabaseConnection,
        metric: &str,
        user_id: i64,
    ) -> Result<i64, AppError> {
        Ok(self
            .all(db, metric)
            .await?
            .get(&user_id)
            .copied()
            .unwrap_or(0))
    }

    async fn all(
        &self,
        db: &DatabaseConnection,
        metric: &str,
    ) -> Result<HashMap<i64, i64>, AppError> {
        let cached = self
            .cache
            .lock()
            .ok()
            .and_then(|cache| cache.get(metric).cloned());
        if let Some(values) = cached {
            return Ok(values);
        }
        let values = self.compute(db, metric).await?;
        if let Ok(mut cache) = self.cache.lock() {
            cache.insert(metric.to_owned(), values.clone());
        }
        Ok(values)
    }

    async fn compute(
        &self,
        db: &DatabaseConnection,
        metric: &str,
    ) -> Result<HashMap<i64, i64>, AppError> {
        let season = self.season.as_ref();
        Ok(match metric {
            "season_kills" => match season {
                Some(season) => self.battle_totals(db, Some(season)).await?.0,
                None => HashMap::new(),
            },
            "lifetime_kills" => self.battle_totals(db, None).await?.0,
            "lifetime_kill_fame" => self.battle_totals(db, None).await?.1,
            "lifetime_battles" => self.battle_totals(db, None).await?.2,
            "season_fights" => match season {
                Some(season) => {
                    ledger_counts(db, XpSource::FightAttendance, Some(season.id)).await?
                }
                None => HashMap::new(),
            },
            "season_vods" => match season {
                Some(season) => ledger_counts(db, XpSource::Vod, Some(season.id)).await?,
                None => HashMap::new(),
            },
            "lifetime_messages" => ledger_counts(db, XpSource::Message, None).await?,
            "season_peak_rank" | "season_pass_complete" => match season {
                Some(season) => self.level_targets(db, season, metric).await?,
                None => HashMap::new(),
            },
            "lifetime_events_organized" => {
                let rows = backend_entities::events::event::Entity::find()
                    .filter(backend_entities::events::event::Column::StoppedAt.is_not_null())
                    .filter(backend_entities::events::event::Column::Status.ne("cancelled"))
                    .all(db)
                    .await?;
                count_by(rows.iter().map(|row| row.created_by))
            }
            "lifetime_splits_organized" => {
                let rows = backend_entities::splits::split::Entity::find()
                    .filter(backend_entities::splits::split::Column::Status.eq("completed"))
                    .all(db)
                    .await?;
                count_by(rows.iter().map(|row| row.created_by))
            }
            "lifetime_certified_weapons" => {
                #[derive(Debug, FromQueryResult)]
                struct Row {
                    user_id: i64,
                }
                let rows = Row::find_by_statement(sea_orm::Statement::from_string(
                    db.get_database_backend(),
                    "SELECT user_id FROM user_weapons WHERE certified = TRUE",
                ))
                .all(db)
                .await?;
                count_by(rows.iter().map(|row| row.user_id))
            }
            "lifetime_seasons" => {
                let rows = ProgressionAccountEntity::find()
                    .filter(ProgressionAccountColumn::Xp.gt(0))
                    .all(db)
                    .await?;
                count_by(rows.iter().map(|row| row.user_id))
            }
            "membership_days" => {
                let now = Utc::now();
                self.joined
                    .iter()
                    .map(|(user, joined)| (*user, (now - joined.with_timezone(&Utc)).num_days()))
                    .collect()
            }
            _ => HashMap::new(),
        })
    }

    /// `(kills, kill fame, battles)` per member from friendly battle stats.
    async fn battle_totals(
        &self,
        db: &DatabaseConnection,
        season: Option<&ProgressionSeasonModel>,
    ) -> Result<(HashMap<i64, i64>, HashMap<i64, i64>, HashMap<i64, i64>), AppError> {
        use battle_player_stat::Column;
        let bigint = || Alias::new("BIGINT");
        let mut query = battle_player_stat::Entity::find()
            .select_only()
            .column(Column::PlayerId)
            .column(Column::PlayerName)
            .column_as(
                Expr::expr(Func::sum(Expr::col(Column::Kills))).cast_as(bigint()),
                "kills",
            )
            .column_as(
                Expr::expr(Func::sum(Expr::col(Column::KillFame))).cast_as(bigint()),
                "kill_fame",
            )
            .column_as(
                Expr::expr(Func::count_distinct(Expr::col(Column::BattleId))).cast_as(bigint()),
                "battles",
            )
            .filter(Column::IsFriendly.eq(true))
            .group_by(Column::PlayerId)
            .group_by(Column::PlayerName);
        if let Some(season) = season {
            query = query
                .filter(Column::CreatedAt.gte(season.starts_at))
                .filter(Column::CreatedAt.lt(season.ends_at));
        }
        let rows = query.into_model::<PlayerTotals>().all(db).await?;
        let mut kills = HashMap::new();
        let mut fame = HashMap::new();
        let mut battles = HashMap::new();
        for row in rows {
            let user = row
                .player_id
                .as_deref()
                .and_then(|id| self.by_player_id.get(id))
                .or_else(|| self.by_player_name.get(&row.player_name.to_lowercase()));
            let Some(user) = user.copied() else {
                continue;
            };
            *kills.entry(user).or_insert(0) += row.kills;
            *fame.entry(user).or_insert(0) += row.kill_fame;
            *battles.entry(user).or_insert(0) += row.battles;
        }
        Ok((kills, fame, battles))
    }

    /// `1` for members whose level reaches the top guild rank or the last Pass reward.
    async fn level_targets(
        &self,
        db: &DatabaseConnection,
        season: &ProgressionSeasonModel,
        metric: &str,
    ) -> Result<HashMap<i64, i64>, AppError> {
        let target = if metric == "season_peak_rank" {
            let settings = load_settings(db).await?;
            guild_ranks(&settings).last().map(|rank| rank.min_level)
        } else {
            super::pass::top_reward_level(db, season.id).await?
        };
        let Some(target) = target.filter(|level| *level > 1) else {
            return Ok(HashMap::new());
        };
        Ok(ProgressionAccountEntity::find()
            .filter(ProgressionAccountColumn::SeasonId.eq(season.id))
            .filter(ProgressionAccountColumn::Level.gte(target))
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.user_id, 1))
            .collect())
    }
}

async fn ledger_counts(
    db: &DatabaseConnection,
    source: XpSource,
    season_id: Option<i64>,
) -> Result<HashMap<i64, i64>, AppError> {
    #[derive(Debug, FromQueryResult)]
    struct Row {
        user_id: i64,
        actions: i64,
    }
    let mut query = ProgressionXpLedgerEntity::find()
        .select_only()
        .column(ProgressionXpLedgerColumn::UserId)
        .column_as(
            Expr::expr(Func::count(Expr::col(ProgressionXpLedgerColumn::Id)))
                .cast_as(Alias::new("BIGINT")),
            "actions",
        )
        .filter(ProgressionXpLedgerColumn::Source.eq(source.as_str()))
        .group_by(ProgressionXpLedgerColumn::UserId);
    if let Some(season) = season_id {
        query = query.filter(ProgressionXpLedgerColumn::SeasonId.eq(season));
    }
    Ok(query
        .into_model::<Row>()
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.user_id, row.actions))
        .collect())
}

fn count_by(ids: impl Iterator<Item = i64>) -> HashMap<i64, i64> {
    let mut out = HashMap::new();
    for id in ids {
        *out.entry(id).or_insert(0) += 1;
    }
    out
}

/// `slayer_2` → `slayer`; keys without a numeric suffix are their own family.
fn family(key: &str) -> &str {
    match key.rsplit_once('_') {
        Some((head, tail)) if tail.chars().all(|c| c.is_ascii_digit()) => head,
        _ => key,
    }
}

// ---------------------------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------------------------

/// Rare unlocks waiting for the bot, oldest first.
pub async fn pending_announcements(
    db: &DatabaseConnection,
) -> Result<PendingAchievementAnnouncements, AppError> {
    let channel_id = load_settings(db).await?.discord_achievements_channel_id;
    if channel_id.is_none() {
        return Ok(PendingAchievementAnnouncements {
            channel_id,
            items: Vec::new(),
        });
    }
    let rows = user_achievement::Entity::find()
        .filter(user_achievement::Column::AnnounceState.eq("pending"))
        .filter(user_achievement::Column::RevokedAt.is_null())
        .order_by_asc(user_achievement::Column::Id)
        .limit(25)
        .all(db)
        .await?;
    let definitions: HashMap<i64, achievement_definition::Model> =
        achievement_definition::Entity::find()
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.id, row))
            .collect();
    let user_ids: Vec<i64> = rows.iter().map(|row| row.user_id).collect();
    let names = display_name::resolve_by_ids(db, &user_ids).await?;
    let discord: HashMap<i64, Option<String>> = UserEntity::find()
        .filter(UserColumn::Id.is_in(user_ids))
        .all(db)
        .await?
        .into_iter()
        .map(|user| (user.id, user.discord_id))
        .collect();
    let stats = Rarity::load(db).await?;
    let items = rows
        .iter()
        .filter_map(|row| {
            let def = definitions.get(&row.definition_id)?;
            Some(AchievementAnnouncementView {
                id: row.id,
                user_id: row.user_id,
                discord_id: discord.get(&row.user_id).cloned().flatten(),
                username: names
                    .get(&row.user_id)
                    .cloned()
                    .unwrap_or_else(|| "Unknown".into()),
                name: def.name.clone(),
                description: def.description.clone(),
                icon: def.icon.clone(),
                tier: def.tier,
                scope: def.scope.clone(),
                rarity_percent: stats.percent(def),
                xp_awarded: row.xp_awarded,
            })
        })
        .collect();
    Ok(PendingAchievementAnnouncements { channel_id, items })
}

/// Marks an announcement posted. Returns `false` when it was not pending.
pub async fn ack_announcement(db: &DatabaseConnection, id: i64) -> Result<bool, AppError> {
    let result = user_achievement::Entity::update_many()
        .col_expr(
            user_achievement::Column::AnnounceState,
            Expr::value("announced"),
        )
        .filter(user_achievement::Column::Id.eq(id))
        .filter(user_achievement::Column::AnnounceState.eq("pending"))
        .exec(db)
        .await?;
    Ok(result.rows_affected == 1)
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/// Holders per definition (current season for seasonal ones) and the active member count.
struct Rarity {
    holders: HashMap<i64, i64>,
    active_members: i64,
}

impl Rarity {
    async fn load(db: &DatabaseConnection) -> Result<Self, AppError> {
        let covering = find_covering_season(db, Utc::now().into()).await?;
        let definitions: HashMap<i64, String> = achievement_definition::Entity::find()
            .all(db)
            .await?
            .into_iter()
            .map(|row| (row.id, row.scope))
            .collect();
        let mut holders: HashMap<i64, HashSet<i64>> = HashMap::new();
        for row in user_achievement::Entity::find()
            .filter(user_achievement::Column::RevokedAt.is_null())
            .all(db)
            .await?
        {
            let seasonal =
                definitions.get(&row.definition_id).map(String::as_str) == Some("seasonal");
            if seasonal && row.season_id != covering.as_ref().map(|season| season.id) {
                continue;
            }
            holders
                .entry(row.definition_id)
                .or_default()
                .insert(row.user_id);
        }
        Ok(Self {
            holders: holders
                .into_iter()
                .map(|(id, users)| (id, i64::try_from(users.len()).unwrap_or(0)))
                .collect(),
            active_members: active_member_count(db).await?,
        })
    }

    fn holders(&self, def: &achievement_definition::Model) -> i64 {
        self.holders.get(&def.id).copied().unwrap_or(0)
    }

    fn percent(&self, def: &achievement_definition::Model) -> f64 {
        if self.active_members == 0 {
            return 0.0;
        }
        #[allow(clippy::cast_precision_loss)]
        let share = self.holders(def) as f64 / self.active_members as f64 * 100.0;
        (share * 10.0).round() / 10.0
    }
}

async fn active_member_count(db: &DatabaseConnection) -> Result<i64, AppError> {
    let count = UserEntity::find()
        .filter(UserColumn::Active.eq(true))
        .filter(UserColumn::BlockedAt.is_null())
        .count(db)
        .await?;
    Ok(i64::try_from(count).unwrap_or(i64::MAX))
}

fn definition_view(
    row: &achievement_definition::Model,
    stats: &Rarity,
) -> AchievementDefinitionView {
    AchievementDefinitionView {
        id: row.id,
        key: row.key.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        icon: row.icon.clone(),
        category: row.category.clone(),
        tier: row.tier,
        scope: row.scope.clone(),
        kind: row.kind.clone(),
        metric: row.metric.clone(),
        threshold: row.threshold,
        xp_reward: row.xp_reward,
        hidden: row.hidden,
        repeatable: row.repeatable,
        announce: row.announce,
        archived_at: row.archived_at.map(|at| at.to_rfc3339()),
        holders: stats.holders(row),
        rarity_percent: stats.percent(row),
    }
}

async fn unlock_views(
    db: &DatabaseConnection,
    rows: &[user_achievement::Model],
    definitions: &HashMap<i64, achievement_definition::Model>,
    stats: &Rarity,
) -> Result<Vec<UserAchievementView>, AppError> {
    let granters: Vec<i64> = rows
        .iter()
        .filter_map(|row| row.granted_by_user_id)
        .collect();
    let names = display_name::resolve_by_ids(db, &granters).await?;
    let season_ids: Vec<i64> = rows.iter().filter_map(|row| row.season_id).collect();
    let seasons: HashMap<i64, String> = if season_ids.is_empty() {
        HashMap::new()
    } else {
        ProgressionSeasonEntity::find()
            .filter(ProgressionSeasonColumn::Id.is_in(season_ids))
            .all(db)
            .await?
            .into_iter()
            .map(|season| (season.id, season.name))
            .collect()
    };
    Ok(rows
        .iter()
        .filter_map(|row| {
            let def = definitions.get(&row.definition_id)?;
            Some(UserAchievementView {
                id: row.id,
                definition_id: def.id,
                key: def.key.clone(),
                name: def.name.clone(),
                description: def.description.clone(),
                icon: def.icon.clone(),
                category: def.category.clone(),
                tier: def.tier,
                scope: def.scope.clone(),
                kind: def.kind.clone(),
                season_id: row.season_id,
                season_name: row.season_id.and_then(|id| seasons.get(&id).cloned()),
                earned_at: row.earned_at.to_rfc3339(),
                source: row.source.clone(),
                reason: row.reason.clone(),
                granted_by: row
                    .granted_by_user_id
                    .and_then(|id| names.get(&id).cloned()),
                xp_awarded: row.xp_awarded,
                rarity_percent: stats.percent(def),
            })
        })
        .collect())
}

fn validate_xp(xp: i32) -> Result<(), AppError> {
    if !(0..=10_000).contains(&xp) {
        return Err(AppError::Validation(
            "xp_reward must be between 0 and 10000".into(),
        ));
    }
    Ok(())
}

fn text(value: &str, field: &str, max: usize) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{field} must be 1-{max} characters"
        )));
    }
    Ok(trimmed.to_owned())
}

fn optional(value: Option<&str>, max: usize) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(max).collect())
}

async fn audit(
    db: &DatabaseConnection,
    action: &str,
    entity_type: &str,
    entity_id: i64,
    actor_user_id: i64,
    details: Option<serde_json::Value>,
) {
    let _ = AuditService::log(
        db,
        action,
        Some(entity_type),
        Some(entity_id),
        Some(actor_user_id),
        details,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_entities::progression::{
        ProgressionAccountActiveModel, ProgressionSeasonActiveModel, ProgressionXpLedgerActiveModel,
    };
    use chrono::Duration;
    use sea_orm::prelude::Decimal;

    async fn insert_user(db: &DatabaseConnection, name: &str) -> i64 {
        backend_entities::users::ActiveModel {
            username: Set(name.into()),
            email: Set(format!("{name}@example.test")),
            role: Set("User".into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap()
        .id
    }

    async fn insert_season(db: &DatabaseConnection, start_days: i64, end_days: i64) -> i64 {
        let now = Utc::now();
        ProgressionSeasonActiveModel {
            name: Set("S".into()),
            starts_at: Set((now + Duration::days(start_days)).into()),
            ends_at: Set((now + Duration::days(end_days)).into()),
            is_active: Set(end_days > 0),
            updated_at: Set(now.into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap()
        .id
    }

    async fn definition(db: &DatabaseConnection, key: &str) -> achievement_definition::Model {
        achievement_definition::Entity::find()
            .filter(achievement_definition::Column::Key.eq(key))
            .one(db)
            .await
            .unwrap()
            .unwrap()
    }

    async fn season_xp(db: &DatabaseConnection, user: i64) -> i64 {
        ProgressionAccountEntity::find()
            .filter(ProgressionAccountColumn::UserId.eq(user))
            .one(db)
            .await
            .unwrap()
            .map_or(0, |row| row.xp)
    }

    async fn ledger(db: &DatabaseConnection, user: i64, season: i64, source: &str, key: &str) {
        ProgressionXpLedgerActiveModel {
            user_id: Set(user),
            season_id: Set(season),
            source: Set(source.into()),
            base_amount: Set(1),
            applied_amount: Set(1),
            multiplier_at_time: Set(Decimal::ONE),
            idempotency_key: Set(key.into()),
            created_at: Set(Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn manual_grant_pays_catalog_xp_and_revoke_takes_it_back() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        insert_season(&db, -5, 20).await;
        let castle = definition(&db, "castle_taker").await;

        let request = GrantAchievementRequest {
            user_id: member,
            definition_id: castle.id,
            reason: "took the castle".into(),
        };
        let own = grant(
            &db,
            member,
            &GrantAchievementRequest {
                user_id: member,
                ..request.clone()
            },
        )
        .await;
        assert!(matches!(own, Err(AppError::Forbidden(_))));
        let unlocked = grant(&db, officer, &request).await.unwrap();
        assert_eq!(unlocked.xp_awarded, 100);
        assert_eq!(season_xp(&db, member).await, 100);
        assert!(matches!(
            grant(&db, officer, &request).await,
            Err(AppError::Conflict(_))
        ));

        let pending = pending_announcements(&db).await.unwrap();
        assert!(
            pending.items.is_empty(),
            "no channel configured, nothing to post"
        );

        revoke(
            &db,
            officer,
            unlocked.id,
            &RevokeAchievementRequest {
                reason: "mistake".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(season_xp(&db, member).await, 0);
        let regranted = grant(&db, officer, &request).await.unwrap();
        assert_eq!(
            season_xp(&db, member).await,
            0,
            "a re-grant never pays twice"
        );
        assert_eq!(regranted.id, unlocked.id);
    }

    #[tokio::test]
    async fn repeatable_grants_get_their_own_keys() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        insert_season(&db, -5, 20).await;
        let mvp = definition(&db, "mvp_of_the_week").await;
        let request = GrantAchievementRequest {
            user_id: member,
            definition_id: mvp.id,
            reason: "week 1".into(),
        };
        grant(&db, officer, &request).await.unwrap();
        grant(&db, officer, &request).await.unwrap();
        assert_eq!(season_xp(&db, member).await, 200);
        assert_eq!(profile(&db, member).await.unwrap().earned.len(), 2);
    }

    #[tokio::test]
    async fn first_evaluation_backfills_without_xp_and_later_ones_pay() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let early = insert_user(&db, "early").await;
        let late = insert_user(&db, "late").await;
        let season = insert_season(&db, -5, 20).await;
        for index in 0..10 {
            ledger(&db, early, season, "fight_attendance", &format!("e{index}")).await;
        }
        let summary = evaluate(&db).await.unwrap();
        assert!(summary.backfilled >= 1);
        assert_eq!(summary.xp_awarded, 0);
        let earned = profile(&db, early).await.unwrap().earned;
        assert!(
            earned
                .iter()
                .any(|a| a.key == "season_regular_1" && a.source == "backfill")
        );

        for index in 0..10 {
            ledger(&db, late, season, "fight_attendance", &format!("l{index}")).await;
        }
        let summary = evaluate(&db).await.unwrap();
        // Other families (e.g. Seasoned I) may unlock for the late member too.
        assert!(summary.unlocked >= 1);
        let regular = profile(&db, late)
            .await
            .unwrap()
            .earned
            .into_iter()
            .find(|a| a.key == "season_regular_1")
            .expect("late member unlocks Season Regular I");
        assert_eq!(regular.source, "auto");
        assert_eq!(regular.xp_awarded, 50);
        let again = evaluate(&db).await.unwrap();
        assert_eq!(again.unlocked, 0, "idempotent");
    }

    #[tokio::test]
    async fn revoked_automatic_unlocks_stay_blocked() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let officer = insert_user(&db, "officer").await;
        let member = insert_user(&db, "member").await;
        let season = insert_season(&db, -5, 20).await;
        evaluate(&db).await.unwrap();
        for index in 0..10 {
            ledger(
                &db,
                member,
                season,
                "fight_attendance",
                &format!("m{index}"),
            )
            .await;
        }
        evaluate(&db).await.unwrap();
        let unlock = profile(&db, member)
            .await
            .unwrap()
            .earned
            .into_iter()
            .find(|a| a.key == "season_regular_1")
            .unwrap();
        revoke(
            &db,
            officer,
            unlock.id,
            &RevokeAchievementRequest {
                reason: "alt".into(),
            },
        )
        .await
        .unwrap();
        evaluate(&db).await.unwrap();
        assert!(
            !profile(&db, member)
                .await
                .unwrap()
                .earned
                .iter()
                .any(|a| a.key == "season_regular_1")
        );
    }

    #[tokio::test]
    async fn final_rank_titles_go_to_the_top_of_ended_seasons_without_xp() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let first = insert_user(&db, "first").await;
        let second = insert_user(&db, "second").await;
        let ended = insert_season(&db, -60, -1).await;
        for (user, xp) in [(first, 900), (second, 500)] {
            ProgressionAccountActiveModel {
                user_id: Set(user),
                season_id: Set(ended),
                xp: Set(xp),
                level: Set(5),
                xp_multiplier: Set(Decimal::ONE),
                xp_remainder: Set(Decimal::ZERO),
                created_at: Set(Utc::now().into()),
                updated_at: Set(Utc::now().into()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .unwrap();
        }
        evaluate(&db).await.unwrap();
        let keys: Vec<String> = profile(&db, first)
            .await
            .unwrap()
            .earned
            .into_iter()
            .map(|a| a.key)
            .collect();
        assert!(keys.contains(&"season_champion".to_owned()));
        assert!(keys.contains(&"season_podium".to_owned()));
        let second_keys: Vec<String> = profile(&db, second)
            .await
            .unwrap()
            .earned
            .into_iter()
            .map(|a| a.key)
            .collect();
        assert!(!second_keys.contains(&"season_champion".to_owned()));
        assert!(second_keys.contains(&"season_podium".to_owned()));
    }

    #[test]
    fn families_strip_numeric_tiers() {
        assert_eq!(family("slayer_2"), "slayer");
        assert_eq!(family("first_blood"), "first_blood");
        assert_eq!(family("loyal_3"), "loyal");
    }
}
