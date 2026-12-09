//! `Battles` service logic module.
//!
//! `BattlesService` wraps [`AlbionBbService`] and scopes it to the configured
//! Weaklings guild. Provides the three operations the frontend needs:
//! paginated battle list, single-battle detail (battle + kills combined), and
//! the `/me` endpoint filtered by the calling user's linked Albion character.

use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait, QueryFilter,
    Set, TransactionTrait,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

use crate::economy;
use crate::enemies;
use crate::fight_analytics;
use crate::fingerprints;
use backend_albion_data::albionbb::client::{AlbionBbBattlesFilters, AlbionBbKillEvent};
use backend_albion_data::albionbb::service::{AlbionBbService, GuildCatalogQuery};
use backend_albion_data::albiondata::client::AlbionDataMarketPrice;
use backend_albion_data::albiondata::service::AlbionDataService;
use backend_core::albion_common::FriendlySide;
use backend_core::errors::AppError;
use backend_core::pagination::{
    PaginatedData, PaginationParams, SortOrder, paginate_vec, resolve_sort_key,
};
use backend_entities::events::{fight, fight_battle};
use backend_identity::albion::service::AlbionLinkService;

use super::models::{
    BattleDetail, BattleFightMetadata, BattleGuildSummary, BattleKillEvent, BattleSummary,
    LinkedEvent,
};
use super::outcome::{self, BattleOutcome, GuildLine};
use super::{evidence, evidence_writer};
use crate::battles::roles::{RoleClassifier, stamp_player_roles};
use backend_entities::battles::{
    ActiveModel as GuildBattleSnapshotActiveModel, BattleLossEstimate,
    Column as GuildBattleSnapshotColumn, Entity as GuildBattleSnapshotEntity, GuildLossEstimate,
    PlayerLossEstimate,
};

/// Upper bound on how many upstream battle-list pages `/me` will scan before
/// giving up. Keeps the endpoint from scanning `AlbionBB`'s entire history.
const MY_BATTLES_MAX_UPSTREAM_PAGES: u64 = 5;

/// Minimum number of players from the configured guild required for a battle to
/// be considered relevant to the Weaklings wrapper. `1` means any battle with
/// at least one Weaklings participant is included.
const DEFAULT_MIN_GUILD_PLAYERS: i64 = 1;

/// `AlbionBB` has no sort API, so we hydrate several recent pages and page/sort locally.
const GUILD_CATALOG_MAX_PAGES: u64 = 20;
const LOSS_ESTIMATE_LOCATIONS: &str =
    "Caerleon,Bridgewatch,Fort Sterling,Lymhurst,Martlock,Thetford,Brecilien";

/// Service exposing guild-scoped battle operations.
#[derive(Clone)]
pub struct BattlesService {
    albionbb: AlbionBbService,
    guild_id: String,
    /// Our guild plus its allies, used to classify outcomes the same way the
    /// Fight resolver and the event linker do.
    side: FriendlySide,
    server: Option<String>,
}

impl BattlesService {
    #[must_use]
    pub fn new(
        albionbb: AlbionBbService,
        guild_id: String,
        allied_guild_ids: &[String],
        allied_guild_names: &[String],
        server: String,
    ) -> Self {
        Self {
            side: FriendlySide::new(&guild_id, allied_guild_ids, allied_guild_names),
            albionbb,
            guild_id,
            server: if server.is_empty() {
                None
            } else {
                Some(server)
            },
        }
    }

    /// Guild-scoped copy. The battle catalog cache lives in the shared
    /// [`AlbionBbService`] and is keyed by guild, so scoped copies never mix
    /// tenants' battles.
    #[must_use]
    pub fn for_scope(&self, scope: &backend_identity::albion_scope::AlbionScope) -> Self {
        Self::new(
            self.albionbb.clone(),
            scope.guild_id.clone(),
            &scope.allied_guild_ids,
            &scope.allied_guild_names,
            scope.server(),
        )
    }

    /// Lists recent battles of the configured guild.
    ///
    /// `AlbionBB` cannot sort or search, so we hydrate a short catalog of recent
    /// pages, cache it, then filter/sort/paginate in memory.
    #[allow(clippy::too_many_arguments)]
    pub async fn list_guild_battles(
        &self,
        db: &DatabaseConnection,
        min_players: Option<i64>,
        pagination: &PaginationParams,
        search: Option<&str>,
        sort: Option<&str>,
        order: SortOrder,
        outcome: Option<&str>,
    ) -> Result<PaginatedData<BattleSummary>, AppError> {
        let min_players = min_players.unwrap_or(10);
        let catalog = self.guild_catalog(min_players).await?;
        let mut page = filter_sort_page_battles(
            catalog, &self.side, search, outcome, sort, order, pagination,
        )?;
        self.hydrate_page(&mut page.items).await;
        self.stamp_outcomes(&mut page.items);
        if let Err(error) = attach_fight_metadata(db, &mut page.items).await {
            tracing::warn!(error = %error, "failed to attach canonical Fight metadata to battle list");
        }
        Ok(page)
    }

    /// Ids of every battle in the guild's cached catalog, newest first.
    ///
    /// Unlike [`Self::list_guild_battles`] this fetches no per-battle detail, so the sync
    /// worker can find older battles that were never stored without hydrating a whole page.
    pub async fn catalog_battle_ids(&self) -> Result<Vec<i64>, AppError> {
        let mut catalog = self.guild_catalog(10).await?;
        catalog.sort_by(|a, b| b.start_time.cmp(&a.start_time));
        Ok(catalog.into_iter().map(|battle| battle.battle_id).collect())
    }

