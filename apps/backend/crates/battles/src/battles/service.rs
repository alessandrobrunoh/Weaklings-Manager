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
    LinkedEvent, PersonalBattleStats,
};
use super::outcome::{self, BattleOutcome, GuildLine};
use super::{evidence, evidence_writer};
use crate::battles::roles::{RoleClassifier, stamp_player_roles};
use backend_entities::battles::{
    ActiveModel as GuildBattleSnapshotActiveModel, BattleLossEstimate,
    Column as GuildBattleSnapshotColumn, Entity as GuildBattleSnapshotEntity, GuildLossEstimate,
    PlayerLossEstimate,
};

/// Minimum total players of a battle the sync worker stores, the same threshold the battle
/// list and its catalog use, so the two never disagree about which battles exist.
pub const SYNC_MIN_PLAYERS: i64 = 10;

/// A stored snapshot counts as final once it was fetched this long after the battle ended:
/// kills reach the upstream up to about fifteen minutes late. Matches the sync worker's settle
/// window.
const SNAPSHOT_FINAL_AFTER: chrono::Duration = chrono::Duration::minutes(30);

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

    /// Battle detail with Albion Data loss estimates, from the stored snapshot when it is final.
    ///
    /// A snapshot fetched at least [`SNAPSHOT_FINAL_AFTER`] after the battle ended holds every
    /// kill, so it is served as it is: no upstream request, no re-persisting. Every other
    /// battle goes through [`Self::fetch_and_store_battle`]. The detail page, the battle group
    /// page and the event page all read battles through here, and each used to cost a kill
    /// feed walk and a price lookup per battle on every view.
    ///
    /// # Errors
    /// Returns the upstream error when the battle has to be fetched and the fetch fails.
    pub async fn get_battle_detail_with_losses(
        &self,
        db: &DatabaseConnection,
        battle_id: i64,
        albiondata: &AlbionDataService,
    ) -> Result<BattleDetail, AppError> {
        match self.stored_final_detail(db, battle_id).await {
            Ok(Some(battle)) => return Ok(battle),
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(battle_id, error = %error, "could not read the stored battle, fetching it");
            }
        }
        self.fetch_and_store_battle(db, battle_id, albiondata).await
    }

    /// The stored snapshot of a battle as a [`BattleDetail`], when that snapshot is final.
    async fn stored_final_detail(
        &self,
        db: &DatabaseConnection,
        battle_id: i64,
    ) -> Result<Option<BattleDetail>, AppError> {
        let Some(snapshot) = GuildBattleSnapshotEntity::find()
            .filter(GuildBattleSnapshotColumn::BattleId.eq(battle_id))
            .one(db)
            .await?
        else {
            return Ok(None);
        };
        if !snapshot_is_final(&snapshot) {
            return Ok(None);
        }
        let parsed = (
            serde_json::from_str::<Vec<BattleGuildSummary>>(&snapshot.guilds_json),
            serde_json::from_str::<Vec<backend_entities::battles::BattlePlayer>>(
                &snapshot.players_json,
            ),
            serde_json::from_str::<Vec<BattleKillEvent>>(&snapshot.kills_json),
        );
        let (Ok(guilds), Ok(players), Ok(kills)) = parsed else {
            return Ok(None);
        };
        // A battle with kills stored with an empty feed lost its kill feed to an upstream
        // error; fetch it again rather than serve it without kills.
        if kills.is_empty() && snapshot.total_kills > 0 {
            return Ok(None);
        }
        let start_time = snapshot.start_time.to_rfc3339();
        let mut battle = BattleDetail {
            summary: BattleSummary {
                battle_id,
                end_time: snapshot
                    .end_time
                    .map_or_else(|| start_time.clone(), |end| end.to_rfc3339()),
                start_time,
                total_players: snapshot.total_players,
                total_kills: snapshot.total_kills,
                total_fame: snapshot.total_fame,
                guilds,
                fight: None,
                outcome: None,
                personal: None,
            },
            players,
            kills,
            estimated_losses: serde_json::from_str(&snapshot.losses_json).unwrap_or_default(),
            linked_event: None,
        };
        battle.summary.outcome = Some(
            outcome::battle_outcome(
                &guild_lines(&battle.summary.guilds),
                battle.summary.total_fame,
                &self.side,
            )
            .outcome,
        );
        battle.linked_event = match find_linked_event(db, battle_id).await {
            Ok(linked_event) => linked_event,
            Err(error) => {
                tracing::warn!(battle_id, error = %error, "failed to resolve linked event for battle");
                None
            }
        };
        // Storing a battle attached a newly linked event to its Fight; keep doing that when the
        // battle is served from storage instead.
        if let Err(error) = ensure_canonical_fight_for(
            db,
            battle_id,
            battle.linked_event.as_ref().map(|event| event.id),
            snapshot.start_time,
            snapshot.end_time,
        )
        .await
        {
            tracing::warn!(battle_id, error = %error, "failed to ensure the Fight of a stored battle");
        }
        let classifier = RoleClassifier::load(db).await.unwrap_or_default();
        stamp_detail_sides(&mut battle, &self.side);
        stamp_player_roles(&mut battle.players, &battle.kills, &classifier);
        Ok(Some(battle))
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
    ///
    /// # Errors
    /// Returns the upstream error of the detail or kill feed.
    #[allow(clippy::too_many_lines)]
    pub async fn fetch_and_store_battle(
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

    /// Lists battles the calling user participated in, from the stored battles only.
    ///
    /// Reads the player's rows in `battle_player_stats` (matched on the linked Albion player
    /// id, or on the name for rows stored without an id) and the stored snapshots of those
    /// battles. It makes no upstream request: this used to page through five uncached
    /// upstream list pages on every call, so opening the profile (and the personal battles
    /// tab, which then asked for every battle's detail) ran into the Albion API's 429. The
    /// sync worker stores every guild battle, so the stored set is the same list, and each
    /// summary carries the player's own kills, deaths and kill fame in `personal`.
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
        ranges: &BattleRangeFilters,
    ) -> Result<PaginatedData<BattleSummary>, AppError> {
        let ranges = ranges.resolve()?;
        let link = AlbionLinkService::new()
            .get_link_for_discord_user(db, discord_id)
            .await?
            .ok_or_else(|| {
                AppError::Validation(
                    "Albion character not linked — visit Profile to link first.".to_string(),
                )
            })?;

        let mut matched =
            stored_battles_of_player(db, &link.albion_player_id, &link.albion_player_name).await?;
        matched.retain(|battle| ranges.matches(battle));
        let mut page = filter_sort_page_battles(
            matched, &self.side, search, outcome, sort, order, pagination,
        )?;
        self.stamp_outcomes(&mut page.items);
        if let Err(error) = attach_fight_metadata(db, &mut page.items).await {
            tracing::warn!(error = %error, "failed to attach canonical Fight metadata to personal battles");
        }
        Ok(page)
    }

    /// Ids and end times of the battles on one upstream list page of the guild, newest first,
    /// and whether that page was the last one.
    ///
    /// Uncached on purpose: the sync worker reads the newest page every tick to find new
    /// battles. The entries prime the shared detail cache, so storing them costs only their
    /// kill feeds.
    ///
    /// # Errors
    /// Returns the upstream error.
    pub async fn upstream_battle_page(
        &self,
        page: u64,
    ) -> Result<(Vec<UpstreamBattleRef>, bool), AppError> {
        let filters = AlbionBbBattlesFilters {
            search: None,
            guild_id: Some(self.guild_id.clone()),
            min_players: Some(SYNC_MIN_PLAYERS),
            min_guild_players: Some(DEFAULT_MIN_GUILD_PLAYERS),
            page: Some(page),
        };
        let (battles, meta) = self
            .albionbb
            .get_battles(self.server.as_deref(), &filters)
            .await?;
        let refs = battles
            .into_iter()
            .map(|battle| UpstreamBattleRef {
                battle_id: battle.id,
                ended_at: chrono::DateTime::parse_from_rfc3339(&battle.end_time)
                    .ok()
                    .map(|ended| ended.with_timezone(&chrono::Utc)),
            })
            .collect();
        Ok((refs, meta.exhausted))
    }

    /// Whether the upstream recently answered 429 and asked us to wait.
    #[must_use]
    pub fn upstream_rate_limited(&self) -> bool {
        self.albionbb.is_rate_limited()
    }

    /// Fetches a battle again from the upstream, bypassing the shared caches, and stores it.
    ///
    /// For battles whose stored snapshot may be partial (taken before every kill arrived) and
    /// for the admin-forced refresh.
    ///
    /// # Errors
    /// Returns the upstream error of the detail or kill feed.
    pub async fn refetch_battle(
        &self,
        db: &DatabaseConnection,
        battle_id: i64,
        albiondata: &AlbionDataService,
    ) -> Result<BattleDetail, AppError> {
        self.albionbb
            .forget_battle(self.server.as_deref(), battle_id);
        self.fetch_and_store_battle(db, battle_id, albiondata).await
    }

    /// Gives every stored battle that has no canonical Fight its seeded Fight.
    ///
    /// A Fight is created when a battle is stored, but only after the snapshot row is saved
    /// and never retried: a failure there (or a snapshot stored before Fights existed) left a
    /// stored battle that no Fight, fights list or Intel view ever showed, because the sync
    /// worker skips battles it already stored. Returns how many Fights were created.
    ///
    /// # Errors
    /// Returns a database error from listing the battles; a failure on one battle is logged
    /// and skipped.
    pub async fn seed_missing_fights(
        db: &DatabaseConnection,
        limit: u64,
    ) -> Result<usize, AppError> {
        use sea_orm::sea_query::{Alias, Expr, JoinType, Order, Query};

        let backend = db.get_database_backend();
        let missing = Query::select()
            .columns([
                (Alias::new("s"), Alias::new("battle_id")),
                (Alias::new("s"), Alias::new("start_time")),
                (Alias::new("s"), Alias::new("end_time")),
            ])
            .from_as(Alias::new("guild_battle_snapshots"), Alias::new("s"))
            .join_as(
                JoinType::LeftJoin,
                Alias::new("fight_battles"),
                Alias::new("fb"),
                Expr::col((Alias::new("fb"), Alias::new("battle_id")))
                    .equals((Alias::new("s"), Alias::new("battle_id"))),
            )
            .and_where(Expr::col((Alias::new("fb"), Alias::new("battle_id"))).is_null())
            .order_by((Alias::new("s"), Alias::new("start_time")), Order::Desc)
            .limit(limit)
            .to_owned();
        let rows = db.query_all(backend.build(&missing)).await?;
        let mut seeded = 0;
        for row in rows {
            let (Ok(battle_id), Ok(started_at)) = (
                row.try_get_by_index::<i64>(0),
                row.try_get_by_index::<chrono::DateTime<chrono::FixedOffset>>(1),
            ) else {
                continue;
            };
            let ended_at = row
                .try_get_by_index::<Option<chrono::DateTime<chrono::FixedOffset>>>(2)
                .ok()
                .flatten();
            let event_id = match find_linked_event(db, battle_id).await {
                Ok(event) => event.map(|event| event.id),
                Err(error) => {
                    tracing::warn!(battle_id, error = %error, "could not resolve the event of a stored battle");
                    None
                }
            };
            match ensure_canonical_fight_for(db, battle_id, event_id, started_at, ended_at).await {
                Ok(()) => seeded += 1,
                Err(error) => {
                    tracing::warn!(battle_id, error = %error, "could not seed the Fight of a stored battle");
                }
            }
        }
        Ok(seeded)
    }
}

