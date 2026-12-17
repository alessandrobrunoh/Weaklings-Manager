//! Reviewing trials: the list with each member's record during the trial, the trials that are
//! due for a decision, and the manager's decision (keep, extend, remove).

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, FixedOffset, Utc};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, Condition, DatabaseConnection, EntityTrait, QueryFilter,
    QueryOrder, Set,
};
use serde::Serialize;
use utoipa::ToSchema;

use backend_core::errors::AppError;
use backend_entities::albion::albion_link;
use backend_entities::battles::{Column as SnapshotColumn, Entity as SnapshotEntity};
use backend_entities::battles_evidence::battle_player_stat;
use backend_entities::events::{event, event_participation};
use backend_entities::trials::{ActiveModel, Column, Entity, Model};

/// Trial statuses.
pub const ACTIVE: &str = "active";
pub const CONVERTED: &str = "converted";
pub const REMOVED: &str = "removed";

/// The longest single extension a manager can give.
pub const MAX_EXTENSION_DAYS: i64 = 90;

/// What a member did while on trial: events and fights between the start and the end (or now).
#[derive(Debug, Clone, Default, Serialize, ToSchema, PartialEq)]
pub struct TrialStats {
    /// Events scheduled during the trial (cancelled ones excluded).
    pub events_total: i64,
    /// Of those, the ones the member signed up for.
    pub events_attended: i64,
    /// `events_attended / events_total` as a percentage; `0` without events.
    pub attendance_rate: f64,
    /// Battles the member's character fought in for the guild.
    pub fights: i64,
    pub kills: i64,
    pub deaths: i64,
    pub kill_fame: i64,
    pub death_fame: i64,
    /// Average item power over those battles.
    pub avg_item_power: Option<f64>,
    /// When the most recent of those battles started.
    #[schema(value_type = Option<String>, format = DateTime)]
    pub last_fight_at: Option<DateTime<FixedOffset>>,
    /// The Albion character the fights were matched on, when known.
    pub character: Option<String>,
}

/// One trial with the member's record.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TrialView {
    pub id: i64,
    pub discord_id: String,
    pub user_id: Option<i64>,
    pub application_id: Option<i64>,
    pub username: String,
    pub ingame_name: Option<String>,
    #[schema(value_type = String, format = DateTime)]
    pub started_at: DateTime<FixedOffset>,
    #[schema(value_type = String, format = DateTime)]
    pub ends_at: DateTime<FixedOffset>,
    /// `active`, `converted` (kept as a member) or `removed`.
    pub status: String,
    /// Whether an active trial is past its deadline.
    pub overdue: bool,
    #[schema(value_type = Option<String>, format = DateTime)]
    pub ended_at: Option<DateTime<FixedOffset>>,
    pub ended_by_discord_id: Option<String>,
    pub created_by_discord_id: Option<String>,
    /// When the bot announced that the trial is over.
    #[schema(value_type = Option<String>, format = DateTime)]
    pub notified_at: Option<DateTime<FixedOffset>>,
    pub stats: TrialStats,
}

/// A decision on a trial, with the Discord roles the bot changes for it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct TrialDecisionView {
    pub trial: TrialView,
    /// The trial role: removed on keep and on remove.
    pub trial_role_discord_id: Option<String>,
    /// The member role given on accept: removed when the member is not kept.
    pub member_role_discord_id: Option<String>,
    /// Whether the backend already changed the Discord roles. `false` when Discord could not be
    /// reached: the bot then changes them itself.
    pub roles_updated: bool,
}

impl TrialDecisionView {
    /// Discord roles to take away: the trial role on keep, both roles on remove, none on extend.
    pub fn roles_to_remove(&self) -> Vec<String> {
        let mut roles: Vec<String> = Vec::new();
        if self.trial.status == ACTIVE {
            return roles;
        }
        roles.extend(self.trial_role_discord_id.clone());
        if self.trial.status == REMOVED {
            roles.extend(self.member_role_discord_id.clone());
        }
        roles
    }