    /// Re-derives a stored battle's enemy facts, loss estimate and fight statistics from the
    /// evidence already persisted for it, without calling `AlbionBB`.
    ///
    /// The battle-sync worker runs this over battles stored before a derivation fix, so their
    /// Intel figures are corrected in place.
    ///
    /// # Errors
    /// Returns the first failing step, so the caller can retry the battle later.
    /// Rebuilds a stored battle's evidence rows from its snapshot JSON with the current role
    /// table and killer rule. A snapshot whose JSON no longer parses is left as it is.
    async fn renormalize_evidence(
        &self,
        db: &DatabaseConnection,
        snapshot: &backend_entities::battles::Model,
    ) -> Result<(), AppError> {
        let parsed = (
            serde_json::from_str::<Vec<BattleGuildSummary>>(&snapshot.guilds_json),
            serde_json::from_str::<Vec<backend_entities::battles::BattlePlayer>>(
                &snapshot.players_json,
            ),
            serde_json::from_str::<Vec<BattleKillEvent>>(&snapshot.kills_json),
        );
        let (Ok(guilds), Ok(players), Ok(kills)) = parsed else {
            tracing::warn!(
                battle_id = snapshot.battle_id,
                "stored snapshot does not parse, evidence kept as it is"
            );
            return Ok(());
        };
        let classifier = RoleClassifier::load(db).await?;
        let normalized = evidence::normalize(&guilds, &players, &kills, &self.side, &classifier);
        evidence_writer::persist_evidence(db, snapshot.battle_id, &normalized).await
    }

