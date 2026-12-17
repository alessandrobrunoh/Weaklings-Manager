//! User service logic module.
//!
//! Provides structures and logic to fetch and manage user data from the database.

use backend_core::errors::AppError;
use backend_core::pagination::{
    PaginatedData, PaginationParams, SortOrder, paginate_vec, resolve_sort_key,
};
use sea_orm::Condition;
use sea_orm::sea_query::{Expr, Func};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, PaginatorTrait, QueryFilter,
    QueryOrder, Set, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use utoipa::ToSchema;

use super::activity::{ActivityPeriod, MemberActivity, load_activity};
use crate::albion::service::AlbionLinkService;
use backend_entities::battles::{BattleLossEstimate, Entity as GuildBattleSnapshotEntity};
use backend_entities::comps::build::Entity as BuildEntity;
use backend_entities::events::event_participation::{
    Column as EventParticipationColumn, Entity as EventParticipationEntity,
};
use backend_entities::trials;

/// The profile of a user containing identification and authorization details.
#[derive(Debug, Serialize, Clone, Default, ToSchema)]
pub struct UserProfile {
    /// The unique identifier of the user.
    #[schema(example = 42)]
    pub id: u64,
    /// The screen name or username of the user.
    #[schema(example = "rust_developer")]
    pub username: String,
    /// The registered email address of the user. Only present for the user themselves and for
    /// viewers holding `users.create` or `roles.manage` (or the tenant owner); everyone else gets
    /// the field omitted.
    #[schema(example = "dev@example.com")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    /// The authorization role of the user (e.g. Admin, User).
    #[schema(example = "Admin")]
    pub role: String,
    /// `true` when an officer blocked this member from the manager. Always `false` for viewers
    /// without `roles.manage`, who are not told who is blocked.
    pub blocked: bool,
    /// When the member was blocked, RFC 3339. Present only while `blocked` is `true` and only
    /// for `roles.manage` viewers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_at: Option<String>,
    /// Display name of the officer who blocked the member. Same visibility as `blocked_at`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_by: Option<String>,
    /// The officer's optional note. Same visibility as `blocked_at`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_reason: Option<String>,
    /// `true` while the member is in this server's Discord; `false` once they left (or were
    /// never seen there). Former members keep their history.
    pub active: bool,
    /// When the member left, RFC 3339. Present only while `active` is `false`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_at: Option<String>,
    /// Why the member is out: `left`, `absent_on_check`, `reconcile` or `not_joined`. Present
    /// only while `active` is `false`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_reason: Option<String>,
    /// Start of the member's active trial, RFC 3339. Present only for viewers holding
    /// `applications.manage` or `roles.manage`, and only while a trial is active.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trial_started_at: Option<String>,
    /// When that trial is due, RFC 3339. Same visibility as `trial_started_at`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trial_ends_at: Option<String>,
    /// Attendance and combat over the requested period. Present only on
    /// `GET /api/users?stats=true` (or a stats sort), for viewers holding `intel.report.view`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<MemberActivity>,
}

/// The aggregated metrics for a user's profile.
#[derive(Debug, Serialize, Clone, ToSchema)]
pub struct UserMetrics {
    /// Events the guild ran in total, so attendance reads as a rate rather
    /// than a bare count that means nothing on its own.
    pub events_total: i64,
    /// Share of guild events this member signed up for, 0-100.
    pub attendance_rate: f64,
    /// Consecutive most-recent events signed up for.
    pub attendance_streak: i64,
    /// The member's next scheduled event, if any.
    pub next_event_title: Option<String>,
    /// When that event starts, RFC 3339.
    pub next_event_at: Option<String>,
    /// Battles the member appeared in.
    pub battles_fought: i64,
    /// Kills across those battles.
    pub kills: i64,
    /// Deaths across those battles.
    pub deaths: i64,
    /// Kill fame earned.
    pub kill_fame: i64,
    /// Regear requests raised, in any state.
    pub regears_claimed: i64,
    /// Regear requests still awaiting a decision.
    pub regears_pending: i64,
    /// Regear requests approved.
    pub regears_approved: i64,
    /// Silver actually reimbursed through approved regears.
    pub regear_silver: i64,
    /// Loot splits the member took part in.
    pub splits_joined: i64,
    /// Silver received from split payouts.
    pub split_earnings: i64,
    /// The name of the build the user signed up with the most.
    pub most_played_build: Option<String>,
    /// The number of events the user has attended/signed up for.
    pub events_attended: i64,
    /// Total estimated silver loss across all battles.
    pub total_estimated_loss: i64,
    /// Highest estimated silver loss in a single battle.
    pub top_estimated_loss: i64,
}

impl UserProfile {
    /// Builds a `UserProfile` from a user row, resolving `username` to the user's linked
    /// Albion Online character name if they have one, falling back to their Discord username.
    async fn from_model(
        db: &sea_orm::DatabaseConnection,
        model: backend_entities::users::Model,
    ) -> Result<Self, AppError> {
        let username = super::display_name::resolve(db, &model).await?;
        let blocked_by = match model.blocked_by {
            Some(officer) if model.blocked_at.is_some() => {
                Some(super::display_name::resolve_by_id(db, officer).await?)
            }
            _ => None,
        };
        Ok(Self::from_row(model, username, blocked_by))
    }

    /// Builds the profile from a loaded row and its already resolved names.
    fn from_row(
        model: backend_entities::users::Model,
        username: String,
        blocked_by: Option<String>,
    ) -> Self {
        let blocked = model.blocked_at.is_some();
        let left = !model.active;
        Self {
            id: model.id as u64,
            username,
            email: Some(model.email),
            role: model.role,
            blocked,
            blocked_at: model.blocked_at.map(|at| at.to_rfc3339()),
            blocked_by: blocked_by.filter(|_| blocked),
            blocked_reason: model.blocked_reason.filter(|_| blocked),
            active: model.active,
            left_at: model.left_at.filter(|_| left).map(|at| at.to_rfc3339()),
            left_reason: model.left_reason.filter(|_| left),
            trial_started_at: None,
            trial_ends_at: None,
            activity: None,
        }
    }

    /// Hides the block state from a viewer who may not see it (no `roles.manage`).
    #[must_use]
    pub fn without_block_details(mut self) -> Self {
        self.blocked = false;
        self.blocked_at = None;
        self.blocked_by = None;
        self.blocked_reason = None;
        self
    }