    /// Takes the roles away on Discord; best effort, recorded in `roles_updated`.
    pub async fn sync_roles<D: backend_identity::users::member_roles::DiscordMemberApi>(
        mut self,
        discord: Option<&D>,
    ) -> Self {
        let roles = self.roles_to_remove();
        if roles.is_empty() {
            self.roles_updated = true;
            return self;
        }
        let Some(discord) = discord else {
            return self;
        };
        let mut ok = true;
        for role in roles {
            if discord
                .remove_role(&self.trial.discord_id, &role)
                .await
                .is_err()
            {
                ok = false;
            }
        }
        self.roles_updated = ok;
        self
    }
}

/// Which trials to list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrialFilter {
    Active,
    Ended,
    All,
}

impl TrialFilter {
    pub fn parse(value: Option<&str>) -> Result<Self, AppError> {
        match value.map(str::trim).unwrap_or("active") {
            "" | "active" => Ok(Self::Active),
            "ended" => Ok(Self::Ended),
            "all" => Ok(Self::All),
            other => Err(AppError::Validation(format!(
                "status must be active, ended or all, not {other}"
            ))),
        }
    }
}

pub struct TrialReview;

impl TrialReview {
    /// Trials with their stats, the soonest deadline first for active ones.
    pub async fn list(
        db: &DatabaseConnection,
        filter: TrialFilter,
    ) -> Result<Vec<TrialView>, AppError> {
        let mut query = Entity::find();
        query = match filter {
            TrialFilter::Active => query
                .filter(Column::Status.eq(ACTIVE))
                .order_by_asc(Column::EndsAt),
            TrialFilter::Ended => query
                .filter(Column::Status.ne(ACTIVE))
                .order_by_desc(Column::EndedAt),
            TrialFilter::All => query.order_by_desc(Column::StartedAt),
        };
        let trials = query.all(db).await.map_err(AppError::Database)?;
        Self::views(db, trials).await
    }

    /// Active trials past their deadline that the bot has not announced yet.
    pub async fn due(db: &DatabaseConnection) -> Result<Vec<TrialView>, AppError> {
        let now: DateTime<FixedOffset> = Utc::now().into();
        let trials = Entity::find()
            .filter(Column::Status.eq(ACTIVE))
            .filter(Column::EndsAt.lte(now))
            .filter(Column::NotifiedAt.is_null())
            .order_by_asc(Column::EndsAt)
            .all(db)
            .await
            .map_err(AppError::Database)?;
        Self::views(db, trials).await
    }

    pub async fn get(db: &DatabaseConnection, id: i64) -> Result<TrialView, AppError> {
        let trial = Self::find(db, id).await?;
        Ok(Self::views(db, vec![trial]).await?.remove(0))
    }

    /// Records that the bot announced the trial is over. Idempotent.
    pub async fn mark_notified(db: &DatabaseConnection, id: i64) -> Result<TrialView, AppError> {
        let trial = Self::find(db, id).await?;
        let trial = if trial.notified_at.is_none() {
            let mut active: ActiveModel = trial.into();
            active.notified_at = Set(Some(Utc::now().into()));
            active.update(db).await.map_err(AppError::Database)?
        } else {
            trial
        };
        Ok(Self::views(db, vec![trial]).await?.remove(0))
    }

    /// Keeps the member: the trial ends as `converted`.
    pub async fn keep(
        db: &DatabaseConnection,
        id: i64,
        actor_discord_id: &str,
    ) -> Result<TrialDecisionView, AppError> {
        Self::finish(db, id, actor_discord_id, CONVERTED).await
    }

    /// Does not keep the member: the trial ends as `removed`.
    pub async fn remove(
        db: &DatabaseConnection,
        id: i64,
        actor_discord_id: &str,
    ) -> Result<TrialDecisionView, AppError> {
        Self::finish(db, id, actor_discord_id, REMOVED).await
    }

