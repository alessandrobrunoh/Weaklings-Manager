//! Battle-history service logic module.
//!
//! `AlbionBbService` wraps the gameinfo battle client and owns the
//! process-wide caches for upstream lookups. Every clone shares those caches,
//! so a service built per request or per sync tick still hits them.
//!
//! * Battle details: cached for a day once the battle has settled, and for
//!   two minutes while it is still running (its totals keep changing).
//! * Kill feeds: cached for two minutes while the battle may still receive
//!   kills and for thirty minutes once it has settled, in a small map (a feed
//!   carries every kill's raw JSON). Concurrent reads of one feed share a fetch.
//! * Guild info: cached for a day.
//! * Player profiles: cached for ten minutes.
//! * Guild battle catalogs (the list pages the battles module pages through):
//!   cached for four minutes, single-flight per query. Their pages carry
//!   every battle's players, so a catalog walk also fills the detail cache.
//!   A walk that fails after its first page keeps the pages it read, cached
//!   briefly, instead of failing as a whole.
//! * Battle list reads are not cached.
//!
//! Every cached lookup degrades the same way: when a refetch fails (the
//! upstream rate limiting us, say) and an expired value is still held, the
//! stale value is served and a warning logged, instead of an error.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};

use super::client::{
    AlbionBbApiClient, AlbionBbBattleDetail, AlbionBbBattleSummary, AlbionBbBattlesFilters,
    AlbionBbGuildInfo, AlbionBbKillEvent, AlbionBbPageMeta,
};
use backend_core::albion_common::normalize_server;
use backend_core::errors::AppError;
use backend_core::ttl_cache::TtlCache;

/// How long a settled battle or a guild stays cached.
const RESOURCE_CACHE_TTL: Duration = Duration::from_hours(24);
/// How long a battle that has not settled yet stays cached.
const IN_PROGRESS_BATTLE_TTL: Duration = Duration::from_mins(2);
/// A battle counts as settled once it ended this long ago; kills still arrive
/// for a while after the end time.
const BATTLE_SETTLE_WINDOW: chrono::Duration = chrono::Duration::minutes(15);
/// How long a guild battle catalog is reused.
///
/// A catalog is up to 20 upstream pages. At one minute the sync worker (every two minutes)
/// refetched all of them on every tick, which is what kept `AlbionBB` answering 429. Four
/// minutes still beats the battle list's five-minute refresh.
const CATALOG_CACHE_TTL: Duration = Duration::from_mins(4);
/// How long a catalog cut short by an upstream error is reused, so the next caller soon tries
/// the missing pages again.
const PARTIAL_CATALOG_TTL: Duration = Duration::from_mins(1);
/// How long a player profile is reused.
const PLAYER_CACHE_TTL: Duration = Duration::from_mins(10);
/// How long a settled battle's kill feed is reused.
const SETTLED_KILLS_TTL: Duration = Duration::from_mins(30);
/// Entries kept per cache before the oldest is evicted.
const MAX_CACHE_ENTRIES: usize = 2_000;
/// Kill feeds kept at once. Small: one feed can hold thousands of raw kill events.
const MAX_KILL_FEEDS: usize = 64;

