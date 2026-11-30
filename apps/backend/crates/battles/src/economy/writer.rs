//! Persists computed battle loss estimates into `battle_loss_estimates`.
//!
//! Restates the rule from `modules::economy`'s own doc comment, because it is
//! the exact rule this code must never violate: **income is declared, never
//! inferred from combat.** This writer only ever prices already-persisted
//! victim evidence (`battle_kills` + `battle_kill_items`) into a cost figure
//! per side, plus a trade indicator for the enemy side. It never touches
//! `splits`, never credits anything, and never turns an enemy's estimated
//! loss into income.
//!
//! # Idiom this matches
//!
//! Same "read the already-persisted evidence tables for one battle, compute,
//! then upsert" shape as `fingerprints::writer::persist_battle_fingerprints`
//! and `enemies::writer::persist_enemy_facts` — but simpler on the write
//! side. `battle_loss_estimates` has no immutability concept at all (unlike
//! `loadout_fingerprints`'s identity-vs-rollup split): every field is
//! **replaced wholesale** on every recompute, because market prices drift
//! and the point of this table is "our best current estimate", never a
//! historical fact. See `battle_loss_estimate::Model`'s own doc comment and
//! `m20260908_000008_create_battle_loss_estimates` for the full rationale.
//! No transaction is used here — a single-row read-then-upsert against one
//! table has no multi-table consistency concern to protect.
//!
//! A battle with zero kills still gets a fully-zeroed row rather than no row
//! at all: an explicit zero is more honest than an absent row that could be
//! misread as "never estimated" instead of "genuinely no losses on record".

use std::collections::{HashMap, HashSet};

use sea_orm::{ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, Set};

use backend_albion_data::albiondata::service::{AlbionDataService, cheapest_price_index};
use backend_core::albion_common::FriendlySide;
use backend_core::errors::AppError;
use backend_entities::battles_evidence::{battle_guild_stat, battle_kill, battle_kill_item};
use backend_entities::regear::{PricingFallback, load_settings};

use super::estimate::{self, KillLossSource, LossItemSource};
use backend_entities::economy::battle_loss_estimate;

/// Computes and persists this battle's priced silver-loss estimate.
///
/// 1. Loads the guild-wide `regear_settings` singleton — this module rides on
///    the same pricing-location/fallback knob regear already exposes in the
///    admin panel rather than duplicating it.
/// 2. Loads every `battle_kills` row for `battle_id`, plus their
///    `battle_kill_items` in one batched `is_in` query.
/// 3. Prices every distinct raw (never normalized — see `estimate`'s own
///    module docs) `item_type_id` via the same batched
///    city-then-cross-city-fallback pattern `regear::pricing` uses.
/// 4. Calls [`estimate::estimate_battle_losses`] and upserts the result,
///    replacing every field when a row already exists for this battle.
pub async fn persist_battle_loss_estimate(
    db: &DatabaseConnection,
    albiondata: &AlbionDataService,
    battle_id: i64,
    side: &FriendlySide,
    server: Option<&str>,
) -> Result<(), AppError> {
    let settings = load_settings(db).await?;

    let kills = battle_kill::Entity::find()
        .filter(battle_kill::Column::BattleId.eq(battle_id))
        .all(db)
        .await?;

    let kill_ids: Vec<i64> = kills.iter().map(|kill| kill.id).collect();
    let items = if kill_ids.is_empty() {
        Vec::new()
    } else {
        battle_kill_item::Entity::find()
            .filter(battle_kill_item::Column::KillId.is_in(kill_ids))
            .all(db)
            .await?
    };

    let mut items_by_kill: HashMap<i64, Vec<battle_kill_item::Model>> = HashMap::new();
    for item in items {
        items_by_kill.entry(item.kill_id).or_default().push(item);
    }

    let kill_sources: Vec<KillLossSource> = kills
        .iter()
        .map(|kill| KillLossSource {
            victim_guild_id: kill.victim_guild_id.clone(),
            victim_guild_name: kill.victim_guild_name.clone(),
            items: items_by_kill
                .remove(&kill.id)
                .unwrap_or_default()
                .into_iter()
                .map(|item| LossItemSource {
                    // Deliberately NOT normalized — see `estimate`'s module
                    // docs. Passed through exactly as stored.
                    item_type_id: item.item_type_id,
                    quantity: item.quantity,
                })
                .collect(),
        })
        .collect();

    // A failed price lookup returns here rather than storing a zero estimate: a stored row is
    // never re-priced, so one rate-limited call used to pin a battle's loss at 0 forever.
    let price_index = price_index_for(albiondata, &kill_sources, &settings, server).await?;

    // Kill rows name the victim's guild but carry no id, so the tenant's own guild (configured
    // by id) is only recognisable through this battle's guild rows.
    let guild_rows = battle_guild_stat::Entity::find()
        .filter(battle_guild_stat::Column::BattleId.eq(battle_id))
        .all(db)
        .await?;
    let battle_side = side.for_battle(
        guild_rows
            .iter()
            .map(|guild| (guild.guild_id.as_str(), guild.guild_name.as_str())),
    );

    let computed = estimate::estimate_battle_losses(&kill_sources, &price_index, &battle_side);

    let now = chrono::Utc::now();
    let existing = battle_loss_estimate::Entity::find()
        .filter(battle_loss_estimate::Column::BattleId.eq(battle_id))
        .one(db)
        .await?;

    match existing {
        None => {
            battle_loss_estimate::ActiveModel {
                battle_id: Set(battle_id),
                friendly_estimated_loss: Set(computed.friendly.estimated_loss),
                friendly_priced_items: Set(computed.friendly.priced_items),
                friendly_total_items: Set(computed.friendly.total_items),
                enemy_estimated_loss: Set(computed.enemy.estimated_loss),
                enemy_priced_items: Set(computed.enemy.priced_items),
                enemy_total_items: Set(computed.enemy.total_items),
                pricing_location: Set(settings.pricing_location.clone()),
                priced_at: Set(now.into()),
                created_at: Set(now.into()),
                updated_at: Set(now.into()),
                ..Default::default()
            }
            .insert(db)
            .await?;
        }
        Some(existing) => {
            let mut row: battle_loss_estimate::ActiveModel = existing.into();
            row.friendly_estimated_loss = Set(computed.friendly.estimated_loss);
            row.friendly_priced_items = Set(computed.friendly.priced_items);
            row.friendly_total_items = Set(computed.friendly.total_items);
            row.enemy_estimated_loss = Set(computed.enemy.estimated_loss);
            row.enemy_priced_items = Set(computed.enemy.priced_items);
            row.enemy_total_items = Set(computed.enemy.total_items);
            row.pricing_location = Set(settings.pricing_location.clone());
            row.priced_at = Set(now.into());
            row.updated_at = Set(now.into());
            row.update(db).await?;
        }
    }

    Ok(())
}