    /// Moves the deadline `days` later (from now when it already passed) and clears the notice,
    /// so the new deadline is announced again.
    pub async fn extend(
        db: &DatabaseConnection,
        id: i64,
        days: i64,
    ) -> Result<TrialDecisionView, AppError> {
        if !(1..=MAX_EXTENSION_DAYS).contains(&days) {
            return Err(AppError::Validation(format!(
                "days must be between 1 and {MAX_EXTENSION_DAYS}"
            )));
        }
        let trial = Self::find(db, id).await?;
        if trial.status != ACTIVE {
            return Err(AppError::Conflict("The trial has already ended".into()));
        }
        let now: DateTime<FixedOffset> = Utc::now().into();
        let from = trial.ends_at.max(now);
        let mut active: ActiveModel = trial.into();
        active.ends_at = Set(from + Duration::days(days));
        active.notified_at = Set(None);
        let trial = active.update(db).await.map_err(AppError::Database)?;
        Self::decision(db, trial).await
    }

    async fn finish(
        db: &DatabaseConnection,
        id: i64,
        actor_discord_id: &str,
        status: &'static str,
    ) -> Result<TrialDecisionView, AppError> {
        // Conditioned on the row still being active: of two managers clicking at once, one wins.
        let result = Entity::update_many()
            .col_expr(Column::Status, sea_orm::sea_query::Expr::value(status))
            .col_expr(
                Column::EndedAt,
                sea_orm::sea_query::Expr::value(DateTime::<FixedOffset>::from(Utc::now())),
            )
            .col_expr(
                Column::EndedByDiscordId,
                sea_orm::sea_query::Expr::value(actor_discord_id.to_string()),
            )
            .filter(Column::Id.eq(id))
            .filter(Column::Status.eq(ACTIVE))
            .exec(db)
            .await
            .map_err(AppError::Database)?;
        if result.rows_affected != 1 {
            Self::find(db, id).await?;
            return Err(AppError::Conflict("The trial has already ended".into()));
        }
        let trial = Self::find(db, id).await?;
        Self::decision(db, trial).await
    }

    async fn decision(
        db: &DatabaseConnection,
        trial: Model,
    ) -> Result<TrialDecisionView, AppError> {
        let settings = backend_identity::admin::service::AdminService::get_guild_settings(db)
            .await
            .ok();
        let trial_role_discord_id = settings
            .as_ref()
            .and_then(|s| s.trial_role_id.clone())
            .filter(|id| !id.trim().is_empty());
        let member_role_discord_id = member_role_discord_id(db).await?;
        Ok(TrialDecisionView {
            trial: Self::views(db, vec![trial]).await?.remove(0),
            trial_role_discord_id,
            member_role_discord_id,
            roles_updated: false,
        })
    }

    async fn find(db: &DatabaseConnection, id: i64) -> Result<Model, AppError> {
        Entity::find_by_id(id)
            .one(db)
            .await
            .map_err(AppError::Database)?
            .ok_or_else(|| AppError::NotFound("Trial not found".into()))
    }

    async fn views(
        db: &DatabaseConnection,
        trials: Vec<Model>,
    ) -> Result<Vec<TrialView>, AppError> {
        let now: DateTime<FixedOffset> = Utc::now().into();
        let mut views = Vec::with_capacity(trials.len());
        for trial in trials {
            let stats = trial_stats(db, &trial, now).await?;
            views.push(TrialView {
                overdue: trial.status == ACTIVE && trial.ends_at <= now,
                id: trial.id,
                discord_id: trial.discord_id,
                user_id: trial.user_id,
                application_id: trial.application_id,
                username: trial.username_snapshot,
                ingame_name: trial.ingame_name,
                started_at: trial.started_at,
                ends_at: trial.ends_at,
                status: trial.status,
                ended_at: trial.ended_at,
                ended_by_discord_id: trial.ended_by_discord_id,
                created_by_discord_id: trial.created_by_discord_id,
                notified_at: trial.notified_at,
                stats,
            });
        }
        Ok(views)
    }
}

/// The member role given on accept: the applications "accepted" role, else the default role.
pub async fn member_role_discord_id(db: &DatabaseConnection) -> Result<Option<String>, AppError> {
    let accepted = backend_identity::admin::service::AdminService::get_guild_settings(db)
        .await
        .ok()
        .and_then(|s| s.discord_applications_accepted_role_id)
        .filter(|id| !id.trim().is_empty());
    if accepted.is_some() {
        return Ok(accepted);
    }
    use backend_entities::auth::role;
    Ok(role::Entity::find()
        .filter(role::Column::IsDefault.eq(true))
        .one(db)
        .await
        .map_err(AppError::Database)?
        .and_then(|item| item.discord_role_id))
}