/// Filters that define one guild battle catalog.
#[derive(Debug, Clone)]
pub struct GuildCatalogQuery {
    pub guild_id: String,
    pub min_players: i64,
    pub min_guild_players: i64,
    /// Upstream list pages to walk, starting at page 1. Stops early at the last page.
    pub max_pages: u64,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct CatalogKey {
    server: String,
    query_guild_id: String,
    min_players: i64,
    min_guild_players: i64,
    max_pages: u64,
}

/// Cache key of one battle: the Albion server and the battle id.
type BattleKey = (String, i64);

/// Service exposing `AlbionBB` operations, with shared, cached lookups.
#[derive(Clone)]
pub struct AlbionBbService {
    client: AlbionBbApiClient,
    battle_cache: Arc<TtlCache<BattleKey, Arc<AlbionBbBattleDetail>>>,
    kills_cache: Arc<TtlCache<BattleKey, Arc<Vec<AlbionBbKillEvent>>>>,
    guild_cache: Arc<TtlCache<(String, String), AlbionBbGuildInfo>>,
    player_cache: Arc<TtlCache<(String, String), serde_json::Value>>,
    catalog_cache: Arc<TtlCache<CatalogKey, Arc<Vec<AlbionBbBattleSummary>>>>,
}

/// Serves `stale` when `fresh` failed and a stale value is held; logs the fallback.
fn or_stale<V>(
    fresh: Result<V, AppError>,
    stale: impl FnOnce() -> Option<V>,
    what: &str,
) -> Result<V, AppError> {
    match fresh {
        Ok(value) => Ok(value),
        Err(error) => match stale() {
            Some(value) => {
                tracing::warn!(error = %error, what, "Albion upstream failed, serving a stale copy");
                Ok(value)
            }
            None => Err(error),
        },
    }
}

impl AlbionBbService {
    #[must_use]
    pub fn new(client: AlbionBbApiClient) -> Self {
        Self {
            client,
            battle_cache: Arc::new(TtlCache::new(MAX_CACHE_ENTRIES)),
            kills_cache: Arc::new(TtlCache::new(MAX_KILL_FEEDS)),
            guild_cache: Arc::new(TtlCache::new(MAX_CACHE_ENTRIES)),
            player_cache: Arc::new(TtlCache::new(MAX_CACHE_ENTRIES)),
            catalog_cache: Arc::new(TtlCache::new(MAX_CACHE_ENTRIES)),
        }
    }

    /// Whether the upstream recently answered 429 and the shared pause is still running.
    #[must_use]
    pub fn is_rate_limited(&self) -> bool {
        self.client.is_rate_limited()
    }

    /// Drops a battle's cached detail and kill feed, so the next read fetches both again.
    pub fn forget_battle(&self, server: Option<&str>, battle_id: i64) {
        let key = (normalize_server(server), battle_id);
        self.battle_cache.remove(&key);
        self.kills_cache.remove(&key);
    }

    /// Fetches battles matching the given filters (uncached — list views must
    /// reflect new battles as they happen). Each entry also refreshes that
    /// battle's cached detail, since the list carries the full player list.
    pub async fn get_battles(
        &self,
        server: Option<&str>,
        filters: &AlbionBbBattlesFilters,
    ) -> Result<(Vec<AlbionBbBattleSummary>, AlbionBbPageMeta), AppError> {
        let server = normalize_server(server);
        let (battles, meta) = self
            .client
            .get_battle_details_page(Some(&server), filters)
            .await?;
        let now = Utc::now();
        let summaries = battles
            .into_iter()
            .map(|battle| {
                let ttl = battle_cache_ttl(&battle, now);
                let summary = battle.summary.clone();
                self.battle_cache
                    .insert((server.clone(), summary.id), Arc::new(battle), ttl);
                summary
            })
            .collect();
        Ok((summaries, meta))
    }

    /// Returns the battles of a guild across up to `query.max_pages` upstream
    /// pages, deduplicated by battle id, in upstream order.
    ///
    /// The result is shared by every clone of this service and cached for
    /// [`CATALOG_CACHE_TTL`]. Concurrent misses for the same query wait for one
    /// walk of the pages instead of starting their own.
    ///
    /// A walk that fails after its first page keeps the pages it read and caches them for
    /// [`PARTIAL_CATALOG_TTL`] only. When the walk fails outright and an expired catalog is
    /// still held, that stale catalog is returned.
    ///
    /// # Errors
    /// Returns the upstream error of the first page when no stale catalog is held; nothing is
    /// cached then.
    pub async fn guild_battle_catalog(
        &self,
        server: Option<&str>,
        query: &GuildCatalogQuery,
    ) -> Result<Arc<Vec<AlbionBbBattleSummary>>, AppError> {
        let server = normalize_server(server);
        let key = catalog_key(&server, query);
        let fresh = self
            .catalog_cache
            .get_or_fetch(key.clone(), || async {
                let (items, complete) = self.walk_catalog(&server, query).await?;
                let ttl = if complete {
                    CATALOG_CACHE_TTL
                } else {
                    PARTIAL_CATALOG_TTL
                };
                Ok((Arc::new(items), ttl))
            })
            .await;
        or_stale(
            fresh,
            || self.catalog_cache.get_stale(&key),
            "guild battle catalog",
        )
    }