    /// Hides the trial dates from a viewer who manages neither applications nor roles.
    #[must_use]
    pub fn without_trial_details(mut self) -> Self {
        self.trial_started_at = None;
        self.trial_ends_at = None;
        self
    }

    fn with_trial(mut self, trial: Option<&trials::Model>) -> Self {
        if let Some(trial) = trial {
            self.trial_started_at = Some(trial.started_at.to_rfc3339());
            self.trial_ends_at = Some(trial.ends_at.to_rfc3339());
        }
        self
    }

    /// Drops the email unless `viewer_user_id` is this profile or `can_see_emails` is set.
    #[must_use]
    pub fn redacted_for(mut self, viewer_user_id: i64, can_see_emails: bool) -> Self {
        let is_self = viewer_user_id > 0 && u64::try_from(viewer_user_id) == Ok(self.id);
        if !is_self && !can_see_emails {
            self.email = None;
        }
        self
    }
}

/// Filters that can be applied when listing users.
#[derive(Debug, Clone, Deserialize, ToSchema, Default)]
pub struct UserFilters {
    /// Filter users whose username contains the given string (case-insensitive).
    #[schema(example = "rust")]
    pub username: Option<String>,
    /// Filter users by their exact resolved role name.
    #[schema(example = "Officer")]
    pub role: Option<String>,
    /// Comma-separated resolved role names; a member matches any of them (and `role`, when both
    /// are given).
    #[schema(example = "Officer,Member")]
    pub roles: Option<String>,
    /// Guild membership: `in_guild` (still in the Discord server), `left`, or `all` (default).
    #[schema(example = "in_guild")]
    pub status: Option<String>,
    /// Sort column. Allowed: `username`, `role`, `left_at`, `trial_ends_at`, and with stats
    /// `fights`, `fight_attendance`, `event_attendance`, `kills`, `deaths`, `kd`, `kill_fame`,
    /// `avg_ip`, `last_fight`. Omitted uses insertion/`id` order. Members without a figure
    /// sort last in either direction.
    pub sort: Option<String>,
    /// Sort direction: `asc` or `desc`. Defaults to `desc` when `sort` is set.
    pub order: Option<String>,
    /// Stats period: `7d`, `30d` (default), `90d` or `all`. Ignored when `from` or `to` is given.
    pub period: Option<String>,
    /// Custom stats window start, RFC 3339.
    pub from: Option<String>,
    /// Custom stats window end, RFC 3339. Defaults to now.
    pub to: Option<String>,
    /// `true` keeps only blocked members, `false` only members who are not blocked. Set from the
    /// `blocked` query parameter by the router (never deserialized here, because a non-string
    /// field cannot go through the flattened query struct).
    #[serde(skip)]
    pub blocked: Option<bool>,
    /// `true` keeps only members on an active trial, `false` everyone else. Set by the router
    /// from the `trial` query parameter, for the same reason as `blocked`.
    #[serde(skip)]
    pub trial: Option<bool>,
    /// Attach [`MemberActivity`] to every listed member. Set by the router from `stats`.
    #[serde(skip)]
    pub stats: bool,
    /// Attach the active trial's dates. Set by the router for viewers who may see them.
    #[serde(skip)]
    pub trial_details: bool,
}

/// What the members list can be ordered by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UserSort {
    Id,
    Username,
    Role,
    LeftAt,
    TrialEndsAt,
    Fights,
    FightAttendance,
    EventAttendance,
    Kills,
    Deaths,
    KillDeath,
    KillFame,
    AvgItemPower,
    LastFight,
}

const USER_SORTS: &[(&str, UserSort)] = &[
    ("username", UserSort::Username),
    ("role", UserSort::Role),
    ("left_at", UserSort::LeftAt),
    ("trial_ends_at", UserSort::TrialEndsAt),
    ("fights", UserSort::Fights),
    ("fight_attendance", UserSort::FightAttendance),
    ("event_attendance", UserSort::EventAttendance),
    ("kills", UserSort::Kills),
    ("deaths", UserSort::Deaths),
    ("kd", UserSort::KillDeath),
    ("kill_fame", UserSort::KillFame),
    ("avg_ip", UserSort::AvgItemPower),
    ("last_fight", UserSort::LastFight),
];

impl UserSort {
    /// Whether the key orders by a [`MemberActivity`] figure.
    const fn needs_activity(self) -> bool {
        matches!(
            self,
            Self::Fights
                | Self::FightAttendance
                | Self::EventAttendance
                | Self::Kills
                | Self::Deaths
                | Self::KillDeath
                | Self::KillFame
                | Self::AvgItemPower
                | Self::LastFight
        )
    }

    /// The sortable value of a listed member; `None` sorts last.
    fn key(self, profile: &UserProfile) -> Option<SortValue> {
        let activity = profile.activity.as_ref();
        #[allow(clippy::cast_precision_loss)]
        let int = |value: i64| Some(SortValue::Number(value as f64));
        match self {
            Self::Id | Self::Username | Self::Role => None,
            Self::LeftAt => profile.left_at.clone().map(SortValue::Text),
            Self::TrialEndsAt => profile.trial_ends_at.clone().map(SortValue::Text),
            Self::Fights => activity.and_then(|a| int(a.fights)),
            Self::FightAttendance => activity
                .and_then(|a| a.fight_attendance_rate)
                .map(SortValue::Number),
            Self::EventAttendance => activity
                .and_then(|a| a.event_attendance_rate)
                .map(SortValue::Number),
            Self::Kills => activity.and_then(|a| int(a.kills)),
            Self::Deaths => activity.and_then(|a| int(a.deaths)),
            Self::KillDeath => activity.and_then(|a| a.kd_ratio).map(SortValue::Number),
            Self::KillFame => activity.and_then(|a| int(a.kill_fame)),
            Self::AvgItemPower => activity
                .and_then(|a| a.avg_item_power)
                .map(SortValue::Number),
            Self::LastFight => activity
                .and_then(|a| a.last_fight_at.clone())
                .map(SortValue::Text),
        }
    }
}

#[derive(Debug, Clone, PartialEq, PartialOrd)]
enum SortValue {
    Number(f64),
    Text(String),
}