/// A battle as the upstream list page names it: enough for the sync worker to decide whether
/// to store or refresh it.
#[derive(Debug, Clone, Copy)]
pub struct UpstreamBattleRef {
    /// Upstream battle id.
    pub battle_id: i64,
    /// End time, when the upstream gave a parseable one.
    pub ended_at: Option<chrono::DateTime<chrono::Utc>>,
}

/// The player's stored battles, as summaries carrying the player's own line.
///
/// Matches `battle_player_stats` on the player id, and on the lowercased name for rows stored
/// without an id (gameinfo always sends ids, older rows may not have them).
async fn stored_battles_of_player(
    db: &DatabaseConnection,
    player_id: &str,
    player_name: &str,
) -> Result<Vec<BattleSummary>, AppError> {
    use backend_entities::battles_evidence::battle_player_stat;
    use sea_orm::sea_query::{Expr, Func};
    use sea_orm::{Condition, QuerySelect};

    let player_id = player_id.trim();
    let player_name = player_name.trim().to_lowercase();
    if player_id.is_empty() && player_name.is_empty() {
        return Ok(Vec::new());
    }
    let mut by_id = Condition::any();
    if !player_id.is_empty() {
        by_id = by_id.add(battle_player_stat::Column::PlayerId.eq(player_id));
    }
    if !player_name.is_empty() {
        by_id = by_id.add(
            Expr::expr(Func::lower(Expr::col(
                battle_player_stat::Column::PlayerName,
            )))
            .eq(player_name),
        );
    }
    let lines = battle_player_stat::Entity::find()
        .select_only()
        .column(battle_player_stat::Column::BattleId)
        .column(battle_player_stat::Column::Kills)
        .column(battle_player_stat::Column::Deaths)
        .column(battle_player_stat::Column::KillFame)
        .filter(by_id)
        .into_tuple::<(i64, i32, i32, i64)>()
        .all(db)
        .await?;
    let mut personal: HashMap<i64, PersonalBattleStats> = HashMap::new();
    for (battle_id, kills, deaths, kill_fame) in lines {
        // One row per battle and player key; a player stored once by id and once by name in
        // the same battle would otherwise be counted twice.
        personal.entry(battle_id).or_insert(PersonalBattleStats {
            kills: i64::from(kills),
            deaths: i64::from(deaths),
            kill_fame,
        });
    }
    if personal.is_empty() {
        return Ok(Vec::new());
    }

    let battle_ids = personal.keys().copied().collect::<Vec<_>>();
    let mut summaries = Vec::with_capacity(battle_ids.len());
    for chunk in battle_ids.chunks(500) {
        let rows = GuildBattleSnapshotEntity::find()
            .select_only()
            .column(GuildBattleSnapshotColumn::BattleId)
            .column(GuildBattleSnapshotColumn::StartTime)
            .column(GuildBattleSnapshotColumn::EndTime)
            .column(GuildBattleSnapshotColumn::TotalPlayers)
            .column(GuildBattleSnapshotColumn::TotalKills)
            .column(GuildBattleSnapshotColumn::TotalFame)
            .column(GuildBattleSnapshotColumn::GuildsJson)
            .filter(GuildBattleSnapshotColumn::BattleId.is_in(chunk.to_vec()))
            .into_tuple::<(
                i64,
                chrono::DateTime<chrono::FixedOffset>,
                Option<chrono::DateTime<chrono::FixedOffset>>,
                i64,
                i64,
                i64,
                String,
            )>()
            .all(db)
            .await?;
        for (battle_id, start, end, total_players, total_kills, total_fame, guilds_json) in rows {
            let guilds =
                serde_json::from_str::<Vec<BattleGuildSummary>>(&guilds_json).unwrap_or_default();
            let start_time = start.to_rfc3339();
            summaries.push(BattleSummary {
                battle_id,
                end_time: end.map_or_else(|| start_time.clone(), |end| end.to_rfc3339()),
                start_time,
                total_players,
                total_kills,
                total_fame,
                guilds,
                fight: None,
                outcome: None,
                personal: personal.get(&battle_id).cloned(),
            });
        }
    }
    Ok(summaries)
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

/// Date and size bounds for a battle list, as the query string gives them.
#[derive(Debug, Clone, Default)]
pub struct BattleRangeFilters {
    /// Earliest battle start, RFC 3339 (inclusive).
    pub from: Option<String>,
    /// Latest battle start, RFC 3339 (inclusive).
    pub to: Option<String>,
    pub min_players: Option<i64>,
    pub max_players: Option<i64>,
    pub min_kills: Option<i64>,
    pub max_kills: Option<i64>,
    pub min_fame: Option<i64>,
    pub max_fame: Option<i64>,
}

/// [`BattleRangeFilters`] with the dates parsed.
#[derive(Debug, Clone, Copy, Default)]
pub struct ResolvedBattleRanges {
    from: Option<chrono::DateTime<chrono::FixedOffset>>,
    to: Option<chrono::DateTime<chrono::FixedOffset>>,
    players: (Option<i64>, Option<i64>),
    kills: (Option<i64>, Option<i64>),
    fame: (Option<i64>, Option<i64>),
}

impl BattleRangeFilters {
    /// Parses the dates.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Validation`] when `from` or `to` is not RFC 3339.
    pub fn resolve(&self) -> Result<ResolvedBattleRanges, AppError> {
        let parse = |value: Option<&str>, field: &str| {
            value
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|raw| {
                    chrono::DateTime::parse_from_rfc3339(raw).map_err(|_| {
                        AppError::Validation(format!("`{field}` must be an RFC 3339 timestamp"))
                    })
                })
                .transpose()
        };
        Ok(ResolvedBattleRanges {
            from: parse(self.from.as_deref(), "from")?,
            to: parse(self.to.as_deref(), "to")?,
            players: (self.min_players, self.max_players),
            kills: (self.min_kills, self.max_kills),
            fame: (self.min_fame, self.max_fame),
        })
    }
}