/// Batches every distinct raw `item_type_id` across `kills` through Albion
/// Online Data, honoring the configured pricing location and fallback
/// strategy — the exact lookup shape `regear::pricing::build_breakdown` uses.
/// Returns an empty index (rather than propagating an error) when there is
/// nothing to price or the upstream call fails, matching that same
/// fail-open convention: an unpriceable item simply stays unpriced.
async fn price_index_for(
    albiondata: &AlbionDataService,
    kills: &[KillLossSource],
    settings: &backend_entities::regear::RegearSettingModel,
    server: Option<&str>,
) -> Result<HashMap<String, i64>, AppError> {
    let mut unique_ids: Vec<String> = kills
        .iter()
        .flat_map(|kill| kill.items.iter().map(|item| item.item_type_id.clone()))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if unique_ids.is_empty() {
        return Ok(HashMap::new());
    }
    unique_ids.sort();

    let fallback = matches!(
        PricingFallback::from_str(&settings.pricing_fallback_strategy),
        PricingFallback::CheapestAny
    );
    // One unfiltered request per chunk returns every city, so the configured city and the
    // cross-city fallback both come out of it. Two requests per battle (city, then all cities)
    // was enough to keep the rate-limited public API answering 429 during a sync.
    let mut all_cities = Vec::new();
    // The price endpoint takes a bounded id list, and a large battle can lose more distinct items.
    for chunk in unique_ids.chunks(PRICE_CHUNK) {
        all_cities.extend(albiondata.prices(server, &chunk.join(","), None, None).await?);
    }
    let configured_city: Vec<_> = all_cities
        .iter()
        .filter(|price| price.city.eq_ignore_ascii_case(&settings.pricing_location))
        .cloned()
        .collect();
    let fallback_prices = if fallback { all_cities } else { Vec::new() };

    Ok(cheapest_price_index(&configured_city, &fallback_prices))
}

/// Item ids per price request, under the Albion Data service's per-request cap.
const PRICE_CHUNK: usize = 100;

#[cfg(test)]
mod tests {
    use super::*;
    use backend_albion_data::albionbb::test_support::{json_ok, serve, status};

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    fn side() -> FriendlySide {
        FriendlySide::new("us", &[], &["BetterGetBack".to_string()])
    }