    pub async fn rederive_stored_battle(
        &self,
        db: &DatabaseConnection,
        battle_id: i64,
        albiondata: &AlbionDataService,
    ) -> Result<(), AppError> {
        use backend_entities::battles_evidence::{
            battle_guild_stat, battle_kill, battle_player_stat,
        };

        let Some(snapshot) = GuildBattleSnapshotEntity::find()
            .filter(GuildBattleSnapshotColumn::BattleId.eq(battle_id))
            .one(db)
            .await?
        else {
            return Err(AppError::NotFound(format!(
                "battle {battle_id} is not stored"
            )));
        };
        // Evidence first: roles and credited killers are derived from the snapshot's kill feed,
        // so a change to either rule reaches stored battles without fetching them again.
        self.renormalize_evidence(db, &snapshot).await?;
        let guilds = battle_guild_stat::Entity::find()
            .filter(battle_guild_stat::Column::BattleId.eq(battle_id))
            .all(db)
            .await?;
        let players = battle_player_stat::Entity::find()
            .filter(battle_player_stat::Column::BattleId.eq(battle_id))
            .all(db)
            .await?;
        let kills = battle_kill::Entity::find()
            .filter(battle_kill::Column::BattleId.eq(battle_id))
            .all(db)
            .await?;

        let guild_sources: Vec<_> = guilds
            .iter()
            .map(|guild| enemies::aggregate::GuildStatSource {
                guild_id: guild.guild_id.clone(),
                guild_name: guild.guild_name.clone(),
                alliance_id: guild.alliance_id.clone(),
                alliance_name: guild.alliance_name.clone(),
                is_friendly: guild.is_friendly,
            })
            .collect();
        let player_sources: Vec<_> = players
            .iter()
            .map(|player| enemies::aggregate::PlayerStatSource {
                player_key: player.player_key.clone(),
                player_id: player.player_id.clone(),
                player_name: player.player_name.clone(),
                identity_source: if player.identity_source == "player_id" {
                    "player_id"
                } else {
                    "name_only"
                },
                guild_id: player.guild_id.clone(),
                guild_name: player.guild_name.clone(),
                is_friendly: player.is_friendly,
                role: player.role.clone(),
                main_hand_item_id: player.main_hand_item_id.clone(),
                item_power: player.item_power,
            })
            .collect();
        let kill_sources: Vec<_> = kills
            .iter()
            .map(|kill| enemies::aggregate::KillSource {
                killer_player_key: kill.killer_player_key.clone(),
                killer_guild_id: kill.killer_guild_id.clone(),
                killer_guild_name: kill.killer_guild_name.clone(),
                victim_player_key: kill.victim_player_key.clone(),
                victim_guild_id: kill.victim_guild_id.clone(),
                victim_guild_name: kill.victim_guild_name.clone(),
            })
            .collect();
        let facts = enemies::aggregate::aggregate_battle(
            &guild_sources,
            &player_sources,
            &kill_sources,
            &self.side,
        );
        enemies::writer::persist_enemy_facts(db, battle_id, snapshot.start_time, &facts).await?;

        // Pricing is the step that fails (a rate-limited public API). The fight statistics are
        // recomputed either way, so their other corrections land now; the pricing error is
        // returned afterwards so the caller tries this battle again.
        let priced = economy::writer::persist_battle_loss_estimate(
            db,
            albiondata,
            battle_id,
            &self.side,
            self.server.as_deref(),
        )
        .await;

        if let Some(segment) = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(battle_id))
            .one(db)
            .await?
        {
            fight_analytics::writer::recompute_fight_analytics(db, segment.fight_id).await?;
        }
        priced
    }

    /// Hydrates up to [`GUILD_CATALOG_MAX_PAGES`] of recent guild battles.
    ///
    /// Uses `AlbionBB` list payloads only. The shared catalog cache serves
    /// repeated list views and sync ticks within its TTL. Per-battle detail is
    /// fetched later for the visible page so search/sort can cover the catalog
    /// without N detail calls per list page.
    async fn guild_catalog(&self, min_players: i64) -> Result<Vec<BattleSummary>, AppError> {
        let query = GuildCatalogQuery {
            guild_id: self.guild_id.clone(),
            min_players,
            min_guild_players: DEFAULT_MIN_GUILD_PLAYERS,
            max_pages: GUILD_CATALOG_MAX_PAGES,
        };
        let catalog = self
            .albionbb
            .guild_battle_catalog(self.server.as_deref(), &query)
            .await?;
        Ok(catalog.iter().cloned().map(BattleSummary::from).collect())
    }

    /// Enriches the visible page with single-battle detail (guild kills/deaths).
    async fn hydrate_page(&self, items: &mut [BattleSummary]) {
        for item in items.iter_mut() {
            match self
                .albionbb
                .get_battle(self.server.as_deref(), item.battle_id)
                .await
            {
                Ok(detail) => *item = BattleSummary::from_detail(&detail),
                Err(error) => {
                    tracing::warn!(
                        battle_id = item.battle_id,
                        error = %error,
                        "failed to hydrate guild battle summary"
                    );
                }
            }
        }
    }

    /// Stamps each summary with the shared outcome verdict.
    ///
    /// Runs after hydration, because [`Self::hydrate_page`] replaces each item
    /// with a freshly converted summary and would otherwise drop the field.
    fn stamp_outcomes(&self, items: &mut [BattleSummary]) {
        for item in items {
            let verdict =
                outcome::battle_outcome(&guild_lines(&item.guilds), item.total_fame, &self.side);
            item.outcome = Some(verdict.outcome);
            stamp_summary_sides(&mut item.guilds, &self.side);
        }
    }

    /// Fetches full detail for a battle (battle + kills combined), cached
    /// server-side by the underlying `AlbionBB` service.
    pub async fn get_battle_detail(&self, battle_id: i64) -> Result<BattleDetail, AppError> {
        let detail = self
            .albionbb
            .get_battle(self.server.as_deref(), battle_id)
            .await?;
        let kills = self
            .albionbb
            .get_battle_kills(self.server.as_deref(), battle_id)
            .await?;
        let mut battle = BattleDetail::from_upstream(&detail, &kills);
        stamp_detail_sides(&mut battle, &self.side);
        Ok(battle)
    }

    /// Fetches battle detail and enriches it with Albion Data loss estimates.
    ///
    /// The kill feed carries victim equipment in the preserved raw JSON. We price those item types
    /// in one batched Albion Data call and then roll losses up by player and guild. If Albion Data
    /// is unavailable, the caller still receives the full battle with an empty estimate instead of
    /// losing the analytics page.
    ///
    /// Long by line count rather than by complexity: it is a sequence of independent, best-effort
    /// telemetry persistence steps (snapshot, evidence, enemy identity, equipment fingerprints)
    /// after the core fetch, each already documented at its own call site — splitting it into
    /// helpers would only scatter that step-by-step narrative this function exists to keep
    /// readable in one place, the same tradeoff `evidence_writer::persist_evidence` makes.
    #[allow(clippy::too_many_lines)]
    pub async fn get_battle_detail_with_losses(
        &self,
        db: &DatabaseConnection,
        battle_id: i64,
        albiondata: &AlbionDataService,
    ) -> Result<BattleDetail, AppError> {
        let detail = self
            .albionbb
            .get_battle(self.server.as_deref(), battle_id)
            .await?;
        let kills = self
            .albionbb
            .get_battle_kills(self.server.as_deref(), battle_id)
            .await?;
        let mut battle = BattleDetail::from_upstream(&detail, &kills);
        battle.summary.outcome = Some(
            outcome::battle_outcome(
                &guild_lines(&battle.summary.guilds),
                battle.summary.total_fame,
                &self.side,
            )
            .outcome,
        );
        let loss_scope = LossEstimateScope::from_battle(&self.guild_id, &detail.summary.guilds);
        battle.estimated_losses = estimate_losses(albiondata, &kills, &loss_scope)
            .await
            .unwrap_or_default();
        battle.linked_event = match find_linked_event(db, battle_id).await {
            Ok(linked_event) => linked_event,
            Err(error) => {
                tracing::warn!(battle_id, error = %error, "failed to resolve linked event for battle");
                None
            }
        };
        if let Err(error) = persist_battle_snapshot(db, &battle).await {
            tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to persist guild battle snapshot");
        }

        // Best-effort, additive telemetry: normalizes and persists the same
        // battle into the queryable evidence tables. Deliberately independent
        // of the snapshot persistence above — a bug here must never affect
        // this method's return value.
        let classifier = match RoleClassifier::load(db).await {
            Ok(classifier) => classifier,
            Err(error) => {
                tracing::warn!(battle_id, error = %error, "failed to load role classifier, falling back to heuristic-only classification");
                RoleClassifier::default()
            }
        };
        let normalized = evidence::normalize(
            &battle.summary.guilds,
            &battle.players,
            &battle.kills,
            &self.side,
            &classifier,
        );
        if let Err(error) =
            evidence_writer::persist_evidence(db, battle.summary.battle_id, &normalized).await
        {
            tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to persist normalized battle evidence");
        }

        // Best-effort, additive telemetry: aggregates the same normalized
        // evidence into the enemy identity layer (`enemy_guilds`,
        // `enemy_players`, `enemy_player_battles`). Deliberately independent
        // of the evidence persistence above — a bug here must never affect
        // this method's return value.
        let guild_sources: Vec<enemies::aggregate::GuildStatSource> = normalized
            .guilds
            .iter()
            .map(|guild| enemies::aggregate::GuildStatSource {
                guild_id: guild.guild_id.clone(),
                guild_name: guild.guild_name.clone(),
                alliance_id: guild.alliance_id.clone(),
                alliance_name: guild.alliance_name.clone(),
                is_friendly: guild.is_friendly,
            })
            .collect();
        let player_sources: Vec<enemies::aggregate::PlayerStatSource> = normalized
            .players
            .iter()
            .map(|player| enemies::aggregate::PlayerStatSource {
                player_key: player.player_key.clone(),
                player_id: player.player_id.clone(),
                player_name: player.player_name.clone(),
                identity_source: player.identity_source,
                guild_id: player.guild_id.clone(),
                guild_name: player.guild_name.clone(),
                is_friendly: player.is_friendly,
                role: player.role.clone(),
                main_hand_item_id: player.main_hand_item_id.clone(),
                item_power: player.item_power,
            })
            .collect();
        let kill_sources: Vec<enemies::aggregate::KillSource> = normalized
            .kills
            .iter()
            .map(|kill| enemies::aggregate::KillSource {
                killer_player_key: kill.killer_player_key.clone(),
                killer_guild_id: kill.killer_guild_id.clone(),
                killer_guild_name: kill.killer_guild_name.clone(),
                victim_player_key: kill.victim_player_key.clone(),
                victim_guild_id: kill.victim_guild_id.clone(),
                victim_guild_name: kill.victim_guild_name.clone(),
            })
            .collect();
        let enemy_facts = enemies::aggregate::aggregate_battle(
            &guild_sources,
            &player_sources,
            &kill_sources,
            &self.side,
        );
        match chrono::DateTime::parse_from_rfc3339(&battle.summary.start_time) {
            Ok(occurred_at) => {
                if let Err(error) = enemies::writer::persist_enemy_facts(
                    db,
                    battle.summary.battle_id,
                    occurred_at,
                    &enemy_facts,
                )
                .await
                {
                    tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to persist enemy identity facts");
                }

                // Best-effort, additive telemetry: computes and persists
                // equipment fingerprints (`loadout_fingerprints`,
                // `battle_loadout_observations`) for this battle's
                // participants. Deliberately independent of the persistence
                // steps above — a bug here must never affect this method's
                // return value.
                if let Err(error) = fingerprints::writer::persist_battle_fingerprints(
                    db,
                    battle.summary.battle_id,
                    occurred_at,
                    &classifier,
                )
                .await
                {
                    tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to persist battle equipment fingerprints");
                }

                // Best-effort, additive telemetry: prices this battle's
                // already-persisted victim evidence into a silver-loss
                // estimate (`battle_loss_estimates`). Deliberately
                // independent of the persistence steps above — a bug here
                // must never affect this method's return value.
                if let Err(error) = economy::writer::persist_battle_loss_estimate(
                    db,
                    albiondata,
                    battle.summary.battle_id,
                    &self.side,
                    self.server.as_deref(),
                )
                .await
                {
                    tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to persist battle loss estimate");
                }

                // Best-effort, additive telemetry: recomputes the canonical
                // Fight's aggregated outcome/stats (`fights.outcome`,
                // `fight_stats`) now that this battle segment's evidence and
                // loss estimate are persisted. Deliberately independent of
                // the persistence steps above — a bug here must never affect
                // this method's return value. A battle that has never been
                // grouped into a fight is a normal, common state (not every
                // battle a Weaklings member fought in is part of a tracked
                // Fight), so that case is silent rather than warned about.
                match fight_battle::Entity::find()
                    .filter(fight_battle::Column::BattleId.eq(battle.summary.battle_id))
                    .one(db)
                    .await
                {
                    Ok(Some(fight_battle_row)) => {
                        if let Err(error) = fight_analytics::writer::recompute_fight_analytics(
                            db,
                            fight_battle_row.fight_id,
                        )
                        .await
                        {
                            tracing::warn!(battle_id = battle.summary.battle_id, fight_id = fight_battle_row.fight_id, error = %error, "failed to recompute fight analytics");
                        }
                    }
                    Ok(None) => {}
                    Err(error) => {
                        tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to resolve fight for battle, skipping fight analytics recompute");
                    }
                }
            }
            Err(error) => {
                tracing::warn!(battle_id = battle.summary.battle_id, error = %error, "failed to parse battle start_time, skipping enemy identity persistence");
            }
        }

        // After persistence on purpose: the side flags describe the requesting
        // tenant and are re-stamped on every read, never stored in the snapshot.
        stamp_detail_sides(&mut battle, &self.side);
        stamp_player_roles(&mut battle.players, &battle.kills, &classifier);
        Ok(battle)
    }

    /// Lists battles the calling user participated in.
    ///
    /// Pages through the configured guild's battles (capped at
    /// `MY_BATTLES_MAX_UPSTREAM_PAGES` upstream pages), fetches each battle's
    /// detail, and keeps only those whose players list contains the linked
    /// Albion player name. `AlbionBB`'s battle-detail player list currently does
    /// not expose the player id, so name matching is the most reliable signal
    /// available here. The resulting set is paginated locally.
    #[allow(clippy::too_many_arguments)]
    pub async fn list_my_battles(
        &self,
        db: &DatabaseConnection,
        discord_id: &str,
        pagination: &PaginationParams,
        search: Option<&str>,
        sort: Option<&str>,
        order: SortOrder,
        outcome: Option<&str>,
    ) -> Result<PaginatedData<BattleSummary>, AppError> {
        let link = AlbionLinkService::new()
            .get_link_for_discord_user(db, discord_id)
            .await?
            .ok_or_else(|| {
                AppError::Validation(
                    "Albion character not linked — visit Profile to link first.".to_string(),
                )
            })?;

        let linked_name = link.albion_player_name.to_lowercase();
        let mut matched: Vec<BattleSummary> = Vec::new();
        for upstream_page in 1..=MY_BATTLES_MAX_UPSTREAM_PAGES {
            let filters = AlbionBbBattlesFilters {
                search: None,
                guild_id: Some(self.guild_id.clone()),
                min_players: Some(10),
                min_guild_players: Some(DEFAULT_MIN_GUILD_PLAYERS),
                page: Some(upstream_page),
            };
            let (raw_battles, meta) = self
                .albionbb
                .get_battles(self.server.as_deref(), &filters)
                .await?;

            for raw in &raw_battles {
                // The list call above just cached every battle's detail.
                let detail = self
                    .albionbb
                    .get_battle(self.server.as_deref(), raw.id)
                    .await?;
                if detail
                    .players
                    .iter()
                    .any(|p| p.name.to_lowercase() == linked_name)
                {
                    matched.push(BattleSummary::from(&detail.summary));
                }
            }
            if meta.exhausted {
                break;
            }
        }

        let mut page = filter_sort_page_battles(
            matched, &self.side, search, outcome, sort, order, pagination,
        )?;
        self.stamp_outcomes(&mut page.items);
        Ok(page)
    }
}