/// The member's record between the start of the trial and its end (or `now`).
async fn trial_stats(
    db: &DatabaseConnection,
    trial: &Model,
    now: DateTime<FixedOffset>,
) -> Result<TrialStats, AppError> {
    let from = trial.started_at;
    let to = trial.ended_at.unwrap_or(now).min(now);
    let mut stats = TrialStats::default();
    if to <= from {
        return Ok(stats);
    }

    let events = event::Entity::find()
        .filter(event::Column::EventDateUtc.gte(from))
        .filter(event::Column::EventDateUtc.lte(to))
        .filter(event::Column::Status.ne("cancelled"))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    stats.events_total = events.len() as i64;
    let user_id = match trial.user_id {
        Some(id) => Some(id),
        None => backend_entities::users::Entity::find()
            .filter(backend_entities::users::Column::DiscordId.eq(&trial.discord_id))
            .one(db)
            .await
            .map_err(AppError::Database)?
            .map(|user| user.id),
    };
    if let (Some(user_id), false) = (user_id, events.is_empty()) {
        let ids: Vec<i64> = events.iter().map(|e| e.id).collect();
        stats.events_attended = event_participation::Entity::find()
            .filter(event_participation::Column::UserId.eq(user_id))
            .filter(event_participation::Column::EventId.is_in(ids))
            .all(db)
            .await
            .map_err(AppError::Database)?
            .len() as i64;
    }
    if stats.events_total > 0 {
        stats.attendance_rate =
            (stats.events_attended as f64 / stats.events_total as f64 * 1000.0).round() / 10.0;
    }

    // Fights: the linked character, else the one given in the application.
    let link = albion_link::Entity::find()
        .filter(albion_link::Column::DiscordId.eq(&trial.discord_id))
        .one(db)
        .await
        .map_err(AppError::Database)?;
    let name = link
        .as_ref()
        .map(|l| l.albion_player_name.clone())
        .or_else(|| trial.ingame_name.clone())
        .filter(|n| !n.trim().is_empty());
    stats.character = name.clone();
    let mut identity = Condition::any();
    if let Some(link) = &link {
        identity =
            identity.add(battle_player_stat::Column::PlayerId.eq(link.albion_player_id.clone()));
    }
    if let Some(name) = &name {
        identity = identity.add(battle_player_stat::Column::PlayerName.eq(name.clone()));
    }
    if link.is_none() && name.is_none() {
        return Ok(stats);
    }
    let rows = battle_player_stat::Entity::find()
        .filter(battle_player_stat::Column::IsFriendly.eq(true))
        .filter(identity)
        .all(db)
        .await
        .map_err(AppError::Database)?;
    if rows.is_empty() {
        return Ok(stats);
    }
    let battle_ids: HashSet<i64> = rows.iter().map(|row| row.battle_id).collect();
    let started: HashMap<i64, DateTime<FixedOffset>> = SnapshotEntity::find()
        .filter(SnapshotColumn::BattleId.is_in(battle_ids.iter().copied().collect::<Vec<_>>()))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .map(|snapshot| (snapshot.battle_id, snapshot.start_time))
        .collect();

    let mut seen = HashSet::new();
    let mut item_power = 0.0;
    let mut item_power_count = 0_i64;
    for row in rows {
        let at = started
            .get(&row.battle_id)
            .copied()
            .unwrap_or(row.created_at);
        if at < from || at > to || !seen.insert(row.battle_id) {
            continue;
        }
        stats.fights += 1;
        stats.kills += i64::from(row.kills);
        stats.deaths += i64::from(row.deaths);
        stats.kill_fame += row.kill_fame;
        stats.death_fame += row.death_fame;
        if row.item_power > 0.0 {
            item_power += row.item_power;
            item_power_count += 1;
        }
        if stats.last_fight_at.is_none_or(|last| at > last) {
            stats.last_fight_at = Some(at);
        }
    }
    if item_power_count > 0 {
        stats.avg_item_power = Some((item_power / item_power_count as f64).round());
    }
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trials::service::TrialService;
    use backend_entities::admin::ActiveModel as GuildSettingsActiveModel;
    use backend_entities::admin::Entity as GuildSettingsEntity;

    async fn db_with_trial_config() -> DatabaseConnection {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let settings = GuildSettingsEntity::find()
            .one(&db)
            .await
            .expect("settings")
            .expect("row");
        let mut active: GuildSettingsActiveModel = settings.into();
        active.trial_role_id = Set(Some("555000111222".into()));
        active.trial_duration_days = Set(Some(14));
        active.update(&db).await.expect("update");
        db
    }

    async fn trial(db: &DatabaseConnection) -> Model {
        TrialService::start(
            db,
            "42",
            None,
            None,
            "rookie",
            Some("Galvdon".into()),
            "manager",
        )
        .await
        .expect("start")
    }

    async fn expire(db: &DatabaseConnection, trial: &Model) {
        let mut active: ActiveModel = trial.clone().into();
        active.ends_at = Set((Utc::now() - Duration::hours(1)).into());
        active.update(db).await.expect("expire");
    }

    #[tokio::test]
    async fn due_lists_expired_unannounced_trials_once() {
        let db = db_with_trial_config().await;
        let trial = trial(&db).await;
        assert!(TrialReview::due(&db).await.expect("due").is_empty());

        expire(&db, &trial).await;
        let due = TrialReview::due(&db).await.expect("due");
        assert_eq!(due.len(), 1);
        assert!(due[0].overdue);
        assert_eq!(due[0].stats.character.as_deref(), Some("Galvdon"));

        TrialReview::mark_notified(&db, trial.id)
            .await
            .expect("notified");
        assert!(TrialReview::due(&db).await.expect("due").is_empty());
    }

    #[tokio::test]
    async fn extending_moves_the_deadline_from_now_and_announces_it_again() {
        let db = db_with_trial_config().await;
        let trial = trial(&db).await;
        expire(&db, &trial).await;
        TrialReview::mark_notified(&db, trial.id)
            .await
            .expect("notified");

        let extended = TrialReview::extend(&db, trial.id, 7).await.expect("extend");
        let remaining = extended.trial.ends_at.timestamp() - Utc::now().timestamp();
        assert!((7 * 86_400 - 60..=7 * 86_400).contains(&remaining));
        assert!(extended.trial.notified_at.is_none());
        assert_eq!(
            extended.trial_role_discord_id.as_deref(),
            Some("555000111222")
        );

        let error = TrialReview::extend(&db, trial.id, 0)
            .await
            .expect_err("zero");
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn keep_and_remove_end_the_trial_once() {
        let db = db_with_trial_config().await;
        let kept = trial(&db).await;
        let decision = TrialReview::keep(&db, kept.id, "officer")
            .await
            .expect("keep");
        assert_eq!(decision.trial.status, CONVERTED);
        assert_eq!(
            decision.trial.ended_by_discord_id.as_deref(),
            Some("officer")
        );
        let error = TrialReview::remove(&db, kept.id, "officer")
            .await
            .expect_err("ended");
        assert!(matches!(error, AppError::Conflict(_)));

        let removed = TrialService::start(&db, "43", None, None, "other", None, "manager")
            .await
            .expect("start");
        let decision = TrialReview::remove(&db, removed.id, "officer")
            .await
            .expect("remove");
        assert_eq!(decision.trial.status, REMOVED);

        assert!(
            TrialReview::list(&db, TrialFilter::Active)
                .await
                .expect("list")
                .is_empty()
        );
        assert_eq!(
            TrialReview::list(&db, TrialFilter::Ended)
                .await
                .expect("list")
                .len(),
            2
        );
        let error = TrialReview::keep(&db, 999, "officer")
            .await
            .expect_err("missing");
        assert!(matches!(error, AppError::NotFound(_)));
    }
}