impl ResolvedBattleRanges {
    /// Whether `battle` falls inside every bound. A battle whose start does not parse fails any
    /// date bound rather than slipping through it.
    #[must_use]
    pub fn matches(&self, battle: &BattleSummary) -> bool {
        let within = |value: i64, (min, max): (Option<i64>, Option<i64>)| {
            min.is_none_or(|min| value >= min) && max.is_none_or(|max| value <= max)
        };
        if self.from.is_some() || self.to.is_some() {
            let Ok(start) = chrono::DateTime::parse_from_rfc3339(&battle.start_time) else {
                return false;
            };
            if self.from.is_some_and(|from| start < from) || self.to.is_some_and(|to| start > to) {
                return false;
            }
        }
        within(battle.total_players, self.players)
            && within(battle.total_kills, self.kills)
            && within(battle.total_fame, self.fame)
    }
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
    use super::{BattleRangeFilters, battle_outcome, filter_sort_page_battles};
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
            personal: None,
        }
    }

    #[test]
    fn range_filters_bound_dates_and_totals() {
        let early = battle(
            1,
            "2026-01-01T20:00:00Z",
            100,
            vec![guild("a", "A", 3, 1, 50, true)],
        );
        let late = battle(
            2,
            "2026-01-05T20:00:00Z",
            900,
            vec![guild("a", "A", 9, 1, 50, true)],
        );
        let ranges = |filters: BattleRangeFilters| filters.resolve().expect("valid bounds");

        let since = ranges(BattleRangeFilters {
            from: Some("2026-01-03T00:00:00Z".into()),
            ..BattleRangeFilters::default()
        });
        assert!(!since.matches(&early));
        assert!(since.matches(&late));

        let until = ranges(BattleRangeFilters {
            to: Some("2026-01-03T00:00:00Z".into()),
            ..BattleRangeFilters::default()
        });
        assert!(until.matches(&early));
        assert!(!until.matches(&late));

        let small = ranges(BattleRangeFilters {
            max_kills: Some(5),
            max_fame: Some(500),
            ..BattleRangeFilters::default()
        });
        assert!(small.matches(&early));
        assert!(!small.matches(&late));

        let crowded = ranges(BattleRangeFilters {
            min_players: Some(21),
            ..BattleRangeFilters::default()
        });
        assert!(!crowded.matches(&early));

        assert!(
            BattleRangeFilters {
                from: Some("monday".into()),
                ..BattleRangeFilters::default()
            }
            .resolve()
            .is_err()
        );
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
    ensure_canonical_fight_for(
        db,
        battle.summary.battle_id,
        battle.linked_event.as_ref().map(|event| event.id),
        start_time,
        end_time,
    )
    .await
}