/// Whether `sort` names a [`MemberActivity`] figure, so the caller needs the stats permission.
/// Unknown keys are `false`: listing reports them as a validation error.
#[must_use]
pub fn sort_needs_activity(sort: Option<&str>) -> bool {
    resolve_sort_key(sort, USER_SORTS, UserSort::Id).is_ok_and(UserSort::needs_activity)
}

/// Whether `sort` names the trial end date, so the caller needs to see trials.
#[must_use]
pub fn sort_needs_trials(sort: Option<&str>) -> bool {
    resolve_sort_key(sort, USER_SORTS, UserSort::Id).is_ok_and(|key| key == UserSort::TrialEndsAt)
}

fn split_list(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Status of a trial still running.
const TRIAL_ACTIVE: &str = "active";

/// Active trials, keyed by local user id and by Discord id (a trial may predate the account).
struct ActiveTrials {
    by_user: HashMap<i64, trials::Model>,
    by_discord: HashMap<String, trials::Model>,
}

impl ActiveTrials {
    async fn load(db: &DatabaseConnection) -> Result<Self, AppError> {
        let rows = trials::Entity::find()
            .filter(trials::Column::Status.eq(TRIAL_ACTIVE))
            .all(db)
            .await?;
        let mut by_user = HashMap::new();
        let mut by_discord = HashMap::new();
        for row in rows {
            if let Some(user_id) = row.user_id {
                by_user.insert(user_id, row.clone());
            }
            by_discord.insert(row.discord_id.clone(), row);
        }
        Ok(Self {
            by_user,
            by_discord,
        })
    }

    fn of(&self, model: &backend_entities::users::Model) -> Option<&trials::Model> {
        self.by_user.get(&model.id).or_else(|| {
            model
                .discord_id
                .as_deref()
                .and_then(|discord| self.by_discord.get(discord))
        })
    }

    /// Keeps members on an active trial (`on_trial`) or everyone else.
    fn condition(&self, on_trial: bool) -> Condition {
        use backend_entities::users::Column as UserColumn;
        let user_ids: Vec<i64> = self.by_user.keys().copied().collect();
        let discord_ids: Vec<String> = self.by_discord.keys().cloned().collect();
        if on_trial {
            Condition::any()
                .add(UserColumn::Id.is_in(user_ids))
                .add(UserColumn::DiscordId.is_in(discord_ids))
        } else {
            Condition::all()
                .add(UserColumn::Id.is_not_in(user_ids))
                .add(
                    Condition::any()
                        .add(UserColumn::DiscordId.is_null())
                        .add(UserColumn::DiscordId.is_not_in(discord_ids)),
                )
        }
    }
}

/// Request body for `POST /api/users` — provision a Discord member and link an Albion character.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CreateUserRequest {
    /// Discord user snowflake selected from `GET /api/admin/discord/members`.
    #[schema(example = "123456789012345678")]
    pub discord_id: String,
    /// Albion player id from the configured guild roster. Preferred when present.
    #[schema(example = "aPngkjfLT2CGiZoWXLr8UQ")]
    pub albion_player_id: Option<String>,
    /// Albion in-game name, resolved uniquely against the configured guild roster.
    #[schema(example = "Kay")]
    pub albion_player_name: Option<String>,
}

/// Fields needed to insert a local user already resolved from Discord + Albion.
pub struct CreateLinkedMember {
    /// Discord user snowflake.
    pub discord_id: String,
    /// Discord username (or nick) stored until an Albion name is linked.
    pub username: String,
    /// Highest gestionale role resolved from the member's Discord roles.
    pub role: String,
    /// Albion Online player id.
    pub albion_player_id: String,
    /// Albion Online character name.
    pub albion_player_name: String,
    /// Internal `users.id` of the manager provisioning the member, for the audit log.
    pub actor_user_id: Option<i64>,
}

/// Placeholder email for members provisioned before they log in with Discord OAuth.
///
/// Delegates to [`crate::users::identity::provisional_discord_email`], the single source.
#[must_use]
pub fn provisional_discord_email(discord_id: &str) -> String {
    crate::users::identity::provisional_discord_email(discord_id)
}

/// Service for executing business logic operations related to users.
pub struct UserService;

impl UserService {
    /// Creates a new instance of the `UserService`.
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    /// Fetches the profile of a user by their user ID.
    ///
    /// Returns `Some(UserProfile)` if the user is found, or `None` otherwise.
    pub async fn get_profile(
        &self,
        db: &DatabaseConnection,
        user_id: u64,
    ) -> Result<Option<UserProfile>, AppError> {
        use backend_entities::users::Entity as UserEntity;
        let user = UserEntity::find_by_id(user_id as i64).one(db).await?;
        match user {
            Some(model) => Ok(Some(UserProfile::from_model(db, model).await?)),
            None => Ok(None),
        }
    }

    /// Computes and returns the metrics for a given user.
    pub async fn get_metrics(
        &self,
        db: &DatabaseConnection,
        user_id: u64,
        discord_id: &str,
    ) -> Result<UserMetrics, AppError> {
        let participations = EventParticipationEntity::find()
            .filter(EventParticipationColumn::UserId.eq(user_id as i64))
            .all(db)
            .await?;

        let events_attended = participations.len() as i64;
        let mut build_counts = HashMap::new();
        for build_id in participations
            .iter()
            .filter_map(|participation| participation.primary_build_id)
        {
            *build_counts.entry(build_id).or_insert(0) += 1;
        }
        let most_played_build_id = build_counts
            .into_iter()
            .max_by_key(|&(_, count)| count)
            .map(|(id, _)| id);

        let most_played_build = if let Some(id) = most_played_build_id {
            BuildEntity::find_by_id(id).one(db).await?.map(|b| b.name)
        } else {
            None
        };

        let mut total_estimated_loss = 0;
        let mut top_estimated_loss = 0;

        if let Some(link) = AlbionLinkService::new()
            .get_link_for_discord_user(db, discord_id)
            .await?
        {
            let albion_name = link.albion_player_name;
            let snapshots = GuildBattleSnapshotEntity::find().all(db).await?;
            for snap in snapshots {
                if let Ok(losses) = serde_json::from_str::<BattleLossEstimate>(&snap.losses_json) {
                    for player in losses.players {
                        if player.player_name.eq_ignore_ascii_case(&albion_name) {
                            total_estimated_loss += player.estimated_loss;
                            top_estimated_loss = top_estimated_loss.max(player.estimated_loss);
                        }
                    }
                }
            }
        }

        let extras = self
            .personal_activity(db, user_id as i64, &participations)
            .await?;

        Ok(UserMetrics {
            most_played_build,
            events_attended,
            total_estimated_loss,
            top_estimated_loss,
            ..extras
        })
    }