/// Marks which guilds of a battle fight on the tenant's side.
///
/// The one place "ours" is decided for battle summaries; clients render the
/// flags instead of comparing names.
fn stamp_summary_sides(guilds: &mut [BattleGuildSummary], side: &FriendlySide) {
    for guild in guilds {
        guild.is_own = side.is_own(&guild.id);
        guild.is_friendly = guild.is_own || side.contains(&guild.id, &guild.name);
    }
}

/// Stamps guilds, players and kill participants of a battle detail.
///
/// `AlbionBB` rarely exposes a player's guild id, so players and kill
/// participants are matched through the battle's own guild rows.
fn stamp_detail_sides(battle: &mut BattleDetail, side: &FriendlySide) {
    stamp_summary_sides(&mut battle.summary.guilds, side);
    let battle_side = side.for_battle(
        battle
            .summary
            .guilds
            .iter()
            .map(|guild| (guild.id.as_str(), guild.name.as_str())),
    );
    for player in &mut battle.players {
        player.is_friendly = battle_side.contains(&player.guild_id, &player.guild_name);
    }
    for kill in &mut battle.kills {
        for participant in [&mut kill.killer, &mut kill.victim] {
            participant.is_friendly = battle_side.contains(
                participant.guild_id.as_deref().unwrap_or_default(),
                participant.guild_name.as_deref().unwrap_or_default(),
            );
        }
    }
}