/// Whether a stored snapshot holds the battle's final state: fetched at least
/// [`SNAPSHOT_FINAL_AFTER`] after the battle ended. A snapshot without an end time is never
/// final.
fn snapshot_is_final(snapshot: &backend_entities::battles::Model) -> bool {
    snapshot
        .end_time
        .is_some_and(|ended| snapshot.fetched_at - ended >= SNAPSHOT_FINAL_AFTER)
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
async fn ensure_canonical_fight_for(
    db: &DatabaseConnection,
    battle_id: i64,
    event_id: Option<i64>,
    started_at: chrono::DateTime<chrono::FixedOffset>,
    ended_at: Option<chrono::DateTime<chrono::FixedOffset>>,
) -> Result<(), AppError> {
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

#[cfg(test)]
mod stored_battle_tests {
    use super::*;
    use backend_entities::battles_evidence::battle_player_stat;

    async fn insert_snapshot(
        db: &DatabaseConnection,
        battle_id: i64,
        ended_minutes_ago: i64,
        fetched_minutes_ago: i64,
        kills_json: &str,
    ) {
        let now = chrono::Utc::now();
        let ended = now - chrono::Duration::minutes(ended_minutes_ago);
        backend_entities::battles::ActiveModel {
            battle_id: Set(battle_id),
            start_time: Set((ended - chrono::Duration::minutes(10)).fixed_offset()),
            end_time: Set(Some(ended.fixed_offset())),
            total_players: Set(20),
            total_kills: Set(1),
            total_fame: Set(1000),
            guilds_json: Set("[]".to_string()),
            players_json: Set("[]".to_string()),
            kills_json: Set(kills_json.to_string()),
            losses_json: Set(
                serde_json::to_string(&BattleLossEstimate::default()).expect("loss estimate")
            ),
            fetched_at: Set((now - chrono::Duration::minutes(fetched_minutes_ago)).fixed_offset()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("snapshot");
    }

    async fn insert_player_line(
        db: &DatabaseConnection,
        battle_id: i64,
        player_id: Option<&str>,
        name: &str,
        kills: i32,
    ) {
        battle_player_stat::ActiveModel {
            battle_id: Set(battle_id),
            player_key: Set(player_id.map_or_else(
                || format!("name:{}", name.to_lowercase()),
                |id| format!("id:{id}"),
            )),
            player_id: Set(player_id.map(str::to_string)),
            player_name: Set(name.to_string()),
            identity_source: Set(if player_id.is_some() {
                "player_id"
            } else {
                "name_only"
            }
            .to_string()),
            guild_id: Set("guild-1".to_string()),
            guild_name: Set("Guild One".to_string()),
            alliance_name: Set(None),
            is_friendly: Set(true),
            kills: Set(kills),
            deaths: Set(1),
            kill_fame: Set(500),
            death_fame: Set(0),
            item_power: Set(1300.0),
            main_hand_item_id: Set(None),
            role: Set(None),
            role_confidence: Set(None),
            created_at: Set(chrono::Utc::now().fixed_offset()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("player line");
    }

    #[tokio::test]
    async fn the_personal_list_reads_the_stored_battles_of_the_player() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        insert_snapshot(&db, 1, 600, 500, "[]").await;
        insert_snapshot(&db, 2, 300, 200, "[]").await;
        insert_snapshot(&db, 3, 100, 50, "[]").await;
        insert_player_line(&db, 1, Some("me-id"), "Kay", 3).await;
        // Stored before ids were available: matched on the name, case-insensitively.
        insert_player_line(&db, 2, None, "KAY", 1).await;
        insert_player_line(&db, 3, Some("someone-else"), "Other", 9).await;

        let mut battles = stored_battles_of_player(&db, "me-id", "kay")
            .await
            .expect("query");
        battles.sort_by_key(|battle| battle.battle_id);

        assert_eq!(
            battles
                .iter()
                .map(|battle| battle.battle_id)
                .collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(battles[0].personal.as_ref().map(|line| line.kills), Some(3));
        assert_eq!(battles[1].personal.as_ref().map(|line| line.kills), Some(1));
    }

    #[tokio::test]
    async fn a_stored_battle_without_a_fight_gets_one_once() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        insert_snapshot(&db, 42, 100, 50, "[]").await;

        assert_eq!(
            BattlesService::seed_missing_fights(&db, 10)
                .await
                .expect("seed"),
            1
        );
        let segment = fight_battle::Entity::find()
            .filter(fight_battle::Column::BattleId.eq(42))
            .one(&db)
            .await
            .expect("query");
        assert!(segment.is_some(), "the battle now belongs to a Fight");
        assert_eq!(
            BattlesService::seed_missing_fights(&db, 10)
                .await
                .expect("seed"),
            0
        );
    }

    #[tokio::test]
    async fn a_final_snapshot_is_served_without_the_upstream() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        // Ended 100 minutes ago, fetched 50 minutes later: final. No kills recorded either,
        // but the snapshot says one kill happened, so it must be fetched again.
        insert_snapshot(&db, 7, 100, 50, "[]").await;
        // Same, with its kill feed stored.
        let kill = r#"[{"event_id": 1, "time": "2026-01-01T00:00:00Z",
            "killer": {"id": "a", "name": "A", "guild_id": null, "guild_name": null},
            "victim": {"id": "b", "name": "B", "guild_id": null, "guild_name": null},
            "killer_item_power": 0.0, "victim_item_power": 0.0, "total_kill_fame": 10,
            "raw": {}}]"#;
        insert_snapshot(&db, 8, 100, 50, kill).await;
        // Fetched while the battle was still settling: not final.
        insert_snapshot(&db, 9, 100, 95, kill).await;

        // Nothing listens on this port: any upstream call would fail.
        let service = BattlesService::new(
            AlbionBbService::new(
                backend_albion_data::albionbb::client::AlbionBbApiClient::new(
                    Some("http://127.0.0.1:9".to_string()),
                    None,
                ),
            ),
            "guild-1".to_string(),
            &[],
            &[],
            "eu".to_string(),
        );

        assert!(
            service
                .stored_final_detail(&db, 7)
                .await
                .expect("read")
                .is_none()
        );
        let served = service
            .stored_final_detail(&db, 8)
            .await
            .expect("read")
            .expect("served from storage");
        assert_eq!(served.kills.len(), 1);
        assert!(
            service
                .stored_final_detail(&db, 9)
                .await
                .expect("read")
                .is_none()
        );
    }
}