    /// Attendance, combat, regear and split figures for one member.
    ///
    /// Loaded in bulk — one query per table, then folded in memory — because
    /// this runs on every profile view. Combat figures resolve through the
    /// member's linked Albion character, so an unlinked member sees zeroes
    /// there while their regear and split figures, which key off real foreign
    /// keys, remain correct.
    async fn personal_activity(
        &self,
        db: &DatabaseConnection,
        user_id: i64,
        participations: &[backend_entities::events::event_participation::Model],
    ) -> Result<UserMetrics, AppError> {
        use backend_entities::events::event;
        use backend_entities::regear::regear_death;
        use backend_entities::splits::split_participant;
        use rust_decimal::prelude::ToPrimitive;

        let events = event::Entity::find().all(db).await?;
        let joined: std::collections::HashSet<i64> =
            participations.iter().map(|p| p.event_id).collect();

        // Newest first, so the streak is simply how far back attendance runs
        // unbroken from the most recent event.
        let mut ordered: Vec<&event::Model> = events.iter().collect();
        ordered.sort_by_key(|e| std::cmp::Reverse(e.event_date_utc));
        let attendance_streak = ordered
            .iter()
            .take_while(|e| joined.contains(&e.id))
            .count() as i64;

        let now: sea_orm::prelude::DateTimeWithTimeZone = chrono::Utc::now().into();
        let next = ordered
            .iter()
            .rev()
            .find(|e| e.event_date_utc > now && joined.contains(&e.id));

        let regears = regear_death::Entity::find()
            .filter(regear_death::Column::UserId.eq(user_id))
            .all(db)
            .await?;
        let regear_silver = regears
            .iter()
            .filter(|r| r.status == "approved")
            .map(|r| {
                r.final_amount
                    .unwrap_or(r.auto_estimate_total)
                    .to_i64()
                    .unwrap_or(0)
            })
            .sum();

        let splits_joined = split_participant::Entity::find()
            .filter(split_participant::Column::UserId.eq(user_id))
            .count(db)
            .await? as i64;

        // Split payouts reach a member as bank transactions tagged with the
        // split, which is the only place the actual paid amount lives.
        let split_earnings = backend_entities::bank::Entity::find()
            .filter(backend_entities::bank::Column::ToUserId.eq(user_id))
            .filter(backend_entities::bank::Column::SplitId.is_not_null())
            .all(db)
            .await?
            .iter()
            .map(|tx| tx.amount.to_i64().unwrap_or(0))
            .sum();

        let mut battles_fought = 0;
        let mut kills = 0;
        let mut deaths = 0;
        let mut kill_fame = 0;
        if let Some(name) = self.linked_character(db, user_id).await? {
            let snapshots = GuildBattleSnapshotEntity::find().all(db).await?;
            for snap in snapshots {
                let Ok(players) = serde_json::from_str::<
                    Vec<backend_entities::battles::BattlePlayer>,
                >(&snap.players_json) else {
                    continue;
                };
                if let Some(me) = players.iter().find(|p| p.name.eq_ignore_ascii_case(&name)) {
                    battles_fought += 1;
                    kills += me.kills;
                    deaths += me.deaths;
                    kill_fame += me.kill_fame;
                }
            }
        }

        let events_total = events.len() as i64;
        Ok(UserMetrics {
            events_attended: 0,
            most_played_build: None,
            total_estimated_loss: 0,
            top_estimated_loss: 0,
            events_total,
            attendance_rate: if events_total > 0 {
                (participations.len() as f64 / events_total as f64) * 100.0
            } else {
                0.0
            },
            attendance_streak,
            next_event_title: next.map(|e| e.title.clone()),
            next_event_at: next.map(|e| e.event_date_utc.to_rfc3339()),
            battles_fought,
            kills,
            deaths,
            kill_fame,
            regears_claimed: regears.len() as i64,
            regears_pending: regears.iter().filter(|r| r.status == "pending").count() as i64,
            regears_approved: regears.iter().filter(|r| r.status == "approved").count() as i64,
            regear_silver,
            splits_joined,
            split_earnings,
        })
    }

    /// The Albion character name linked to a user, if any.
    async fn linked_character(
        &self,
        db: &DatabaseConnection,
        user_id: i64,
    ) -> Result<Option<String>, AppError> {
        use backend_entities::users::Entity as UserEntity;

        let Some(user) = UserEntity::find_by_id(user_id).one(db).await? else {
            return Ok(None);
        };
        let Some(discord_id) = user.discord_id.as_deref() else {
            return Ok(None);
        };
        Ok(AlbionLinkService::new()
            .get_link_for_discord_user(db, discord_id)
            .await?
            .map(|link| link.albion_player_name))
    }