    /// Walks the catalog again, bypassing the cache, and stores the result for later readers.
    ///
    /// For the admin-forced refresh, which must see battles the cached catalog does not know.
    ///
    /// # Errors
    /// Returns the upstream error of the first page.
    pub async fn refresh_guild_battle_catalog(
        &self,
        server: Option<&str>,
        query: &GuildCatalogQuery,
    ) -> Result<Arc<Vec<AlbionBbBattleSummary>>, AppError> {
        let server = normalize_server(server);
        let (items, complete) = self.walk_catalog(&server, query).await?;
        let items = Arc::new(items);
        let ttl = if complete {
            CATALOG_CACHE_TTL
        } else {
            PARTIAL_CATALOG_TTL
        };
        self.catalog_cache
            .insert(catalog_key(&server, query), Arc::clone(&items), ttl);
        Ok(items)
    }

    /// Reads up to `query.max_pages` upstream pages. Returns the battles and whether the walk
    /// read every page it meant to (`false` when a later page failed and was skipped).
    async fn walk_catalog(
        &self,
        server: &str,
        query: &GuildCatalogQuery,
    ) -> Result<(Vec<AlbionBbBattleSummary>, bool), AppError> {
        tracing::debug!(
            server = %server,
            guild_id = %query.guild_id,
            max_pages = query.max_pages,
            "fetching guild battle catalog"
        );
        let mut items = Vec::new();
        let mut seen = HashSet::new();
        let now = Utc::now();
        for page in 1..=query.max_pages {
            let filters = AlbionBbBattlesFilters {
                search: None,
                guild_id: Some(query.guild_id.clone()),
                min_players: Some(query.min_players),
                min_guild_players: Some(query.min_guild_players),
                page: Some(page),
            };
            let (battles, meta) = match self
                .client
                .get_battle_details_page(Some(server), &filters)
                .await
            {
                Ok(result) => result,
                // The first page is the newest battles: without it there is nothing useful to
                // return. A later page failing (a 429, a timeout on a deep offset) used to throw
                // away every page already read and abort the whole sync cycle with it.
                Err(error) if page == 1 => return Err(error),
                Err(error) => {
                    tracing::warn!(
                        page,
                        error = %error,
                        "guild battle catalog walk stopped early, keeping the pages read"
                    );
                    return Ok((items, false));
                }
            };
            for battle in battles {
                if seen.insert(battle.summary.id) {
                    // List entries carry the full player list, so they
                    // spare the detail views one request per battle.
                    let ttl = battle_cache_ttl(&battle, now);
                    let summary = battle.summary.clone();
                    self.battle_cache
                        .insert((server.to_string(), summary.id), Arc::new(battle), ttl);
                    items.push(summary);
                }
            }
            if meta.exhausted {
                break;
            }
        }
        Ok((items, true))
    }

    /// Fetches a single battle by id, serving it from cache while fresh. The
    /// cache lifetime depends on whether the battle has settled.
    pub async fn get_battle(
        &self,
        server: Option<&str>,
        battle_id: i64,
    ) -> Result<Arc<AlbionBbBattleDetail>, AppError> {
        let server = normalize_server(server);
        let key = (server.clone(), battle_id);
        let fresh = self
            .battle_cache
            .get_or_fetch(key.clone(), || async {
                let detail = self.client.get_battle(Some(&server), battle_id).await?;
                let ttl = battle_cache_ttl(&detail, Utc::now());
                Ok((Arc::new(detail), ttl))
            })
            .await;
        or_stale(fresh, || self.battle_cache.get_stale(&key), "battle detail")
    }