    /// Inserts a `battle_kills` row plus its `battle_kill_items`, returning
    /// the inserted kill's id.
    async fn insert_kill(
        db: &DatabaseConnection,
        battle_id: i64,
        source_event_id: i64,
        victim_guild_id: Option<&str>,
        victim_guild_name: Option<&str>,
        items: &[(&str, &str, i32)],
    ) -> i64 {
        let kill = battle_kill::ActiveModel {
            battle_id: Set(battle_id),
            source_event_id: Set(source_event_id),
            occurred_at: Set(chrono::Utc::now().into()),
            killer_player_key: Set("id:killer".to_string()),
            killer_name: Set("Killer".to_string()),
            killer_guild_id: Set(None),
            killer_guild_name: Set(None),
            victim_player_key: Set(format!("id:victim{source_event_id}")),
            victim_name: Set("Victim".to_string()),
            victim_guild_id: Set(victim_guild_id.map(ToString::to_string)),
            victim_guild_name: Set(victim_guild_name.map(ToString::to_string)),
            killer_item_power: Set(1300.0),
            victim_item_power: Set(1300.0),
            total_kill_fame: Set(100),
            created_at: Set(chrono::Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert battle_kill");

        for (slot, item_type_id, quantity) in items {
            battle_kill_item::ActiveModel {
                kill_id: Set(kill.id),
                slot: Set((*slot).to_string()),
                item_type_id: Set((*item_type_id).to_string()),
                quantity: Set(*quantity),
                created_at: Set(chrono::Utc::now().into()),
                ..Default::default()
            }
            .insert(db)
            .await
            .expect("insert battle_kill_item");
        }

        kill.id
    }

    /// A guild row for `battle_id`, as evidence persistence writes it.
    async fn insert_guild(db: &DatabaseConnection, battle_id: i64, id: &str, name: &str) {
        battle_guild_stat::ActiveModel {
            battle_id: Set(battle_id),
            guild_id: Set(id.to_string()),
            guild_name: Set(name.to_string()),
            alliance_id: Set(None),
            alliance_name: Set(None),
            is_friendly: Set(id == "us"),
            players: Set(1),
            kills: Set(0),
            deaths: Set(0),
            kill_fame: Set(0),
            avg_item_power: Set(0.0),
            winner: Set(false),
            created_at: Set(chrono::Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert battle_guild_stat");
    }

    fn price_row(item_id: &str, price: i64) -> String {
        format!(
            r#"{{"item_id": "{item_id}", "city": "Caerleon", "quality": 1, "sell_price_min": {price}, "sell_price_max": {price}, "buy_price_min": 0, "buy_price_max": 0}}"#
        )
    }

    /// Answers every price request with the same rows, so the configured-city and fallback
    /// lookups both see them.
    async fn priced_upstream(rows: &[String]) -> AlbionDataService {
        let upstream = serve(vec![json_ok(&format!("[{}]", rows.join(",")))]).await;
        AlbionDataService::with_base_url(upstream.base_url)
    }

    /// An upstream with nothing to price, for tests that only count items.
    async fn empty_upstream() -> AlbionDataService {
        priced_upstream(&[]).await
    }

    #[tokio::test]
    async fn priced_battle_splits_friendly_and_enemy_correctly() {
        let db = seed_db().await;
        let battle_id = 42;
        insert_kill(
            &db,
            battle_id,
            1,
            Some("us"),
            Some("Weaklings"),
            &[("MainHand", "T4_2H_HOLYSTAFF", 1)],
        )
        .await;
        insert_kill(
            &db,
            battle_id,
            2,
            Some("them"),
            Some("ARCH"),
            &[("MainHand", "T4_2H_HOLYSTAFF", 1), ("Head", "T4_HEAD", 2)],
        )
        .await;
        let albiondata = priced_upstream(&[
            price_row("T4_2H_HOLYSTAFF", 1_000),
            price_row("T4_HEAD", 300),
        ])
        .await;

        persist_battle_loss_estimate(&db, &albiondata, battle_id, &side(), None)
            .await
            .expect("persist estimate");

        let row = battle_loss_estimate::Entity::find()
            .filter(battle_loss_estimate::Column::BattleId.eq(battle_id))
            .one(&db)
            .await
            .expect("query")
            .expect("row exists");

        assert_eq!(row.friendly_total_items, 1);
        assert_eq!(row.friendly_priced_items, 1);
        assert_eq!(row.friendly_estimated_loss, 1_000);
        assert_eq!(row.enemy_total_items, 2);
        assert_eq!(row.enemy_priced_items, 2);
        assert_eq!(row.enemy_estimated_loss, 1_000 + 300 * 2);
        assert_eq!(row.pricing_location, "Caerleon");
    }

    /// Kill rows carry the victim's guild name only. Our own guild is configured by id, so its
    /// losses are recognised through the battle's guild rows, not filed under the enemy.
    #[tokio::test]
    async fn a_name_only_victim_of_our_guild_is_a_friendly_loss() {
        let db = seed_db().await;
        let battle_id = 43;
        insert_guild(&db, battle_id, "us", "Weaklings").await;
        insert_guild(&db, battle_id, "them", "ARCH").await;
        insert_kill(
            &db,
            battle_id,
            1,
            None,
            Some("Weaklings"),
            &[("MainHand", "T4_2H_HOLYSTAFF", 1)],
        )
        .await;
        let albiondata = priced_upstream(&[price_row("T4_2H_HOLYSTAFF", 1_000)]).await;
        let side = FriendlySide::new("us", &[], &[]);

        persist_battle_loss_estimate(&db, &albiondata, battle_id, &side, None)
            .await
            .expect("persist estimate");

        let row = battle_loss_estimate::Entity::find()
            .filter(battle_loss_estimate::Column::BattleId.eq(battle_id))
            .one(&db)
            .await
            .expect("query")
            .expect("row exists");
        assert_eq!(row.friendly_total_items, 1);
        assert_eq!(row.friendly_estimated_loss, 1_000);
        assert_eq!(row.enemy_total_items, 0);
    }

    /// A rate-limited price lookup must not store a zero estimate, which nothing would revisit.
    #[tokio::test]
    async fn a_failed_price_lookup_stores_nothing() {
        let db = seed_db().await;
        let battle_id = 44;
        insert_kill(
            &db,
            battle_id,
            1,
            Some("us"),
            Some("Weaklings"),
            &[("MainHand", "T4_2H_HOLYSTAFF", 1)],
        )
        .await;
        let upstream = serve(vec![status("429 Too Many Requests", "")]).await;
        let albiondata = AlbionDataService::with_base_url(upstream.base_url);

        let result = persist_battle_loss_estimate(&db, &albiondata, battle_id, &side(), None).await;

        assert!(result.is_err());
        let rows = battle_loss_estimate::Entity::find()
            .filter(battle_loss_estimate::Column::BattleId.eq(battle_id))
            .all(&db)
            .await
            .expect("query");
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn battle_with_zero_kills_still_produces_a_zeroed_row() {
        let db = seed_db().await;
        let albiondata = empty_upstream().await;

        persist_battle_loss_estimate(&db, &albiondata, 999, &side(), None)
            .await
            .expect("persist estimate");

        let row = battle_loss_estimate::Entity::find()
            .filter(battle_loss_estimate::Column::BattleId.eq(999))
            .one(&db)
            .await
            .expect("query")
            .expect("row exists even with zero kills");

        assert_eq!(row.friendly_estimated_loss, 0);
        assert_eq!(row.friendly_priced_items, 0);
        assert_eq!(row.friendly_total_items, 0);
        assert_eq!(row.enemy_estimated_loss, 0);
        assert_eq!(row.enemy_priced_items, 0);
        assert_eq!(row.enemy_total_items, 0);
        assert_eq!(row.pricing_location, "Caerleon");
    }

    #[tokio::test]
    async fn rerunning_the_writer_replaces_the_row_instead_of_duplicating_it() {
        let db = seed_db().await;
        let battle_id = 7;
        let albiondata = empty_upstream().await;

        persist_battle_loss_estimate(&db, &albiondata, battle_id, &side(), None)
            .await
            .expect("first persist");
        let first = battle_loss_estimate::Entity::find()
            .filter(battle_loss_estimate::Column::BattleId.eq(battle_id))
            .one(&db)
            .await
            .expect("query")
            .expect("row exists");

        // Vary the fixture between calls: the second run now has kills where
        // the first had none, so a real replace (not an insert-alongside)
        // must change the totals as well as `priced_at`.
        insert_kill(
            &db,
            battle_id,
            1,
            Some("us"),
            Some("Weaklings"),
            &[("MainHand", "T4_2H_HOLYSTAFF", 1)],
        )
        .await;
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;

        persist_battle_loss_estimate(&db, &albiondata, battle_id, &side(), None)
            .await
            .expect("second persist");

        let rows = battle_loss_estimate::Entity::find()
            .filter(battle_loss_estimate::Column::BattleId.eq(battle_id))
            .all(&db)
            .await
            .expect("query");
        assert_eq!(rows.len(), 1, "must replace, not duplicate");

        let second = &rows[0];
        assert_eq!(second.id, first.id);
        assert_eq!(second.friendly_total_items, 1);
        assert!(second.priced_at > first.priced_at);
    }
}