    /// The `users` query with the name, role, block and guild-status filters applied.
    async fn filtered_users(
        db: &DatabaseConnection,
        filters: &UserFilters,
    ) -> Result<sea_orm::Select<backend_entities::users::Entity>, AppError> {
        use backend_entities::users::{Column as UserColumn, Entity as UserEntity};

        let mut query = UserEntity::find();

        if let Some(username) = filters
            .username
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            // The UI displays a linked Albion character name, while the
            // users row keeps the Discord username. Search both identities so
            // every member picker and the users table use the same name.
            let pattern = format!("%{}%", username.to_lowercase());
            let linked_discord_ids = backend_entities::albion::albion_link::Entity::find()
                .filter(
                    Expr::expr(Func::lower(Expr::col(
                        backend_entities::albion::albion_link::Column::AlbionPlayerName,
                    )))
                    .like(pattern.clone()),
                )
                .all(db)
                .await?
                .into_iter()
                .map(|link| link.discord_id)
                .collect::<Vec<_>>();

            let mut name_filter = Condition::any()
                .add(Expr::expr(Func::lower(Expr::col(UserColumn::Username))).like(pattern));
            if !linked_discord_ids.is_empty() {
                name_filter = name_filter.add(UserColumn::DiscordId.is_in(linked_discord_ids));
            }
            query = query.filter(name_filter);
        }
        let mut roles = split_list(filters.roles.as_deref());
        roles.extend(
            filters
                .role
                .as_deref()
                .map(str::trim)
                .filter(|role| !role.is_empty())
                .map(str::to_owned),
        );
        if !roles.is_empty() {
            query = query.filter(UserColumn::Role.is_in(roles));
        }
        match filters.blocked {
            Some(true) => query = query.filter(UserColumn::BlockedAt.is_not_null()),
            Some(false) => query = query.filter(UserColumn::BlockedAt.is_null()),
            None => {}
        }
        match filters
            .status
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            None | Some("all") => {}
            Some("in_guild") => query = query.filter(UserColumn::Active.eq(true)),
            Some("left") => query = query.filter(UserColumn::Active.eq(false)),
            Some(other) => {
                return Err(AppError::Validation(format!(
                    "unknown status '{other}'; expected in_guild, left or all"
                )));
            }
        }
        Ok(query)
    }

    /// Lists paginated and filtered users from the database.
    ///
    /// Sorting by a name, a role or nothing is paginated in SQL; sorting by a derived value (a
    /// stat, the trial end, the leave date) decorates every matching member and pages in memory.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Validation` for an unknown sort, status or period, and
    /// `AppError::Database` if a query fails.
    pub async fn list_users(
        &self,
        db: &DatabaseConnection,
        pagination: &PaginationParams,
        filters: &UserFilters,
    ) -> Result<PaginatedData<UserProfile>, AppError> {
        use backend_entities::users::Column as UserColumn;

        let mut query = Self::filtered_users(db, filters).await?;
        let sort = resolve_sort_key(filters.sort.as_deref(), USER_SORTS, UserSort::Id)?;
        let wants_activity = filters.stats || sort.needs_activity();
        let period = if wants_activity {
            Some(ActivityPeriod::resolve(
                filters.period.as_deref(),
                filters.from.as_deref(),
                filters.to.as_deref(),
            )?)
        } else {
            None
        };
        let wants_trials =
            filters.trial_details || filters.trial.is_some() || sort == UserSort::TrialEndsAt;
        let trials = if wants_trials {
            Some(ActiveTrials::load(db).await?)
        } else {
            None
        };
        if let (Some(on_trial), Some(trials)) = (filters.trial, trials.as_ref()) {
            query = query.filter(trials.condition(on_trial));
        }

        let order = if sort == UserSort::Id {
            SortOrder::Asc
        } else {
            SortOrder::from_query(filters.order.as_deref())
        };
        let sql_column = match sort {
            UserSort::Username => Some(UserColumn::Username),
            UserSort::Role => Some(UserColumn::Role),
            UserSort::Id => Some(UserColumn::Id),
            _ => None,
        };

        let limit = pagination.limit();
        let page = pagination.offset_page();

        if let Some(column) = sql_column {
            query = match order {
                SortOrder::Asc => query.order_by_asc(column),
                SortOrder::Desc => query.order_by_desc(column),
            };
            // A stable tie-breaker, so equal names or roles never shuffle between pages.
            if sort != UserSort::Id {
                query = query.order_by_asc(UserColumn::Id);
            }
            let paginator = query.paginate(db, limit);
            let total_items = paginator.num_items().await?;
            let total_pages = paginator.num_pages().await?;
            let models = paginator.fetch_page(page).await?;
            let items = self
                .decorate(db, models, period.as_ref(), trials.as_ref())
                .await?;
            return Ok(PaginatedData::new(
                items,
                total_items,
                total_pages,
                page + 1,
                limit,
            ));
        }

        // Derived sort keys (stats, trial or leave dates): every matching member is decorated,
        // sorted in memory, then cut into the page. Guild-sized lists keep this cheap.
        let models = query.order_by_asc(UserColumn::Id).all(db).await?;
        let mut items = self
            .decorate(db, models, period.as_ref(), trials.as_ref())
            .await?;
        items.sort_by(|left, right| {
            let (a, b) = (sort.key(left), sort.key(right));
            let ordering = match (a, b) {
                (Some(a), Some(b)) => {
                    let ordering = a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal);
                    match order {
                        SortOrder::Asc => ordering,
                        SortOrder::Desc => ordering.reverse(),
                    }
                }
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            };
            ordering.then(left.id.cmp(&right.id))
        });
        Ok(paginate_vec(items, pagination))
    }

    /// [`Self::profiles`] plus each member's activity over `period`, when one is given.
    async fn decorate(
        &self,
        db: &DatabaseConnection,
        models: Vec<backend_entities::users::Model>,
        period: Option<&ActivityPeriod>,
        trials: Option<&ActiveTrials>,
    ) -> Result<Vec<UserProfile>, AppError> {
        let activity = match period {
            Some(period) => Some(load_activity(db, period, &models).await?),
            None => None,
        };
        let mut items = self.profiles(db, models, trials).await?;
        if let Some(mut activity) = activity {
            for item in &mut items {
                item.activity = i64::try_from(item.id)
                    .ok()
                    .and_then(|id| activity.remove(&id));
            }
        }
        Ok(items)
    }

    /// Builds the listed profiles: display names resolved in one go (blocking officers
    /// included), and the active trial's dates when `trials` is given.
    async fn profiles(
        &self,
        db: &DatabaseConnection,
        models: Vec<backend_entities::users::Model>,
        trials: Option<&ActiveTrials>,
    ) -> Result<Vec<UserProfile>, AppError> {
        let mut user_ids: Vec<i64> = models.iter().map(|m| m.id).collect();
        user_ids.extend(models.iter().filter_map(|m| m.blocked_by));
        user_ids.sort_unstable();
        user_ids.dedup();
        let names = super::display_name::resolve_by_ids(db, &user_ids).await?;
        Ok(models
            .into_iter()
            .map(|m| {
                let username = names
                    .get(&m.id)
                    .cloned()
                    .unwrap_or_else(|| m.username.clone());
                let blocked_by = m
                    .blocked_by
                    .and_then(|officer| names.get(&officer).cloned());
                let trial = trials.and_then(|trials| trials.of(&m)).cloned();
                UserProfile::from_row(m, username, blocked_by).with_trial(trial.as_ref())
            })
            .collect())
    }

    /// The member's active trial, if they are on one.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` if the query fails.
    pub async fn active_trial(
        &self,
        db: &DatabaseConnection,
        user_id: u64,
    ) -> Result<Option<trials::Model>, AppError> {
        use backend_entities::users::Entity as UserEntity;
        let Ok(user_id) = i64::try_from(user_id) else {
            return Ok(None);
        };
        let Some(model) = UserEntity::find_by_id(user_id).one(db).await? else {
            return Ok(None);
        };
        Ok(ActiveTrials::load(db).await?.of(&model).cloned())
    }

    /// Attaches the member's active trial to an already loaded profile.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` if the query fails.
    pub async fn with_active_trial(
        &self,
        db: &DatabaseConnection,
        profile: UserProfile,
    ) -> Result<UserProfile, AppError> {
        let trial = self.active_trial(db, profile.id).await?;
        Ok(profile.with_trial(trial.as_ref()))
    }

    /// Inserts a local user for a Discord member and links their Albion character.
    ///
    /// The Discord snowflake is the stable identity: later OAuth login must reuse this row
    /// instead of creating a second account keyed only by email.
    pub async fn create_linked_member(
        &self,
        db: &DatabaseConnection,
        input: CreateLinkedMember,
    ) -> Result<UserProfile, AppError> {
        use backend_entities::albion::albion_link;
        use backend_entities::users::{Column as UserColumn, Entity as UserEntity};

        let discord_id = input.discord_id.trim();
        if discord_id.is_empty() {
            return Err(AppError::Validation("discord_id is required".to_owned()));
        }
        if input.albion_player_id.trim().is_empty() || input.albion_player_name.trim().is_empty() {
            return Err(AppError::Validation(
                "albion_player_id and albion_player_name are required".to_owned(),
            ));
        }

        let txn = db.begin().await?;

        if UserEntity::find()
            .filter(UserColumn::DiscordId.eq(discord_id))
            .one(&txn)
            .await?
            .is_some()
        {
            return Err(AppError::Conflict(
                "This Discord member already has an account".to_owned(),
            ));
        }

        if albion_link::Entity::find()
            .filter(albion_link::Column::AlbionPlayerId.eq(&input.albion_player_id))
            .one(&txn)
            .await?
            .is_some()
        {
            return Err(AppError::Conflict(
                "This Albion character is already linked to another member".to_owned(),
            ));
        }

        if albion_link::Entity::find()
            .filter(albion_link::Column::DiscordId.eq(discord_id))
            .one(&txn)
            .await?
            .is_some()
        {
            return Err(AppError::Conflict(
                "This Discord account is already linked to an Albion character".to_owned(),
            ));
        }

        let inserted = backend_entities::users::ActiveModel {
            username: Set(input.username.clone()),
            email: Set(provisional_discord_email(discord_id)),
            role: Set(input.role.clone()),
            discord_id: Set(Some(discord_id.to_string())),
            ..Default::default()
        }
        .insert(&txn)
        .await?;

        let link = albion_link::ActiveModel {
            discord_id: Set(discord_id.to_string()),
            albion_player_id: Set(input.albion_player_id.clone()),
            albion_player_name: Set(input.albion_player_name.clone()),
            linked_at: Set(chrono::Utc::now().into()),
            ..Default::default()
        }
        .insert(&txn)
        .await?;
        crate::audit::service::AuditService::record_in(
            &txn,
            crate::albion::service::AUDIT_LINK,
            Some(crate::albion::service::AUDIT_ENTITY),
            Some(link.id),
            input.actor_user_id,
            Some(serde_json::json!({
                "via": "provision",
                "link": {
                    "discord_id": link.discord_id,
                    "albion_player_id": link.albion_player_id,
                    "albion_player_name": link.albion_player_name,
                },
            })),
        )
        .await?;

        txn.commit().await?;
        UserProfile::from_model(db, inserted).await
    }
}