fn battle_deaths(battle: &BattleSummary) -> i64 {
    battle.guilds.iter().map(|guild| guild.deaths).sum()
}

/// Classifies a battle through the shared rule in [`crate::battles::outcome`].
///
/// This used to carry its own fame thresholds, which disagreed with both the
/// Fight resolver and the browser. It now only adapts the summary shape.
pub fn battle_outcome(battle: &BattleSummary, side: &FriendlySide) -> BattleOutcome {
    outcome::battle_outcome(&guild_lines(&battle.guilds), battle.total_fame, side).outcome
}

/// Borrows a battle's guild rows in the shape the outcome rule expects.
fn guild_lines(guilds: &[BattleGuildSummary]) -> Vec<GuildLine<'_>> {
    guilds
        .iter()
        .map(|guild| GuildLine {
            id: &guild.id,
            name: &guild.name,
            kills: guild.kills,
            deaths: guild.deaths,
            kill_fame: guild.kill_fame,
            winner: guild.winner,
        })
        .collect()
}

fn battle_matches_search(battle: &BattleSummary, query: &str) -> bool {
    if battle.battle_id.to_string().contains(query) {
        return true;
    }
    battle.guilds.iter().any(|guild| {
        guild.name.to_lowercase().contains(query)
            || guild
                .alliance_name
                .as_deref()
                .is_some_and(|name| name.to_lowercase().contains(query))
    })
}

fn filter_sort_page_battles(
    mut items: Vec<BattleSummary>,
    side: &FriendlySide,
    search: Option<&str>,
    outcome_filter: Option<&str>,
    sort: Option<&str>,
    order: SortOrder,
    pagination: &PaginationParams,
) -> Result<PaginatedData<BattleSummary>, AppError> {
    if let Some(query) = search.map(str::trim).filter(|value| !value.is_empty()) {
        let query = query.to_lowercase();
        items.retain(|battle| battle_matches_search(battle, &query));
    }
    if let Some(raw) = outcome_filter
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let wanted = BattleOutcome::from_query(raw).ok_or_else(|| {
            AppError::Validation(format!(
                "Unsupported outcome filter '{raw}'. Use victory, defeat, draw (contested) or unknown."
            ))
        })?;
        items.retain(|battle| battle_outcome(battle, side) == wanted);
    }

    let sort_key = resolve_sort_key(
        sort,
        &[
            ("start_time", "start_time"),
            ("time", "start_time"),
            ("fame", "fame"),
            ("kills", "kills"),
            ("deaths", "deaths"),
            ("players", "players"),
            ("id", "id"),
            ("outcome", "outcome"),
        ],
        "start_time",
    )?;
    items.sort_by(|left, right| {
        let ordering = match sort_key {
            "fame" => left.total_fame.cmp(&right.total_fame),
            "kills" => left.total_kills.cmp(&right.total_kills),
            "deaths" => battle_deaths(left).cmp(&battle_deaths(right)),
            "players" => left.total_players.cmp(&right.total_players),
            "id" => left.battle_id.cmp(&right.battle_id),
            "outcome" => battle_outcome(left, side)
                .as_str()
                .cmp(battle_outcome(right, side).as_str()),
            _ => left.start_time.cmp(&right.start_time),
        };
        match order {
            SortOrder::Asc => ordering,
            SortOrder::Desc => ordering.reverse(),
        }
    });
    Ok(paginate_vec(items, pagination))
}

#[cfg(test)]
mod filter_tests {
    use super::{battle_outcome, filter_sort_page_battles};
    use crate::battles::models::{BattleFightMetadata, BattleGuildSummary, BattleSummary};
    use crate::battles::outcome::BattleOutcome;
    use backend_core::albion_common::FriendlySide;
    use backend_core::pagination::{PaginationParams, SortOrder};

    fn our_side(guild_id: &str) -> FriendlySide {
        FriendlySide::new(guild_id, &[], &[])
    }

    fn guild(
        id: &str,
        name: &str,
        kills: i64,
        deaths: i64,
        fame: i64,
        winner: bool,
    ) -> BattleGuildSummary {
        BattleGuildSummary {
            id: id.to_string(),
            name: name.to_string(),
            alliance_name: None,
            alliance_id: None,
            players: 20,
            kills,
            deaths,
            kill_fame: fame,
            winner,
            average_item_power: 0.0,
            is_friendly: false,
            is_own: false,
        }
    }

    fn battle(id: i64, start: &str, fame: i64, guilds: Vec<BattleGuildSummary>) -> BattleSummary {
        BattleSummary {
            battle_id: id,
            start_time: start.to_string(),
            end_time: start.to_string(),
            total_players: guilds.iter().map(|g| g.players).sum(),
            total_kills: guilds.iter().map(|g| g.kills).sum(),
            total_fame: fame,
            guilds,
            fight: None,
            outcome: None,
        }
    }

    #[test]
    fn omits_fight_metadata_for_unmapped_battles() {
        let battle = battle(1, "2026-01-01T00:00:00Z", 100, vec![]);
        let serialized = serde_json::to_value(battle).expect("battle summary serializes");
        assert!(serialized.get("fight").is_none());
    }