    /// Fetches a battle's kill events.
    ///
    /// Cached for [`IN_PROGRESS_BATTLE_TTL`] while the battle may still receive kills and for
    /// [`SETTLED_KILLS_TTL`] once its cached detail says it has settled. Concurrent reads of one
    /// feed share a single walk of its pages. Not served stale: a partial kill feed would be
    /// persisted as if it were complete.
    pub async fn get_battle_kills(
        &self,
        server: Option<&str>,
        battle_id: i64,
    ) -> Result<Vec<AlbionBbKillEvent>, AppError> {
        let server = normalize_server(server);
        let key = (server.clone(), battle_id);
        let kills = self
            .kills_cache
            .get_or_fetch(key, || async {
                let kills = self.client.get_battle_kills(Some(&server), battle_id).await?;
                Ok((Arc::new(kills), self.kills_ttl(&server, battle_id)))
            })
            .await?;
        Ok(kills.as_ref().clone())
    }

    /// Cache lifetime of a kill feed, from the battle's cached detail.
    fn kills_ttl(&self, server: &str, battle_id: i64) -> Duration {
        let settled = self
            .battle_cache
            .get_stale(&(server.to_string(), battle_id))
            .is_some_and(|detail| battle_cache_ttl(&detail, Utc::now()) == RESOURCE_CACHE_TTL);
        if settled {
            SETTLED_KILLS_TTL
        } else {
            IN_PROGRESS_BATTLE_TTL
        }
    }

    /// Fetches a player's gameinfo profile, cached for [`PLAYER_CACHE_TTL`] and single-flight
    /// per player, served stale when the upstream fails.
    pub async fn get_player_stats(
        &self,
        server: Option<&str>,
        player_id: &str,
        min_players: Option<i64>,
    ) -> Result<serde_json::Value, AppError> {
        let server = normalize_server(server);
        let key = (server.clone(), player_id.to_string());
        let fresh = self
            .player_cache
            .get_or_fetch(key.clone(), || async {
                let stats = self
                    .client
                    .get_player_stats(Some(&server), player_id, min_players)
                    .await?;
                Ok((stats, PLAYER_CACHE_TTL))
            })
            .await;
        or_stale(fresh, || self.player_cache.get_stale(&key), "player profile")
    }