impl Default for UserService {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    fn profile(id: u64, email: &str) -> UserProfile {
        UserProfile {
            id,
            username: format!("user-{id}"),
            email: Some(email.to_string()),
            role: "User".to_string(),
            active: true,
            ..Default::default()
        }
    }

    #[test]
    fn a_plain_member_sees_only_their_own_email() {
        // Another member: no email. Self: kept. A privileged viewer: kept.
        assert_eq!(profile(7, "a@x.io").redacted_for(3, false).email, None);
        assert_eq!(
            profile(7, "a@x.io").redacted_for(7, false).email.as_deref(),
            Some("a@x.io")
        );
        assert_eq!(
            profile(7, "a@x.io").redacted_for(3, true).email.as_deref(),
            Some("a@x.io")
        );
        // An unresolved viewer (user_id 0) never matches a row.
        assert_eq!(profile(0, "a@x.io").redacted_for(0, false).email, None);
    }

    #[test]
    fn a_redacted_profile_serializes_without_an_email_key() {
        let json = serde_json::to_value(profile(7, "a@x.io").redacted_for(3, false)).unwrap();
        assert!(json.get("email").is_none(), "{json}");
        let json = serde_json::to_value(profile(7, "a@x.io")).unwrap();
        assert_eq!(json["email"], "a@x.io");
    }

    #[test]
    fn the_email_query_parameter_is_not_a_filter() {
        let filters: UserFilters =
            serde_urlencoded::from_str("email=alice%40example.com&role=Admin").unwrap();
        assert_eq!(filters.role.as_deref(), Some("Admin"));
    }