    #[test]
    fn serializes_canonical_fight_metadata_for_mapped_battles() {
        let mut battle = battle(1, "2026-01-01T00:00:00Z", 100, vec![]);
        battle.fight = Some(BattleFightMetadata {
            fight_id: 42,
            grouping_method: "automatic".to_string(),
            needs_review: true,
            sequence_number: 2,
        });

        let serialized = serde_json::to_value(battle).expect("battle summary serializes");
        assert_eq!(
            serialized.get("fight"),
            Some(&serde_json::json!({
                "fight_id": 42,
                "grouping_method": "automatic",
                "needs_review": true,
                "sequence_number": 2,
            }))
        );
    }

    #[test]
    fn filters_by_search_and_sorts_by_fame() {
        let ours = "g1";
        let items = vec![
            battle(
                1,
                "2026-01-01T00:00:00Z",
                100,
                vec![guild(ours, "Weaklings", 10, 2, 80, true)],
            ),
            battle(
                2,
                "2026-01-02T00:00:00Z",
                500,
                vec![
                    guild(ours, "Weaklings", 1, 8, 10, false),
                    guild("g2", "Enemy", 8, 1, 400, true),
                ],
            ),
        ];
        let page = filter_sort_page_battles(
            items,
            &our_side(ours),
            Some("enemy"),
            None,
            Some("fame"),
            SortOrder::Desc,
            &PaginationParams {
                page: Some(1),
                limit: Some(10),
            },
        )
        .unwrap();
        assert_eq!(page.total_items, 1);
        assert_eq!(page.items[0].battle_id, 2);
        assert_eq!(
            battle_outcome(&page.items[0], &our_side(ours)),
            BattleOutcome::Defeat
        );
    }

    /// `contested` was the previous vocabulary for a draw; existing links and
    /// bookmarks must keep filtering.
    #[test]
    fn the_outcome_filter_still_accepts_contested() {
        let ours = "g1";
        let items = vec![battle(
            1,
            "2026-01-01T00:00:00Z",
            1_000,
            vec![
                guild(ours, "Weaklings", 5, 5, 350, false),
                guild("g2", "Enemy", 5, 5, 650, false),
            ],
        )];
        let page = filter_sort_page_battles(
            items,
            &our_side(ours),
            None,
            Some("contested"),
            None,
            SortOrder::Desc,
            &PaginationParams {
                page: Some(1),
                limit: Some(10),
            },
        )
        .unwrap();
        assert_eq!(page.total_items, 1);
    }

    #[test]
    fn an_unsupported_outcome_filter_is_rejected() {
        let error = filter_sort_page_battles(
            vec![],
            &our_side("g1"),
            None,
            Some("glorious"),
            None,
            SortOrder::Desc,
            &PaginationParams {
                page: Some(1),
                limit: Some(10),
            },
        )
        .unwrap_err();
        assert!(matches!(
            error,
            backend_core::errors::AppError::Validation(_)
        ));
    }
}