    /// Fetches guild info, serving from cache when fresh and stale when the upstream fails.
    pub async fn get_guild(
        &self,
        server: Option<&str>,
        guild_id: &str,
    ) -> Result<AlbionBbGuildInfo, AppError> {
        let server = normalize_server(server);
        let key = (server.clone(), guild_id.to_string());
        let fresh = self
            .guild_cache
            .get_or_fetch(key.clone(), || async {
                let info = self.client.get_guild(Some(&server), guild_id).await?;
                Ok((info, RESOURCE_CACHE_TTL))
            })
            .await;
        or_stale(fresh, || self.guild_cache.get_stale(&key), "guild info")
    }
}

fn catalog_key(server: &str, query: &GuildCatalogQuery) -> CatalogKey {
    CatalogKey {
        server: server.to_string(),
        query_guild_id: query.guild_id.clone(),
        min_players: query.min_players,
        min_guild_players: query.min_guild_players,
        max_pages: query.max_pages,
    }
}

/// Cache lifetime of a battle detail. A battle is final only once it ended more
/// than [`BATTLE_SETTLE_WINDOW`] ago; before that, or when the end time is
/// missing or unparseable, the detail is kept for [`IN_PROGRESS_BATTLE_TTL`].
#[must_use]
pub fn battle_cache_ttl(detail: &AlbionBbBattleDetail, now: DateTime<Utc>) -> Duration {
    let settled = DateTime::parse_from_rfc3339(&detail.summary.end_time)
        .is_ok_and(|ended| now.signed_duration_since(ended) >= BATTLE_SETTLE_WINDOW);
    if settled {
        RESOURCE_CACHE_TTL
    } else {
        IN_PROGRESS_BATTLE_TTL
    }
}

impl Default for AlbionBbService {
    fn default() -> Self {
        Self::new(AlbionBbApiClient::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::albionbb::test_support::{json_ok, serve};
    use std::sync::Arc;

    const BATTLE_JSON: &str = r#"{"albionId": 42, "startedAt": "2026-08-01T00:00:00Z", "finishedAt": "2026-08-01T00:30:00Z", "totalFame": 1000, "totalKills": 5, "totalPlayers": 10, "guilds": [], "players": []}"#;

    fn detail_ending(end_time: &str) -> AlbionBbBattleDetail {
        serde_json::from_str(&format!(
            r#"{{"albionId": 1, "startedAt": "2026-08-01T00:00:00Z", "finishedAt": "{end_time}", "guilds": [], "players": []}}"#
        ))
        .expect("detail json")
    }

    #[test]
    fn settled_battle_is_cached_for_a_day() {
        let now = DateTime::parse_from_rfc3339("2026-08-01T01:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(
            battle_cache_ttl(&detail_ending("2026-08-01T00:30:00Z"), now),
            RESOURCE_CACHE_TTL
        );
    }

    #[test]
    fn running_or_just_ended_battle_gets_a_short_ttl() {
        let now = DateTime::parse_from_rfc3339("2026-08-01T01:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        // Ended five minutes ago: still inside the settle window.
        assert_eq!(
            battle_cache_ttl(&detail_ending("2026-08-01T00:55:00Z"), now),
            IN_PROGRESS_BATTLE_TTL
        );
        // No end time yet: still running.
        assert_eq!(
            battle_cache_ttl(&detail_ending(""), now),
            IN_PROGRESS_BATTLE_TTL
        );
    }

    #[tokio::test]
    async fn battle_detail_is_fetched_once_while_fresh() {
        let upstream = serve(vec![json_ok(BATTLE_JSON)]).await;
        let service = AlbionBbService::new(AlbionBbApiClient::new(
            Some(upstream.base_url.clone()),
            None,
        ));

        let first = service.get_battle(Some("eu"), 42).await.expect("first");
        let second = service
            .get_battle(Some("europe"), 42)
            .await
            .expect("second");

        assert_eq!(first.summary.id, 42);
        assert!(
            Arc::ptr_eq(&first, &second),
            "cache hands out the shared value"
        );
        assert_eq!(upstream.request_count(), 1);
    }

    #[tokio::test]
    async fn guild_battle_catalog_is_walked_once_and_shared_by_clones() {
        // A full first page (51 entries) and a short second page that ends the walk.
        let page_one = format!(
            "[{}]",
            (1..=51)
                .map(|id| gameinfo_battle(id, 10))
                .collect::<Vec<_>>()
                .join(",")
        );
        // Battle 53 has too few players and is filtered out locally.
        let page_two = format!("[{},{}]", gameinfo_battle(52, 12), gameinfo_battle(53, 2));
        let upstream = serve(vec![json_ok(&page_one), json_ok(&page_two)]).await;
        let service = AlbionBbService::new(AlbionBbApiClient::new(
            Some(upstream.base_url.clone()),
            None,
        ));
        let query = GuildCatalogQuery {
            guild_id: "guild-1".to_string(),
            min_players: 10,
            min_guild_players: 1,
            max_pages: 20,
        };

        let first = service
            .guild_battle_catalog(Some("eu"), &query)
            .await
            .expect("first walk");
        let second = service
            .clone()
            .guild_battle_catalog(Some("eu"), &query)
            .await
            .expect("second walk from a clone");

        assert_eq!(
            first.iter().map(|b| b.id).collect::<Vec<_>>(),
            (1..=52).collect::<Vec<_>>()
        );
        assert_eq!(first[51].total_players, 12, "counted from the player map");
        assert_eq!(first[51].guilds[0].players, 12);
        assert!(Arc::ptr_eq(&first, &second));
        // Pages 1 and 2; the short page 2 ends the walk and there is no second walk.
        assert_eq!(upstream.request_count(), 2);

        // The walk primed the detail cache, players included.
        let detail = service.get_battle(Some("eu"), 52).await.expect("cached");
        assert_eq!(detail.players.len(), 12);
        assert_eq!(upstream.request_count(), 2);
    }

    /// A gameinfo battle-list entry: guilds and players keyed by id.
    fn gameinfo_battle(id: i64, players: usize) -> String {
        let players = (0..players)
            .map(|n| {
                format!(
                    r#""p{id}-{n}": {{"id": "p{id}-{n}", "name": "P{n}", "kills": 0, "deaths": 0,
                    "killFame": {n}, "guildName": "Guild One", "guildId": "guild-1",
                    "allianceName": "", "allianceId": ""}}"#
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!(
            r#"{{"id": {id}, "startTime": "2026-08-01T00:00:00Z", "endTime": "2026-08-01T00:30:00Z",
            "totalFame": 100, "totalKills": 1, "players": {{{players}}},
            "guilds": {{"guild-1": {{"id": "guild-1", "name": "Guild One", "kills": 1, "deaths": 0,
            "killFame": 100, "alliance": "", "allianceId": ""}}}}, "alliances": {{}}}}"#
        )
    }

    #[tokio::test]
    async fn a_catalog_walk_that_fails_after_page_one_keeps_the_pages_read() {
        let page_one = format!(
            "[{}]",
            (1..=51)
                .map(|id| gameinfo_battle(id, 10))
                .collect::<Vec<_>>()
                .join(",")
        );
        // Page 2 is gone (404 is not retried), which used to fail the whole walk.
        let upstream = serve(vec![
            json_ok(&page_one),
            crate::albionbb::test_support::status("404 Not Found", ""),
        ])
        .await;
        let service = AlbionBbService::new(AlbionBbApiClient::new(
            Some(upstream.base_url.clone()),
            None,
        ));
        let query = GuildCatalogQuery {
            guild_id: "guild-1".to_string(),
            min_players: 10,
            min_guild_players: 1,
            max_pages: 20,
        };

        let catalog = service
            .guild_battle_catalog(Some("eu"), &query)
            .await
            .expect("the first page is enough");

        assert_eq!(catalog.len(), 51);
        assert_eq!(upstream.request_count(), 2);
    }

    #[tokio::test]
    async fn concurrent_reads_of_one_kill_feed_share_a_single_fetch() {
        let upstream = serve(vec![json_ok("[]")]).await;
        let service = AlbionBbService::new(AlbionBbApiClient::new(
            Some(upstream.base_url.clone()),
            None,
        ));

        let (first, second) = tokio::join!(
            service.get_battle_kills(Some("eu"), 42),
            service.get_battle_kills(Some("eu"), 42)
        );
        first.expect("first");
        second.expect("second");
        service.get_battle_kills(Some("eu"), 42).await.expect("third");
        assert_eq!(upstream.request_count(), 1, "one short page, then the cache");

        service.forget_battle(Some("eu"), 42);
        service.get_battle_kills(Some("eu"), 42).await.expect("refetch");
        assert_eq!(upstream.request_count(), 2, "forgetting the battle bypasses the cache");
    }

    #[tokio::test]
    async fn catalog_queries_are_cached_separately() {
        let upstream = serve(vec![json_ok("[]")]).await;
        let service = AlbionBbService::new(AlbionBbApiClient::new(
            Some(upstream.base_url.clone()),
            None,
        ));
        let mut query = GuildCatalogQuery {
            guild_id: "guild-1".to_string(),
            min_players: 10,
            min_guild_players: 1,
            max_pages: 20,
        };
        service
            .guild_battle_catalog(Some("eu"), &query)
            .await
            .unwrap();
        query.min_players = 5;
        service
            .guild_battle_catalog(Some("eu"), &query)
            .await
            .unwrap();
        assert_eq!(upstream.request_count(), 2);
    }
}