    #[tokio::test]
    async fn listing_ignores_an_email_probe() {
        use backend_entities::users::ActiveModel;
        let db = backend_migration::testkit::migrated_sqlite().await;
        for (name, email) in [("alice", "alice@example.com"), ("bob", "bob@example.com")] {
            ActiveModel {
                username: Set(name.to_string()),
                email: Set(email.to_string()),
                role: Set("User".to_string()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert");
        }
        let filters: UserFilters = serde_urlencoded::from_str("email=alice%40example.com").unwrap();
        let page = UserService::new()
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &filters,
            )
            .await
            .expect("list");
        // The probe filters nothing, so it cannot be used to test whether an address exists.
        assert_eq!(page.items.len(), 2);
    }

    use super::*;
    use sea_orm::{ActiveModelTrait, ActiveValue::Set};

    #[tokio::test]
    async fn test_pagination_and_filtering() {
        let db = backend_migration::testkit::migrated_sqlite().await;

        use backend_entities::users::ActiveModel;

        let user_a = ActiveModel {
            username: Set("alice".to_string()),
            email: Set("alice@example.com".to_string()),
            role: Set("Admin".to_string()),
            ..Default::default()
        };
        user_a.insert(&db).await.expect("Failed to insert user A");

        let user_b = ActiveModel {
            username: Set("bob".to_string()),
            email: Set("bob@example.com".to_string()),
            role: Set("User".to_string()),
            ..Default::default()
        };
        user_b.insert(&db).await.expect("Failed to insert user B");

        let user_c = ActiveModel {
            username: Set("charlie".to_string()),
            email: Set("charlie@example.com".to_string()),
            role: Set("User".to_string()),
            ..Default::default()
        };
        user_c.insert(&db).await.expect("Failed to insert user C");

        let service = UserService::new();

        let page_1 = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(2),
                },
                &UserFilters::default(),
            )
            .await
            .expect("Failed to list users");

        assert_eq!(page_1.items.len(), 2);
        assert_eq!(page_1.total_items, 3);
        assert_eq!(page_1.total_pages, 2);
        assert_eq!(page_1.current_page, 1);
        assert_eq!(page_1.items[0].username, "alice");
        assert_eq!(page_1.items[1].username, "bob");