/// Attaches canonical Fight metadata to mapped battles in a visible list page.
async fn attach_fight_metadata(
    db: &DatabaseConnection,
    items: &mut [BattleSummary],
) -> Result<(), AppError> {
    let battle_ids = items.iter().map(|item| item.battle_id).collect::<Vec<_>>();
    if battle_ids.is_empty() {
        return Ok(());
    }

    let segments = fight_battle::Entity::find()
        .filter(fight_battle::Column::BattleId.is_in(battle_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?;
    if segments.is_empty() {
        return Ok(());
    }

    let fight_ids = segments
        .iter()
        .map(|segment| segment.fight_id)
        .collect::<Vec<_>>();
    let fights_by_id = fight::Entity::find()
        .filter(fight::Column::Id.is_in(fight_ids))
        .all(db)
        .await
        .map_err(AppError::Database)?
        .into_iter()
        .map(|canonical_fight| (canonical_fight.id, canonical_fight))
        .collect::<HashMap<_, _>>();

    let metadata_by_battle = segments
        .into_iter()
        .filter_map(|segment| {
            let canonical_fight = fights_by_id.get(&segment.fight_id)?;
            Some((
                segment.battle_id,
                BattleFightMetadata {
                    fight_id: canonical_fight.id,
                    grouping_method: canonical_fight.grouping_method.clone(),
                    needs_review: canonical_fight.needs_review,
                    sequence_number: segment.sequence_number,
                },
            ))
        })
        .collect::<HashMap<_, _>>();

    for item in items {
        item.fight = metadata_by_battle.get(&item.battle_id).cloned();
    }
    Ok(())
}

/// Persists the enriched battle payload for future local analytics.
async fn persist_battle_snapshot(
    db: &DatabaseConnection,
    battle: &BattleDetail,
) -> Result<(), AppError> {
    let existing = GuildBattleSnapshotEntity::find()
        .filter(GuildBattleSnapshotColumn::BattleId.eq(battle.summary.battle_id))
        .one(db)
        .await
        .map_err(AppError::Database)?;
    let start_time = chrono::DateTime::parse_from_rfc3339(&battle.summary.start_time)
        .map_err(|error| AppError::Validation(format!("Invalid battle start time: {error}")))?;
    let end_time = chrono::DateTime::parse_from_rfc3339(&battle.summary.end_time).ok();

    let mut row: GuildBattleSnapshotActiveModel =
        existing.map_or_else(Default::default, Into::into);
    row.battle_id = Set(battle.summary.battle_id);
    row.start_time = Set(start_time);
    row.end_time = Set(end_time);
    row.total_players = Set(battle.summary.total_players);
    row.total_kills = Set(battle.summary.total_kills);
    row.total_fame = Set(battle.summary.total_fame);
    row.guilds_json = Set(serialize_snapshot(&battle.summary.guilds)?);
    row.players_json = Set(serialize_snapshot(&battle.players)?);
    row.kills_json = Set(serialize_snapshot(&battle.kills)?);
    row.losses_json = Set(serialize_snapshot(&battle.estimated_losses)?);
    row.fetched_at = Set(chrono::Utc::now().into());
    row.save(db).await.map_err(AppError::Database)?;
    ensure_canonical_fight(db, battle, start_time, end_time).await
}

/// Attaches `event_id` to `fight_id` if it isn't attributed to an event yet.
async fn attach_event_to_fight<C: ConnectionTrait>(
    db: &C,
    fight_id: i64,
    event_id: Option<i64>,
) -> Result<(), AppError> {
    let Some(event_id) = event_id else {
        return Ok(());
    };
    let existing = fight::Entity::find_by_id(fight_id)
        .one(db)
        .await
        .map_err(AppError::Database)?
        .ok_or_else(|| AppError::Internal(format!("Fight {fight_id} not found")))?;
    if existing.event_id.is_none() {
        let mut active: fight::ActiveModel = existing.into();
        active.event_id = Set(Some(event_id));
        active.updated_at = Set(chrono::Utc::now().into());
        active.update(db).await.map_err(AppError::Database)?;
    }
    Ok(())
}

/// Creates the canonical Fight for a hydrated Battle when it is first seen.
/// An Event can attach this initially unattributed Fight later without creating
/// a second membership for the same upstream Battle.
///
/// Runs the check-then-insert in a transaction and guards the insert against
/// `idx_fight_battles_battle_unique`: two callers hydrating the same battle for
/// the first time concurrently can both pass the initial "no segment yet"
/// check, but only one `fight_battle` insert can win the unique constraint.
/// The loser cleans up the canonical `Fight` row it already inserted (instead
/// of leaving it orphaned) and attaches the event to the winner's fight.
async fn ensure_canonical_fight(
    db: &DatabaseConnection,
    battle: &BattleDetail,
    started_at: chrono::DateTime<chrono::FixedOffset>,
    ended_at: Option<chrono::DateTime<chrono::FixedOffset>>,
) -> Result<(), AppError> {
    let battle_id = battle.summary.battle_id;
    let event_id = battle.linked_event.as_ref().map(|event| event.id);

    let txn = db.begin().await.map_err(AppError::Database)?;

    if let Some(segment) = fight_battle::Entity::find()
        .filter(fight_battle::Column::BattleId.eq(battle_id))
        .one(&txn)
        .await
        .map_err(AppError::Database)?
    {
        attach_event_to_fight(&txn, segment.fight_id, event_id).await?;
        txn.commit().await.map_err(AppError::Database)?;
        return Ok(());
    }

    let created = fight::ActiveModel {
        event_id: Set(event_id),
        started_at: Set(started_at),
        ended_at: Set(ended_at),
        grouping_method: Set("seeded".to_string()),
        grouping_confidence: Set(0.0),
        grouping_version: Set("1".to_string()),
        needs_review: Set(false),
        ..Default::default()
    }
    .insert(&txn)
    .await
    .map_err(AppError::Database)?;

    let segment_insert = fight_battle::ActiveModel {
        fight_id: Set(created.id),
        battle_id: Set(battle_id),
        sequence_number: Set(1),
        ..Default::default()
    }
    .insert(&txn)
    .await;

    match segment_insert {
        Ok(_) => {
            txn.commit().await.map_err(AppError::Database)?;
            Ok(())
        }
        Err(err)
            if matches!(
                err.sql_err(),
                Some(sea_orm::SqlErr::UniqueConstraintViolation(_))
            ) =>
        {
            // Lost the race: another transaction already created the canonical fight
            // for this battle. A failed statement leaves Postgres transactions unable
            // to run anything further on them, so roll back explicitly rather than
            // trying to clean up inside `txn` — that also undoes the `fight` row this
            // transaction just inserted (never committed, so it never orphans), and
            // a fresh statement on `db` then attaches the event to the winner's fight.
            txn.rollback().await.map_err(AppError::Database)?;
            let winner = fight_battle::Entity::find()
                .filter(fight_battle::Column::BattleId.eq(battle_id))
                .one(db)
                .await
                .map_err(AppError::Database)?
                .ok_or_else(|| {
                    AppError::Internal(format!(
                        "fight_battle unique-constraint conflict but no row found for battle {battle_id}"
                    ))
                })?;
            attach_event_to_fight(db, winner.fight_id, event_id).await
        }
        Err(err) => Err(AppError::Database(err)),
    }
}

fn serialize_snapshot<T: serde::Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value).map_err(|error| {
        AppError::Internal(format!("Failed to serialize battle snapshot: {error}"))
    })
}

/// Estimates battle losses from victim equipment using Albion Data market prices.
async fn estimate_losses(
    albiondata: &AlbionDataService,
    kills: &[AlbionBbKillEvent],
    scope: &LossEstimateScope,
) -> Result<BattleLossEstimate, AppError> {
    let loss_items = collect_loss_items(kills, scope);
    if loss_items.is_empty() {
        return Ok(BattleLossEstimate::default());
    }

    let item_ids = loss_items
        .iter()
        .map(|item| item.item_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let prices = albiondata
        .prices(
            None,
            &item_ids.join(","),
            Some(LOSS_ESTIMATE_LOCATIONS),
            None,
        )
        .await?;
    let price_index = build_price_index(&prices);

    let mut total_estimated_loss = 0;
    let mut priced_items = 0;
    let mut player_rollups: HashMap<String, PlayerLossEstimate> = HashMap::new();
    let mut guild_rollups: HashMap<String, GuildLossEstimate> = HashMap::new();

    for item in &loss_items {
        let estimated_value = price_index.get(&item.item_id).copied().unwrap_or_default()
            * i64::from(item.quantity.max(1));
        let is_priced = estimated_value > 0;
        total_estimated_loss += estimated_value;
        priced_items += i64::from(is_priced);

        let player = player_rollups
            .entry(item.player_name.clone())
            .or_insert_with(|| PlayerLossEstimate {
                player_name: item.player_name.clone(),
                guild_name: item.guild_name.clone(),
                ..Default::default()
            });
        player.estimated_loss += estimated_value;
        player.priced_items += i64::from(is_priced);
        player.total_items += 1;

        let guild_name = item
            .guild_name
            .clone()
            .unwrap_or_else(|| "Unknown guild".to_string());
        let guild = guild_rollups
            .entry(guild_name.clone())
            .or_insert_with(|| GuildLossEstimate {
                guild_name,
                ..Default::default()
            });
        guild.estimated_loss += estimated_value;
        guild.priced_items += i64::from(is_priced);
        guild.total_items += 1;
    }

    for kill in kills {
        let player_name = kill.victim.name.clone();
        if let Some(player) = player_rollups.get_mut(&player_name) {
            player.deaths += 1;
        }
        let guild_name = kill
            .victim
            .guild_name
            .clone()
            .unwrap_or_else(|| "Unknown guild".to_string());
        if let Some(guild) = guild_rollups.get_mut(&guild_name) {
            guild.deaths += 1;
        }
    }

    let mut players = player_rollups.into_values().collect::<Vec<_>>();
    players.sort_by_key(|player| std::cmp::Reverse(player.estimated_loss));
    let mut guilds = guild_rollups.into_values().collect::<Vec<_>>();
    guilds.sort_by_key(|guild| std::cmp::Reverse(guild.estimated_loss));

    Ok(BattleLossEstimate {
        total_estimated_loss,
        priced_items,
        total_items: loss_items.len() as i64,
        players,
        guilds,
    })
}

/// Restricts economic loss estimates to the configured guild only.
///
/// Opponent deaths may be interesting for fight outcome, but silver-loss accounting must describe
/// our members only. The scope prefers Albion guild IDs and uses the configured guild name only as a
/// fallback when `AlbionBB` omits IDs in the kill feed.
struct LossEstimateScope {
    guild_id: String,
    guild_name: Option<String>,
}

impl LossEstimateScope {
    fn from_battle(
        guild_id: &str,
        guilds: &[backend_albion_data::albionbb::client::AlbionBbGuild],
    ) -> Self {
        let guild_name = guilds
            .iter()
            .find(|guild| guild.id == guild_id)
            .map(|guild| guild.name.to_ascii_lowercase());
        Self {
            guild_id: guild_id.to_string(),
            guild_name,
        }
    }

    fn is_own_guild_victim(&self, kill: &AlbionBbKillEvent) -> bool {
        if kill.victim.guild_id.as_deref() == Some(self.guild_id.as_str()) {
            return true;
        }
        let Some(expected_name) = &self.guild_name else {
            return false;
        };
        kill.victim
            .guild_name
            .as_deref()
            .is_some_and(|guild_name| guild_name.eq_ignore_ascii_case(expected_name))
    }
}

#[derive(Debug, Clone)]
struct LossItem {
    item_id: String,
    quantity: i32,
    player_name: String,
    guild_name: Option<String>,
}

fn collect_loss_items(kills: &[AlbionBbKillEvent], scope: &LossEstimateScope) -> Vec<LossItem> {
    let mut items = Vec::new();
    for kill in kills {
        if !scope.is_own_guild_victim(kill) {
            continue;
        }
        let Some(victim) =
            read_object(&kill.raw, "Victim").or_else(|| read_object(&kill.raw, "victim"))
        else {
            continue;
        };
        let Some(equipment) =
            read_object(victim, "Equipment").or_else(|| read_object(victim, "equipment"))
        else {
            continue;
        };
        collect_equipment_items(equipment, kill, &mut items);
    }
    items
}

fn collect_equipment_items(equipment: &Value, kill: &AlbionBbKillEvent, items: &mut Vec<LossItem>) {
    let Some(slots) = equipment.as_object() else {
        return;
    };
    for value in slots.values() {
        collect_item_value(value, kill, items);
    }
}

fn collect_item_value(value: &Value, kill: &AlbionBbKillEvent, items: &mut Vec<LossItem>) {
    if let Some(item_id) = read_string(value, "Type").or_else(|| read_string(value, "type")) {
        items.push(LossItem {
            item_id,
            quantity: read_i32(value, "Count")
                .or_else(|| read_i32(value, "count"))
                .unwrap_or(1),
            player_name: kill.victim.name.clone(),
            guild_name: kill.victim.guild_name.clone(),
        });
        return;
    }

    if let Some(array) = value.as_array() {
        for nested in array {
            collect_item_value(nested, kill, items);
        }
        return;
    }

    if let Some(object) = value.as_object() {
        for nested in object.values() {
            collect_item_value(nested, kill, items);
        }
    }
}

fn build_price_index(prices: &[AlbionDataMarketPrice]) -> HashMap<String, i64> {
    let mut index = HashMap::new();
    for price in prices {
        let value = [
            price.sell_price_min,
            price.sell_price_max,
            price.buy_price_max,
        ]
        .into_iter()
        .filter(|price| *price > 0)
        .min()
        .unwrap_or_default();
        if value > 0 {
            index.insert(price.item_id.clone(), value);
        }
    }
    index
}

fn read_object<'a>(source: &'a Value, key: &str) -> Option<&'a Value> {
    source
        .as_object()?
        .get(key)
        .filter(|value| value.is_object())
}

fn read_string(source: &Value, key: &str) -> Option<String> {
    source
        .as_object()?
        .get(key)?
        .as_str()
        .map(ToOwned::to_owned)
}

fn read_i32(source: &Value, key: &str) -> Option<i32> {
    source.as_object()?.get(key)?.as_i64()?.try_into().ok()
}

/// Resolves the guild event a battle was fought under, if any.
///
/// Two hops, because `event_battles` stores the `AlbionBB` id as a string while
/// callers hold it as an integer — a SQL cast would be Postgres-only and break
/// the SQLite test backend.
async fn find_linked_event(
    db: &DatabaseConnection,
    battle_id: i64,
) -> Result<Option<LinkedEvent>, AppError> {
    use backend_entities::events::{event, event_battle};

    let Some(link) = event_battle::Entity::find()
        .filter(event_battle::Column::AlbionbbBattleId.eq(battle_id.to_string()))
        .one(db)
        .await?
    else {
        return Ok(None);
    };
    Ok(event::Entity::find_by_id(link.event_id)
        .one(db)
        .await?
        .map(|row| LinkedEvent {
            id: row.id,
            title: row.title,
            call_to_arms: row.call_to_arms,
            regear: row.regear,
        }))
}