        let page_2 = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(2),
                    limit: Some(2),
                },
                &UserFilters::default(),
            )
            .await
            .expect("Failed to list users page 2");

        assert_eq!(page_2.items.len(), 1);
        assert_eq!(page_2.items[0].username, "charlie");

        let role_filter = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &UserFilters {
                    role: Some("User".to_string()),
                    ..Default::default()
                },
            )
            .await
            .expect("Failed to filter users by role");

        assert_eq!(role_filter.items.len(), 2);
        assert_eq!(role_filter.total_items, 2);
        assert_eq!(role_filter.items[0].username, "bob");
        assert_eq!(role_filter.items[1].username, "charlie");

        let name_filter = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &UserFilters {
                    username: Some("li".to_string()),
                    ..Default::default()
                },
            )
            .await
            .expect("Failed to filter users by name");

        assert_eq!(name_filter.items.len(), 2);
        assert_eq!(name_filter.items[0].username, "alice");
        assert_eq!(name_filter.items[1].username, "charlie");

        let sorted = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &UserFilters {
                    sort: Some("username".to_string()),
                    order: Some("desc".to_string()),
                    ..Default::default()
                },
            )
            .await
            .expect("Failed to sort users by username");
        let names: Vec<_> = sorted
            .items
            .iter()
            .map(|user| user.username.as_str())
            .collect();
        assert_eq!(names, vec!["charlie", "bob", "alice"]);

        let by_role = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &UserFilters {
                    sort: Some("role".to_string()),
                    order: Some("asc".to_string()),
                    ..Default::default()
                },
            )
            .await
            .expect("Failed to sort users by role");
        assert_eq!(by_role.items[0].role, "Admin");
        assert_eq!(by_role.items[0].username, "alice");

        let error = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &UserFilters {
                    sort: Some("email".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("email")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    fn first_page() -> PaginationParams {
        PaginationParams {
            page: Some(1),
            limit: Some(50),
        }
    }

    async fn seed_member(
        db: &DatabaseConnection,
        name: &str,
        role: &str,
        active: bool,
    ) -> backend_entities::users::Model {
        backend_entities::users::ActiveModel {
            username: Set(name.to_string()),
            email: Set(format!("{name}@example.test")),
            role: Set(role.to_string()),
            discord_id: Set(Some(format!("d-{name}"))),
            active: Set(active),
            left_at: Set((!active).then(|| chrono::Utc::now().into())),
            left_reason: Set((!active).then(|| "left".to_string())),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert member")
    }

    fn names(page: &PaginatedData<UserProfile>) -> Vec<&str> {
        page.items.iter().map(|u| u.username.as_str()).collect()
    }

    #[tokio::test]
    async fn listing_filters_by_guild_status_and_several_roles() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        seed_member(&db, "alice", "Officer", true).await;
        seed_member(&db, "bob", "Member", true).await;
        seed_member(&db, "carol", "Member", false).await;
        seed_member(&db, "dave", "Recruit", true).await;
        let service = UserService::new();

        let in_guild = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    status: Some("in_guild".into()),
                    ..Default::default()
                },
            )
            .await
            .expect("in guild");
        assert_eq!(names(&in_guild), vec!["alice", "bob", "dave"]);
        assert!(
            in_guild
                .items
                .iter()
                .all(|u| u.active && u.left_at.is_none())
        );

        let left = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    status: Some("left".into()),
                    ..Default::default()
                },
            )
            .await
            .expect("left");
        assert_eq!(names(&left), vec!["carol"]);
        assert!(!left.items[0].active);
        assert!(left.items[0].left_at.is_some());
        assert_eq!(left.items[0].left_reason.as_deref(), Some("left"));

        let roles = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    roles: Some("Officer, Recruit".into()),
                    ..Default::default()
                },
            )
            .await
            .expect("roles");
        assert_eq!(names(&roles), vec!["alice", "dave"]);

        let error = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    status: Some("gone".into()),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn listing_finds_members_on_an_active_trial() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let alice = seed_member(&db, "alice", "Member", true).await;
        seed_member(&db, "bob", "Member", true).await;
        let carol = seed_member(&db, "carol", "Member", true).await;
        let now: sea_orm::prelude::DateTimeWithTimeZone = chrono::Utc::now().into();
        // Alice's trial is tied to her account, Carol's only to her Discord id.
        for (discord, user_id, status) in [
            ("d-alice", Some(alice.id), "active"),
            ("d-carol", None, "active"),
            ("d-bob", None, "converted"),
        ] {
            trials::ActiveModel {
                discord_id: Set(discord.to_string()),
                user_id: Set(user_id),
                application_id: Set(None),
                username_snapshot: Set(discord.to_string()),
                ingame_name: Set(None),
                started_at: Set(now),
                ends_at: Set(now + chrono::Duration::days(14)),
                status: Set(status.to_string()),
                created_by_discord_id: Set(None),
                ended_at: Set(None),
                ended_by_discord_id: Set(None),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("insert trial");
        }
        let service = UserService::new();

        let on_trial = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    trial: Some(true),
                    trial_details: true,
                    ..Default::default()
                },
            )
            .await
            .expect("on trial");
        assert_eq!(names(&on_trial), vec!["alice", "carol"]);
        assert!(on_trial.items.iter().all(|u| u.trial_ends_at.is_some()));

        let others = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    trial: Some(false),
                    ..Default::default()
                },
            )
            .await
            .expect("not on trial");
        assert_eq!(names(&others), vec!["bob"]);

        let by_trial_end = service
            .list_users(
                &db,
                &first_page(),
                &UserFilters {
                    sort: Some("trial_ends_at".into()),
                    order: Some("asc".into()),
                    trial_details: true,
                    ..Default::default()
                },
            )
            .await
            .expect("sort by trial end");
        // Members without a trial sort last.
        assert_eq!(by_trial_end.items[2].username, "bob");
        assert_eq!(
            service
                .active_trial(&db, carol.id as u64)
                .await
                .expect("trial")
                .map(|t| t.discord_id),
            Some("d-carol".to_string())
        );
    }

    #[tokio::test]
    async fn listing_sorts_by_activity_and_pages_in_memory() {
        use backend_entities::battles_evidence::battle_player_stat;
        use backend_entities::events::{fight, fight_battle};

        let db = backend_migration::testkit::migrated_sqlite().await;
        for name in ["alice", "bob", "carol"] {
            let member = seed_member(&db, name, "Member", true).await;
            backend_entities::albion::albion_link::ActiveModel {
                discord_id: Set(member.discord_id.clone().unwrap()),
                albion_player_id: Set(format!("a-{name}")),
                albion_player_name: Set(name.to_string()),
                linked_at: Set(chrono::Utc::now().into()),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("link");
        }
        let now: sea_orm::prelude::DateTimeWithTimeZone = chrono::Utc::now().into();
        let fight = fight::ActiveModel {
            started_at: Set(now - chrono::Duration::days(1)),
            grouping_method: Set("auto".into()),
            grouping_confidence: Set(1.0),
            grouping_version: Set("v1".into()),
            needs_review: Set(false),
            created_at: Set(now),
            updated_at: Set(now),
            outcome: Set("victory".into()),
            analytics_stale: Set(false),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("fight");
        fight_battle::ActiveModel {
            fight_id: Set(fight.id),
            battle_id: Set(7),
            sequence_number: Set(1),
            created_at: Set(now),
            ..Default::default()
        }
        .insert(&db)
        .await
        .expect("segment");
        for (name, kills) in [("bob", 5), ("carol", 2)] {
            battle_player_stat::ActiveModel {
                battle_id: Set(7),
                player_key: Set(format!("name:{name}")),
                player_name: Set(name.to_string()),
                identity_source: Set("name_only".into()),
                guild_id: Set("g".into()),
                guild_name: Set("Weaklings".into()),
                is_friendly: Set(true),
                kills: Set(kills),
                deaths: Set(1),
                kill_fame: Set(100),
                death_fame: Set(0),
                item_power: Set(1300.0),
                created_at: Set(now),
                damage_done: Set(0.0),
                healing_done: Set(0.0),
                assists: Set(0),
                ..Default::default()
            }
            .insert(&db)
            .await
            .expect("line");
        }

        let page = UserService::new()
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(2),
                },
                &UserFilters {
                    sort: Some("kills".into()),
                    order: Some("desc".into()),
                    ..Default::default()
                },
            )
            .await
            .expect("sorted by kills");
        assert_eq!(page.total_items, 3);
        assert_eq!(names(&page), vec!["bob", "carol"]);
        assert_eq!(page.items[0].activity.as_ref().map(|a| a.kills), Some(5));
        assert!(sort_needs_activity(Some("kills")));
        assert!(!sort_needs_activity(Some("username")));
    }

    #[tokio::test]
    async fn create_linked_member_inserts_user_and_albion_link() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let service = UserService::new();

        let profile = service
            .create_linked_member(
                &db,
                CreateLinkedMember {
                    discord_id: "111".into(),
                    username: "nelly".into(),
                    role: "Member".into(),
                    albion_player_id: "player_1".into(),
                    albion_player_name: "Kay".into(),
                    actor_user_id: None,
                },
            )
            .await
            .expect("create");

        assert_eq!(profile.username, "Kay");
        assert_eq!(profile.role, "Member");
        assert_eq!(profile.email, Some(provisional_discord_email("111")));

        let found_by_albion_name = service
            .list_users(
                &db,
                &PaginationParams {
                    page: Some(1),
                    limit: Some(10),
                },
                &UserFilters {
                    username: Some("kay".into()),
                    ..Default::default()
                },
            )
            .await
            .expect("search by linked Albion name");
        assert_eq!(found_by_albion_name.total_items, 1);
        assert_eq!(found_by_albion_name.items[0].username, "Kay");

        let again = service
            .create_linked_member(
                &db,
                CreateLinkedMember {
                    discord_id: "111".into(),
                    username: "nelly".into(),
                    role: "Member".into(),
                    albion_player_id: "player_2".into(),
                    albion_player_name: "Other".into(),
                    actor_user_id: None,
                },
            )
            .await;
        assert!(matches!(again, Err(AppError::Conflict(_))));
    }

    #[tokio::test]
    async fn create_linked_member_rejects_claimed_albion_character() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let service = UserService::new();
        service
            .create_linked_member(
                &db,
                CreateLinkedMember {
                    discord_id: "111".into(),
                    username: "one".into(),
                    role: "Member".into(),
                    albion_player_id: "player_1".into(),
                    albion_player_name: "Kay".into(),
                    actor_user_id: None,
                },
            )
            .await
            .expect("first");

        let result = service
            .create_linked_member(
                &db,
                CreateLinkedMember {
                    discord_id: "222".into(),
                    username: "two".into(),
                    role: "Member".into(),
                    albion_player_id: "player_1".into(),
                    albion_player_name: "Kay".into(),
                    actor_user_id: None,
                },
            )
            .await;
        assert!(matches!(result, Err(AppError::Conflict(_))));
    }
}
