//! Battle-history client backed by the official Albion Online gameinfo API.
//!
//! The types keep their `AlbionBb*` names because the `battles`, `events` and
//! `intel` code is written against them. They used to come from the community
//! `AlbionBB` API, which now blocks server traffic behind Cloudflare. The
//! official API (`gameinfo[-ams|-sgp].albiononline.com/api/gameinfo`) serves the
//! same battles, kills and guilds, with real ids for every player, guild and
//! alliance.
//!
//! The official API keys `guilds` and `players` by id instead of listing them,
//! has no player counts, and pages with `offset`/`limit` (at most 51). The
//! response structs accept both shapes, and [`finalize_battle`] fills the
//! counts. Upstream JSON mixes `PascalCase` and camelCase keys, so the structs
//! use `#[serde(alias = ...)]` and `#[serde(default)]` liberally. Unknown fields
//! are ignored.

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use utoipa::ToSchema;

use backend_core::albion_common::normalize_server;
use backend_core::errors::AppError;
use backend_entities::battles::BattlePlayer;
use backend_runtime::backoff::BackoffPolicy;

/// Official gameinfo host per normalised server (`eu`, `na`, `asia`).
fn official_base_url(server: &str) -> &'static str {
    match server {
        "na" => "https://gameinfo.albiononline.com",
        "asia" => "https://gameinfo-sgp.albiononline.com",
        _ => "https://gameinfo-ams.albiononline.com",
    }
}

/// Largest `limit` the gameinfo API accepts on paged endpoints.
pub const GAMEINFO_PAGE_SIZE: u64 = 51;

/// Kill-feed pages read for one battle. 40 x 51 covers battles of 2,000 kills.
const MAX_KILL_PAGES: u64 = 40;

/// Sent with every request so the upstream can tell who is calling.
const USER_AGENT: &str = "WeaklingsManager/1.0 (guild battle tracker)";

/// Default request timeout if the caller does not specify one.
const DEFAULT_TIMEOUT_SECS: u64 = 60;

/// Requests in flight at once across every clone of one client, so a burst of
/// tenant workers and HTTP callers cannot overrun the shared upstream.
const MAX_CONCURRENT_REQUESTS: usize = 4;

/// Retries after the first attempt for HTTP 5xx and connection failures.
/// Timeouts are not retried: a slow upstream would multiply the caller's wait.
const MAX_RETRIES: u32 = 2;

/// Retries after the first attempt for HTTP 429. One more than for other failures, because a
/// rate limit clears by itself once the `Retry-After` delay has passed.
const MAX_RATE_LIMIT_RETRIES: u32 = 3;

/// Delay between attempts when the upstream sends no usable `Retry-After`.
const RETRY_POLICY: BackoffPolicy = BackoffPolicy {
    base: Duration::from_millis(500),
    cap: Duration::from_secs(8),
    max_exponent: 4,
    jitter: 0.2,
};

/// Upper bound honoured for a `Retry-After` header.
const MAX_RETRY_AFTER: Duration = Duration::from_secs(30);

/// Pagination metadata returned alongside a list of battles.
///
/// The upstream returns a raw array, not an envelope with totals, so the totals
/// are always `None`. `exhausted` says whether the upstream page was short, i.e.
/// the last one. Callers must stop paging on it rather than on an empty result,
/// because the player-count filters apply locally and can empty a full page.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AlbionBbPageMeta {
    /// Total number of results across all pages, if known.
    pub total_results: Option<i64>,
    /// Total number of pages, if known.
    pub total_pages: Option<i64>,
    /// `true` when the upstream has no further pages.
    #[serde(skip)]
    pub exhausted: bool,
}

/// Accepts a list, an object keyed by id (gameinfo's shape) or `null`.
fn vec_or_map<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged, bound = "T: Deserialize<'de>")]
    enum VecOrMap<T> {
        Vec(Vec<T>),
        Map(std::collections::BTreeMap<String, T>),
    }
    Ok(match Option::<VecOrMap<T>>::deserialize(deserializer)? {
        Some(VecOrMap::Vec(items)) => items,
        Some(VecOrMap::Map(items)) => items.into_values().collect(),
        None => Vec::new(),
    })
}

fn deserialize_non_empty_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    Ok(opt.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }))
}

/// A guild entry nested inside an `AlbionBB` battle.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbGuild {
    /// `AlbionBB` opaque guild id.
    #[serde(
        alias = "AlbionId",
        alias = "albionId",
        alias = "Id",
        alias = "id",
        default
    )]
    pub id: String,
    /// Guild name.
    #[serde(alias = "Name", alias = "name", default)]
    pub name: String,
    /// Alliance name, if in an alliance.
    #[serde(
        alias = "Alliance",
        alias = "alliance",
        alias = "AllianceName",
        alias = "allianceName",
        alias = "AllianceTag",
        alias = "allianceTag",
        alias = "alliance_name",
        alias = "alliance_tag",
        alias = "Alliance_Name",
        alias = "Alliance_Tag",
        alias = "Tag",
        alias = "tag",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_name: Option<String>,
    /// Alliance id, if in an alliance.
    #[serde(
        alias = "AllianceId",
        alias = "allianceId",
        alias = "alliance_id",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_id: Option<String>,
    /// Number of players from this guild in the battle.
    #[serde(alias = "Players", alias = "players", default)]
    pub players: i64,
    /// Kills attributable to this guild.
    #[serde(alias = "Kills", alias = "kills", default)]
    pub kills: i64,
    /// Deaths attributable to this guild.
    #[serde(alias = "Deaths", alias = "deaths", default)]
    pub deaths: i64,
    /// Kill fame attributable to this guild.
    #[serde(alias = "KillFame", alias = "killFame", alias = "fame", default)]
    pub kill_fame: i64,
    /// Whether this guild was the winner of the battle.
    #[serde(alias = "Winner", alias = "winner", alias = "won", default)]
    pub winner: bool,
    /// Average item power of guild members.
    #[serde(
        alias = "Ip",
        alias = "ip",
        alias = "ItemPower",
        alias = "itemPower",
        alias = "AverageItemPower",
        alias = "averageItemPower",
        default
    )]
    pub average_item_power: f64,
}

/// A player entry nested inside an `AlbionBB` battle.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbPlayer {
    /// `AlbionBB` opaque player id. Not currently exposed by `AlbionBB`'s battle-detail player list.
    #[serde(alias = "Id", alias = "id", default)]
    pub id: String,
    /// Player display name.
    #[serde(alias = "Name", alias = "name", default)]
    pub name: String,
    /// Guild id the player belonged to during the battle. Not currently exposed by `AlbionBB` here.
    #[serde(alias = "GuildId", alias = "guildId", default)]
    pub guild_id: String,
    /// Guild name the player belonged to during the battle.
    #[serde(alias = "GuildName", alias = "guildName", default)]
    pub guild_name: String,
    /// Alliance name the player belonged to during the battle.
    #[serde(
        alias = "Alliance",
        alias = "alliance",
        alias = "AllianceName",
        alias = "allianceName",
        alias = "AllianceTag",
        alias = "allianceTag",
        alias = "alliance_name",
        alias = "alliance_tag",
        alias = "Alliance_Name",
        alias = "Alliance_Tag",
        alias = "Tag",
        alias = "tag",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_name: Option<String>,
    /// Alliance id the player belonged to during the battle.
    #[serde(
        alias = "AllianceId",
        alias = "allianceId",
        alias = "alliance_id",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_id: Option<String>,
    /// Kills attributable to this player.
    #[serde(alias = "Kills", alias = "kills", default)]
    pub kills: i64,
    /// Deaths attributable to this player.
    #[serde(alias = "Deaths", alias = "deaths", default)]
    pub deaths: i64,
    /// Kill fame attributable to this player.
    #[serde(alias = "KillFame", alias = "killFame", default)]
    pub kill_fame: i64,
    /// Death fame attributable to this player.
    #[serde(alias = "DeathFame", alias = "deathFame", default)]
    pub death_fame: i64,
    /// Average item power of this player during the battle.
    #[serde(
        alias = "Ip",
        alias = "ip",
        alias = "ItemPower",
        alias = "itemPower",
        default
    )]
    pub item_power: f64,
}

impl From<&AlbionBbPlayer> for BattlePlayer {
    fn from(p: &AlbionBbPlayer) -> Self {
        Self {
            id: p.id.clone(),
            name: p.name.clone(),
            guild_id: p.guild_id.clone(),
            guild_name: p.guild_name.clone(),
            alliance_name: p.alliance_name.clone(),
            alliance_id: p.alliance_id.clone(),
            kills: p.kills,
            deaths: p.deaths,
            kill_fame: p.kill_fame,
            death_fame: p.death_fame,
            item_power: p.item_power,
            is_friendly: false,
            ..Self::default()
        }
    }
}

/// A battle entry as returned by `AlbionBB`'s battle-listing endpoints.
///
/// Only the fields used downstream are modelled; unknown fields are ignored.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbBattleSummary {
    /// `AlbionBB` opaque battle id (numeric upstream).
    #[serde(
        alias = "AlbionId",
        alias = "albionId",
        alias = "Id",
        alias = "BattleId",
        alias = "battleId",
        alias = "id",
        default
    )]
    pub id: i64,
    /// Battle start time as an ISO 8601 string.
    #[serde(
        alias = "StartedAt",
        alias = "startedAt",
        alias = "StartTime",
        alias = "startTime",
        default
    )]
    pub start_time: String,
    /// Battle end time as an ISO 8601 string.
    #[serde(
        alias = "FinishedAt",
        alias = "finishedAt",
        alias = "EndTime",
        alias = "endTime",
        default
    )]
    pub end_time: String,
    /// Total number of players across all guilds.
    #[serde(
        alias = "TotalPlayers",
        alias = "totalPlayers",
        alias = "players",
        default
    )]
    pub total_players: i64,
    /// Total number of kills in the battle.
    #[serde(alias = "TotalKills", alias = "totalKills", alias = "kills", default)]
    pub total_kills: i64,
    /// Total fame generated by the battle.
    #[serde(alias = "TotalFame", alias = "totalFame", alias = "fame", default)]
    pub total_fame: i64,
    /// Per-guild breakdown. May be partial on list endpoints and richer on detail.
    #[serde(
        alias = "Guilds",
        alias = "guilds",
        default,
        deserialize_with = "vec_or_map"
    )]
    pub guilds: Vec<AlbionBbGuild>,
}

/// A full battle detail entry, extending the summary with per-player breakdown.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbBattleDetail {
    /// All summary fields inlined.
    #[serde(flatten)]
    pub summary: AlbionBbBattleSummary,
    /// Per-player breakdown (may be empty if upstream omits it from detail).
    #[serde(
        alias = "Players",
        alias = "players",
        default,
        deserialize_with = "vec_or_map"
    )]
    pub players: Vec<AlbionBbPlayer>,
}

/// Fills what gameinfo leaves out and orders what it returns unordered.
///
/// Gameinfo has no total or per-guild player counts, so they are counted from
/// the player list; counts the upstream did send are kept. Guilds and players
/// arrive as id-keyed objects, so both are sorted by kill fame, highest first.
pub fn finalize_battle(detail: &mut AlbionBbBattleDetail) {
    if detail.summary.total_players == 0 {
        detail.summary.total_players = i64::try_from(detail.players.len()).unwrap_or(i64::MAX);
    }
    for guild in &mut detail.summary.guilds {
        if guild.players == 0 {
            let count = detail
                .players
                .iter()
                .filter(|player| {
                    if guild.id.is_empty() {
                        player.guild_name.eq_ignore_ascii_case(&guild.name)
                    } else {
                        player.guild_id == guild.id
                    }
                })
                .count();
            guild.players = i64::try_from(count).unwrap_or(i64::MAX);
        }
    }
    detail
        .summary
        .guilds
        .sort_by_key(|guild| std::cmp::Reverse(guild.kill_fame));
    detail
        .players
        .sort_by_key(|player| std::cmp::Reverse(player.kill_fame));
}

/// Whether a battle passes the list filters, which gameinfo cannot apply itself.
fn battle_matches_filters(battle: &AlbionBbBattleDetail, filters: &AlbionBbBattlesFilters) -> bool {
    let summary = &battle.summary;
    if filters
        .min_players
        .is_some_and(|min| summary.total_players < min)
    {
        return false;
    }
    if let (Some(min), Some(guild_id)) = (filters.min_guild_players, filters.guild_id.as_deref())
        && summary
            .guilds
            .iter()
            .find(|guild| guild.id == guild_id)
            .is_none_or(|guild| guild.players < min)
    {
        return false;
    }
    let Some(needle) = filters
        .search
        .as_deref()
        .map(str::trim)
        .filter(|needle| !needle.is_empty())
        .map(str::to_lowercase)
    else {
        return true;
    };
    let hit = |value: &str| value.to_lowercase().contains(&needle);
    summary.id.to_string().contains(&needle)
        || summary
            .guilds
            .iter()
            .any(|guild| hit(&guild.name) || guild.alliance_name.as_deref().is_some_and(hit))
        || battle.players.iter().any(|player| hit(&player.name))
}

/// A kill participant (killer or victim) inside a kill event.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbKillParticipant {
    /// `AlbionBB` opaque player id.
    #[serde(alias = "Id", alias = "id", default)]
    pub id: String,
    /// Player display name.
    #[serde(alias = "Name", alias = "name", default)]
    pub name: String,
    /// Guild id, if upstream includes it.
    #[serde(
        alias = "GuildId",
        alias = "guildId",
        alias = "guild_id",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub guild_id: Option<String>,
    /// Guild name, if upstream includes it.
    #[serde(
        alias = "GuildName",
        alias = "guildName",
        alias = "guild_name",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub guild_name: Option<String>,
    /// Alliance name, if upstream includes it; the alliance tag when only that was sent.
    #[serde(
        alias = "Alliance",
        alias = "alliance",
        alias = "AllianceName",
        alias = "allianceName",
        alias = "Alliance_Name",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_name: Option<String>,
    /// Alliance tag. Gameinfo sends it next to `AllianceName` (usually empty), so it needs its
    /// own field: two keys aliased onto one field fail the whole event with "duplicate field".
    /// Read only as a fallback for `alliance_name`, see [`Self::fill_alliance_from_tag`].
    #[serde(
        alias = "AllianceTag",
        alias = "allianceTag",
        alias = "Alliance_Tag",
        alias = "Tag",
        alias = "tag",
        default,
        skip_serializing,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_tag: Option<String>,
    /// Alliance id, if upstream includes it.
    #[serde(
        alias = "AllianceId",
        alias = "allianceId",
        alias = "alliance_id",
        default,
        deserialize_with = "deserialize_non_empty_string"
    )]
    pub alliance_id: Option<String>,
    /// Average item power of this participant in the kill event.
    #[serde(
        alias = "AverageItemPower",
        alias = "averageItemPower",
        alias = "Ip",
        alias = "ip",
        default
    )]
    pub average_item_power: f64,
}

impl AlbionBbKillParticipant {
    /// Uses the alliance tag as the alliance name when upstream sent no name.
    fn fill_alliance_from_tag(&mut self) {
        if self.alliance_name.is_none() {
            self.alliance_name.clone_from(&self.alliance_tag);
        }
    }
}

/// A kill event inside a battle, as returned by `/battles/kills?ids=`.
///
/// `raw` captures the entire upstream JSON object verbatim, so the frontend can
/// render any `AlbionBB` field we did not model explicitly.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbKillEvent {
    /// `AlbionBB` kill event id.
    #[serde(
        alias = "EventId",
        alias = "eventId",
        alias = "id",
        alias = "Id",
        default
    )]
    pub event_id: i64,
    /// Kill timestamp as an ISO 8601 string.
    #[serde(
        alias = "TimeStamp",
        alias = "timeStamp",
        alias = "Time",
        alias = "time",
        default
    )]
    pub time: String,
    /// The killer.
    #[serde(alias = "Killer", alias = "killer", default)]
    pub killer: AlbionBbKillParticipant,
    /// The victim.
    #[serde(alias = "Victim", alias = "victim", default)]
    pub victim: AlbionBbKillParticipant,
    /// Killer average item power.
    #[serde(
        alias = "KillerItemPower",
        alias = "killerItemPower",
        alias = "killerAverageItemPower",
        default
    )]
    pub killer_item_power: f64,
    /// Victim average item power.
    #[serde(
        alias = "VictimItemPower",
        alias = "victimItemPower",
        alias = "victimAverageItemPower",
        default
    )]
    pub victim_item_power: f64,
    /// Total fame awarded for this kill.
    #[serde(
        alias = "TotalVictimKillFame",
        alias = "totalVictimKillFame",
        alias = "TotalKillFame",
        alias = "totalKillFame",
        alias = "KillFame",
        alias = "killFame",
        alias = "Fame",
        alias = "fame",
        default
    )]
    pub total_kill_fame: i64,
    /// The entire upstream kill event preserved verbatim.
    #[serde(default, skip_serializing)]
    pub raw: serde_json::Value,
}

/// Generic guild info as returned by `/guilds/{id}`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlbionBbGuildInfo {
    /// `AlbionBB` opaque guild id.
    #[serde(
        alias = "AlbionId",
        alias = "albionId",
        alias = "Id",
        alias = "id",
        default
    )]
    pub id: String,
    /// Guild name.
    #[serde(alias = "Name", alias = "name", default)]
    pub name: String,
    /// Raw payload preserved verbatim.
    #[serde(default, skip_serializing)]
    pub raw: serde_json::Value,
}

/// Optional filters accepted by `/battles`.
#[derive(Debug, Clone, Default)]
pub struct AlbionBbBattlesFilters {
    /// Free-text search string (sets the `search` query param).
    pub search: Option<String>,
    /// Restrict to battles involving this guild (sets `guildId`).
    pub guild_id: Option<String>,
    /// Minimum total players threshold.
    pub min_players: Option<i64>,
    /// Minimum players from the queried guild.
    pub min_guild_players: Option<i64>,
    /// 1-indexed page number.
    pub page: Option<u64>,
}

/// Thin typed HTTP client for the official Albion gameinfo API.
#[derive(Clone)]
pub struct AlbionBbApiClient {
    http: reqwest::Client,
    /// One host for every server, when overridden (tests, a proxy). `None`
    /// picks the official host of each request's server.
    base_url: Option<String>,
    gate: Arc<Semaphore>,
    retry: BackoffPolicy,
    /// Until when every request waits after the upstream answered 429. Shared by every clone,
    /// so one rate-limited call holds back the sync workers and the HTTP callers alike instead
    /// of each of them hitting the limit again.
    pause: Arc<std::sync::Mutex<Option<tokio::time::Instant>>>,
}

impl AlbionBbApiClient {
    /// Builds a client. An empty `base_url`, or one still pointing at the
    /// retired `AlbionBB` API, selects the official per-server hosts.
    #[must_use]
    pub fn new(base_url: Option<String>, timeout_secs: Option<u64>) -> Self {
        let base_url = base_url
            .map(|url| url.trim().trim_end_matches('/').to_string())
            .filter(|url| !url.is_empty() && !url.contains("albionbb.com"));
        let timeout = Duration::from_secs(timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS));
        let http = reqwest::Client::builder()
            .timeout(timeout)
            .user_agent(USER_AGENT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            http,
            base_url,
            gate: Arc::new(Semaphore::new(MAX_CONCURRENT_REQUESTS)),
            retry: RETRY_POLICY,
            pause: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    /// Whether the upstream asked us to slow down and the pause has not run out yet.
    ///
    /// The battle-sync worker checks this between battles, so a rate-limited cycle stops early
    /// instead of queueing more requests behind the pause.
    #[must_use]
    pub fn is_rate_limited(&self) -> bool {
        self.pause_until()
            .is_some_and(|until| until > tokio::time::Instant::now())
    }

    fn pause_until(&self) -> Option<tokio::time::Instant> {
        *self
            .pause
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Holds every request of this client (and its clones) back for `delay`.
    fn pause_for(&self, delay: Duration) {
        let until = tokio::time::Instant::now() + delay;
        let mut pause = self
            .pause
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pause.is_none_or(|current| current < until) {
            *pause = Some(until);
        }
    }

    /// Waits out a pause set by an earlier 429, if one is still running.
    async fn wait_out_pause(&self) {
        if let Some(until) = self.pause_until()
            && until > tokio::time::Instant::now()
        {
            tokio::time::sleep_until(until).await;
        }
    }

    /// Full URL of a gameinfo `path` (starting with `/`) on `server`'s host.
    fn url(&self, server: &str, path: &str) -> String {
        let base = self
            .base_url
            .as_deref()
            .unwrap_or_else(|| official_base_url(server));
        format!("{base}/api/gameinfo{path}")
    }

    /// Replaces the retry delays, so tests do not wait on real backoff.
    #[cfg(test)]
    #[must_use]
    pub fn with_retry_policy(mut self, retry: BackoffPolicy) -> Self {
        self.retry = retry;
        self
    }

    /// Builds a query string from a slice of `(key, optional value)` pairs.
    fn build_query(params: &[(&str, Option<String>)]) -> String {
        let pairs: Vec<String> = params
            .iter()
            .filter_map(|(k, v)| {
                v.as_ref()
                    .map(|val| format!("{k}={}", urlencoding::encode(val)))
            })
            .collect();
        if pairs.is_empty() {
            String::new()
        } else {
            format!("?{}", pairs.join("&"))
        }
    }

    /// GETs `path` and decodes the JSON body.
    ///
    /// Each attempt holds one permit of the shared gate. 429, 5xx and connection
    /// failures are retried up to `MAX_RETRIES` times, waiting for the
    /// `Retry-After` header when present and for the jittered `retry` policy
    /// otherwise. A 404 maps to `NotFound`; everything else to `UpstreamService`.
    async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        server: &str,
        path: &str,
    ) -> Result<T, AppError> {
        let url = self.url(server, path);
        let mut attempt: u32 = 0;
        loop {
            self.wait_out_pause().await;
            let response = {
                let _permit = self.gate.acquire().await.map_err(|_| {
                    AppError::UpstreamService("Albion gameinfo gate closed".to_string())
                })?;
                self.http.get(&url).send().await
            };

            let mut rate_limited = false;
            let retry_after = match response {
                Err(error) if error.is_connect() && attempt < MAX_RETRIES => None,
                Err(error) => {
                    return Err(AppError::UpstreamService(format!(
                        "Failed to contact the Albion gameinfo API: {error}"
                    )));
                }
                Ok(response) => {
                    let status = response.status();
                    if status == reqwest::StatusCode::NOT_FOUND {
                        return Err(AppError::NotFound(format!(
                            "Albion gameinfo resource not found: {url}"
                        )));
                    }
                    if status.is_success() {
                        return response.json::<T>().await.map_err(|e| {
                            AppError::UpstreamService(format!(
                                "Failed to parse Albion gameinfo response from {url}: {e}"
                            ))
                        });
                    }
                    rate_limited = status == reqwest::StatusCode::TOO_MANY_REQUESTS;
                    let budget = if rate_limited {
                        MAX_RATE_LIMIT_RETRIES
                    } else {
                        MAX_RETRIES
                    };
                    let retryable = rate_limited || status.is_server_error();
                    if !retryable || attempt >= budget {
                        if rate_limited {
                            // Keep the others off the upstream for a while even though this
                            // caller gives up.
                            let pause = retry_after_header(&response).unwrap_or_else(|| {
                                self.retry.delay(attempt, &mut rand::thread_rng())
                            });
                            self.pause_for(pause);
                            return Err(AppError::UpstreamService(format!(
                                "The Albion gameinfo API is rate limiting requests (429) for \
                                 {url}; try again in a minute"
                            )));
                        }
                        return Err(AppError::UpstreamService(format!(
                            "Albion gameinfo API returned {status} for {url}"
                        )));
                    }
                    retry_after_header(&response)
                }
            };

            let delay =
                retry_after.unwrap_or_else(|| self.retry.delay(attempt, &mut rand::thread_rng()));
            if rate_limited {
                self.pause_for(delay);
            }
            tracing::warn!(
                attempt = attempt + 1,
                delay_ms = u64::try_from(delay.as_millis()).unwrap_or(u64::MAX),
                path,
                "Albion gameinfo request failed transiently, retrying"
            );
            tokio::time::sleep(delay).await;
            attempt += 1;
        }
    }

    /// Fetches one page of battles, with each battle's full player list.
    ///
    /// Gameinfo's battle list already carries every player, guild and alliance,
    /// so these entries equal the single-battle detail and can prime its cache.
    /// `filters.page` is 1-indexed and maps to `offset`; the player-count and
    /// search filters apply locally, so read [`AlbionBbPageMeta::exhausted`] to
    /// know when to stop paging.
    pub async fn get_battle_details_page(
        &self,
        server: Option<&str>,
        filters: &AlbionBbBattlesFilters,
    ) -> Result<(Vec<AlbionBbBattleDetail>, AlbionBbPageMeta), AppError> {
        let server = normalize_server(server);
        let page = filters.page.unwrap_or(1).max(1);
        let query = Self::build_query(&[
            (
                "offset",
                Some(((page - 1) * GAMEINFO_PAGE_SIZE).to_string()),
            ),
            ("limit", Some(GAMEINFO_PAGE_SIZE.to_string())),
            ("sort", Some("recent".to_string())),
            ("guildId", filters.guild_id.clone()),
        ]);
        let mut battles: Vec<AlbionBbBattleDetail> =
            self.get_json(&server, &format!("/battles{query}")).await?;
        let exhausted = (battles.len() as u64) < GAMEINFO_PAGE_SIZE;
        for battle in &mut battles {
            finalize_battle(battle);
        }
        battles.retain(|battle| battle_matches_filters(battle, filters));
        Ok((
            battles,
            AlbionBbPageMeta {
                total_results: None,
                total_pages: None,
                exhausted,
            },
        ))
    }

    /// Fetches one page of battle summaries; see [`Self::get_battle_details_page`].
    pub async fn get_battles(
        &self,
        server: Option<&str>,
        filters: &AlbionBbBattlesFilters,
    ) -> Result<(Vec<AlbionBbBattleSummary>, AlbionBbPageMeta), AppError> {
        let (battles, meta) = self.get_battle_details_page(server, filters).await?;
        Ok((
            battles.into_iter().map(|battle| battle.summary).collect(),
            meta,
        ))
    }

    /// Fetches a single battle by id, including per-player breakdown.
    pub async fn get_battle(
        &self,
        server: Option<&str>,
        battle_id: i64,
    ) -> Result<AlbionBbBattleDetail, AppError> {
        let server = normalize_server(server);
        let mut battle: AlbionBbBattleDetail = self
            .get_json(&server, &format!("/battles/{battle_id}"))
            .await?;
        finalize_battle(&mut battle);
        Ok(battle)
    }

    /// Fetches every kill event of a battle, paging until a short page.
    pub async fn get_battle_kills(
        &self,
        server: Option<&str>,
        battle_id: i64,
    ) -> Result<Vec<AlbionBbKillEvent>, AppError> {
        let server = normalize_server(server);
        let mut events = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for page in 0..MAX_KILL_PAGES {
            let path = format!(
                "/events/battle/{battle_id}?offset={}&limit={GAMEINFO_PAGE_SIZE}",
                page * GAMEINFO_PAGE_SIZE
            );
            let raw_items: Vec<serde_json::Value> = self.get_json(&server, &path).await?;
            let short_page = (raw_items.len() as u64) < GAMEINFO_PAGE_SIZE;
            for raw in raw_items {
                let event = parse_kill_event(raw, &path)?;
                if seen.insert(event.event_id) {
                    events.push(event);
                }
            }
            if short_page {
                break;
            }
        }
        Ok(events)
    }

    /// Fetches a player's gameinfo profile. Returned raw because the payload is
    /// not modelled.
    pub async fn get_player_stats(
        &self,
        server: Option<&str>,
        player_id: &str,
        _min_players: Option<i64>,
    ) -> Result<serde_json::Value, AppError> {
        let server = normalize_server(server);
        let path = format!("/players/{}", urlencoding::encode(player_id));
        self.get_json(&server, &path).await
    }

    /// Fetches guild info.
    pub async fn get_guild(
        &self,
        server: Option<&str>,
        guild_id: &str,
    ) -> Result<AlbionBbGuildInfo, AppError> {
        let server = normalize_server(server);
        let path = format!("/guilds/{}", urlencoding::encode(guild_id));
        self.get_json(&server, &path).await
    }
}

/// Decodes one kill event, keeping the full upstream JSON in `raw` and falling
/// back to the participants' average item power for the event-level fields.
fn parse_kill_event(raw: serde_json::Value, path: &str) -> Result<AlbionBbKillEvent, AppError> {
    let mut event: AlbionBbKillEvent = serde_json::from_value(raw.clone()).map_err(|e| {
        AppError::UpstreamService(format!(
            "Failed to parse Albion gameinfo kill event from {path}: {e}"
        ))
    })?;
    event.raw = raw;
    event.killer.fill_alliance_from_tag();
    event.victim.fill_alliance_from_tag();
    if event.killer_item_power == 0.0 {
        event.killer_item_power = event.killer.average_item_power;
    }
    if event.victim_item_power == 0.0 {
        event.victim_item_power = event.victim.average_item_power;
    }
    Ok(event)
}

/// Parses a `Retry-After` header given in seconds, capped at `MAX_RETRY_AFTER`.
fn retry_after_header(response: &reqwest::Response) -> Option<Duration> {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()
        .map(|seconds| Duration::from_secs(seconds).min(MAX_RETRY_AFTER))
}

impl Default for AlbionBbApiClient {
    fn default() -> Self {
        Self::new(None, None)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        AlbionBbBattleDetail, AlbionBbBattleSummary, AlbionBbBattlesFilters, AlbionBbKillEvent,
        battle_matches_filters, finalize_battle, parse_kill_event,
    };

    /// Trimmed from a real `gameinfo-ams` battle: guilds and players keyed by id,
    /// no player counts.
    const GAMEINFO_BATTLE: &str = r#"{
      "id": 467740574,
      "startTime": "2026-11-29T22:05:00.000Z",
      "endTime": "2026-11-29T22:09:00.000Z",
      "timeout": "2026-11-29T22:12:00.000Z",
      "totalFame": 33997,
      "totalKills": 16,
      "clusterName": null,
      "players": {
        "4PGO5i0rQUyQw0WadY_e8w": {"name": "Heloys", "kills": 0, "deaths": 0, "killFame": 25740,
          "guildName": "LDK-ORDINAS", "guildId": "e5jdd3ZhQh6sol3qLuWtwQ",
          "allianceName": "Pyrmd", "allianceId": "z_QuE-cUSlekI45ykmaC1g", "id": "4PGO5i0rQUyQw0WadY_e8w"},
        "aaaa": {"name": "Solo", "kills": 1, "deaths": 1, "killFame": 8257,
          "guildName": "", "guildId": "", "allianceName": "", "allianceId": "", "id": "aaaa"},
        "bbbb": {"name": "Mate", "kills": 2, "deaths": 0, "killFame": 0,
          "guildName": "LDK-ORDINAS", "guildId": "e5jdd3ZhQh6sol3qLuWtwQ",
          "allianceName": "Pyrmd", "allianceId": "z_QuE-cUSlekI45ykmaC1g", "id": "bbbb"}
      },
      "guilds": {
        "e5jdd3ZhQh6sol3qLuWtwQ": {"name": "LDK-ORDINAS", "kills": 2, "deaths": 0, "killFame": 25740,
          "alliance": "Pyrmd", "allianceId": "z_QuE-cUSlekI45ykmaC1g", "id": "e5jdd3ZhQh6sol3qLuWtwQ"}
      },
      "alliances": {
        "z_QuE-cUSlekI45ykmaC1g": {"name": "Pyrmd", "kills": 2, "deaths": 0, "killFame": 25740,
          "id": "z_QuE-cUSlekI45ykmaC1g"}
      },
      "battle_TIMEOUT": 180
    }"#;

    #[test]
    fn deserializes_and_finalizes_a_gameinfo_battle() {
        let mut battle: AlbionBbBattleDetail =
            serde_json::from_str(GAMEINFO_BATTLE).expect("gameinfo battle should deserialize");
        finalize_battle(&mut battle);

        assert_eq!(battle.summary.id, 467_740_574);
        assert_eq!(battle.summary.total_players, 3);
        assert_eq!(battle.summary.guilds[0].players, 2);
        assert_eq!(
            battle.summary.guilds[0].alliance_name.as_deref(),
            Some("Pyrmd")
        );
        assert_eq!(
            battle.players[0].name, "Heloys",
            "players sorted by kill fame"
        );
        assert_eq!(
            battle.players[1].alliance_name, None,
            "blank alliance is none"
        );
    }

    #[test]
    fn local_filters_replace_the_upstream_query_parameters() {
        let mut battle: AlbionBbBattleDetail = serde_json::from_str(GAMEINFO_BATTLE).unwrap();
        finalize_battle(&mut battle);
        let guild = Some("e5jdd3ZhQh6sol3qLuWtwQ".to_string());
        let filters =
            |min_players, min_guild_players, search: Option<&str>| AlbionBbBattlesFilters {
                search: search.map(str::to_string),
                guild_id: guild.clone(),
                min_players: Some(min_players),
                min_guild_players: Some(min_guild_players),
                page: None,
            };

        assert!(battle_matches_filters(&battle, &filters(3, 2, None)));
        assert!(!battle_matches_filters(&battle, &filters(4, 1, None)));
        assert!(!battle_matches_filters(&battle, &filters(1, 3, None)));
        assert!(battle_matches_filters(
            &battle,
            &filters(1, 1, Some("pyrm"))
        ));
        assert!(battle_matches_filters(
            &battle,
            &filters(1, 1, Some("solo"))
        ));
        assert!(!battle_matches_filters(
            &battle,
            &filters(1, 1, Some("nobody"))
        ));
    }

    #[test]
    fn deserializes_real_battle_list_payload() {
        let json = r#"[
          {
            "albionId": 397700308,
            "startedAt": "2026-07-07T22:43:17.865Z",
            "totalFame": 9220600,
            "totalKills": 28,
            "totalPlayers": 83,
            "guilds": [
              { "name": "Weaklings", "alliance": "TVG", "killFame": 2392340 },
              { "name": "Black Sentinels", "alliance": "TVG", "killFame": 1386555 }
            ]
          }
        ]"#;

        let battles: Vec<AlbionBbBattleSummary> =
            serde_json::from_str(json).expect("battle list payload should deserialize");

        assert_eq!(battles.len(), 1);
        assert_eq!(battles[0].id, 397700308);
        assert_eq!(battles[0].start_time, "2026-07-07T22:43:17.865Z");
        assert_eq!(battles[0].total_players, 83);
        assert_eq!(battles[0].total_kills, 28);
        assert_eq!(battles[0].total_fame, 9220600);
        assert_eq!(battles[0].guilds[0].name, "Weaklings");
        assert_eq!(battles[0].guilds[0].kill_fame, 2392340);
    }

    #[test]
    fn deserializes_real_battle_detail_payload() {
        let json = r#"{
          "albionId": 397700308,
          "startedAt": "2026-07-07T22:43:17.865Z",
          "finishedAt": "2026-07-07T22:52:55.508Z",
          "totalFame": 9220600,
          "totalKills": 28,
          "totalPlayers": 83,
          "guilds": [
            {
              "albionId": "QG5EcSgfSLWGfUtr6d5AWw",
              "name": "Weaklings",
              "alliance": "TVG",
              "kills": 4,
              "deaths": 0,
              "killFame": 2392340,
              "players": 6,
              "ip": 1486
            }
          ],
          "players": [
            {
              "name": "Galvdon",
              "guildName": "Weaklings",
              "allianceName": "TVG",
              "kills": 3,
              "deaths": 0,
              "killFame": 394796,
              "deathFame": 0,
              "ip": 1396,
              "role": "range"
            }
          ]
        }"#;

        let battle: AlbionBbBattleDetail =
            serde_json::from_str(json).expect("battle detail payload should deserialize");

        assert_eq!(battle.summary.id, 397700308);
        assert_eq!(battle.summary.end_time, "2026-07-07T22:52:55.508Z");
        assert_eq!(battle.summary.guilds[0].id, "QG5EcSgfSLWGfUtr6d5AWw");
        assert_eq!(battle.summary.guilds[0].players, 6);
        assert_eq!(battle.players[0].name, "Galvdon");
        assert_eq!(battle.players[0].guild_name, "Weaklings");
        assert_eq!(battle.players[0].item_power, 1396.0);
    }

    #[test]
    fn deserializes_real_kill_feed_payload() {
        let json = r#"[
          {
            "EventId": 397702801,
            "TimeStamp": "2026-07-07T22:50:44.983Z",
            "TotalVictimKillFame": 380726,
            "Killer": {
              "Id": "XUBkSg3CTn2q3Cz3H2nEXQ",
              "Name": "Galvdon",
              "GuildName": "Weaklings",
              "AllianceName": "TVG",
              "AverageItemPower": 1396.40137
            },
            "Victim": {
              "Id": "gp83apeWRoyUkGdkC5xjiQ",
              "Name": "Coqo",
              "GuildName": "NoRules",
              "AllianceName": "ST4",
              "AverageItemPower": 1557.20251
            }
          }
        ]"#;

        let kills: Vec<AlbionBbKillEvent> =
            serde_json::from_str(json).expect("kill feed payload should deserialize");

        assert_eq!(kills.len(), 1);
        assert_eq!(kills[0].event_id, 397702801);
        assert_eq!(kills[0].killer.name, "Galvdon");
        assert_eq!(kills[0].killer.guild_name.as_deref(), Some("Weaklings"));
        assert_eq!(kills[0].killer.average_item_power, 1396.40137);
        assert_eq!(kills[0].total_kill_fame, 380726);
    }

    /// Gameinfo sends `AllianceName` and `AllianceTag` side by side on every participant.
    /// Both used to alias one field, so every kill feed failed with "duplicate field" and no
    /// battle was ever stored.
    #[test]
    fn kill_event_with_alliance_name_and_tag_parses() {
        let raw = serde_json::json!({
            "EventId": 475602161,
            "TimeStamp": "2026-12-21T14:55:50.213Z",
            "TotalVictimKillFame": 113595,
            "Killer": {
                "Id": "k1", "Name": "NLkirito", "GuildName": "The Lone Black Wolf",
                "AllianceName": "QQA", "AllianceId": "8jIcRnrPTeCwc6TnUGLWzw", "AllianceTag": "",
                "AverageItemPower": 1485.04138
            },
            "Victim": {
                "Id": "v1", "Name": "PickAtYou", "GuildName": "Fortress of Multitude",
                "AllianceName": "", "AllianceId": "", "AllianceTag": "FOM",
                "AverageItemPower": 1207.03381
            }
        });

        let event = parse_kill_event(raw, "/events/battle/475602161").expect("parses");

        assert_eq!(event.killer.alliance_name.as_deref(), Some("QQA"));
        assert_eq!(event.victim.alliance_name.as_deref(), Some("FOM"));
        assert_eq!(event.victim.alliance_id, None);
        assert_eq!(event.killer_item_power, 1485.04138);
    }

    #[test]
    fn alliance_tag_is_not_serialized() {
        let raw = serde_json::json!({
            "EventId": 1,
            "Killer": { "Name": "a", "AllianceName": "QQA", "AllianceTag": "Q" },
            "Victim": { "Name": "b" }
        });
        let event = parse_kill_event(raw, "/events/battle/1").expect("parses");

        let killer = serde_json::to_value(&event.killer).expect("serializes");

        assert_eq!(killer["alliance_name"], "QQA");
        assert!(killer.get("alliance_tag").is_none());
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;
    use crate::albionbb::test_support::{json_ok, serve, status};

    const BATTLE_JSON: &str = r#"{"albionId": 7, "startedAt": "2026-08-01T00:00:00Z", "finishedAt": "2026-08-01T00:30:00Z", "totalFame": 0, "totalKills": 0, "totalPlayers": 0, "guilds": [], "players": []}"#;

    /// Near-zero delays so the retry tests stay fast.
    fn instant_retry() -> BackoffPolicy {
        BackoffPolicy {
            base: Duration::from_millis(1),
            cap: Duration::from_millis(1),
            max_exponent: 0,
            jitter: 0.0,
        }
    }

    #[tokio::test]
    async fn rate_limited_response_is_retried_until_success() {
        let upstream = serve(vec![
            status("429 Too Many Requests", "Retry-After: 0\r\n"),
            json_ok(BATTLE_JSON),
        ])
        .await;
        let client = AlbionBbApiClient::new(Some(upstream.base_url.clone()), None)
            .with_retry_policy(instant_retry());

        let battle = client.get_battle(Some("eu"), 7).await.expect("retried");

        assert_eq!(battle.summary.id, 7);
        assert_eq!(upstream.request_count(), 2);
    }

    #[tokio::test]
    async fn server_errors_give_up_after_the_retry_budget() {
        let upstream = serve(vec![status("503 Service Unavailable", "")]).await;
        let client = AlbionBbApiClient::new(Some(upstream.base_url.clone()), None)
            .with_retry_policy(instant_retry());

        let error = client.get_battle(Some("eu"), 7).await.unwrap_err();

        assert!(matches!(error, AppError::UpstreamService(_)));
        assert_eq!(upstream.request_count(), (MAX_RETRIES + 1) as usize);
    }

    #[tokio::test]
    async fn a_lasting_rate_limit_gives_up_and_pauses_every_clone() {
        let upstream = serve(vec![status("429 Too Many Requests", "")]).await;
        let client = AlbionBbApiClient::new(Some(upstream.base_url.clone()), None)
            .with_retry_policy(BackoffPolicy {
                base: Duration::from_millis(200),
                cap: Duration::from_millis(200),
                max_exponent: 0,
                jitter: 0.0,
            });
        let clone = client.clone();

        let error = client.get_battle(Some("eu"), 7).await.unwrap_err();

        assert!(matches!(error, AppError::UpstreamService(ref message) if message.contains("429")));
        assert_eq!(
            upstream.request_count(),
            (MAX_RATE_LIMIT_RETRIES + 1) as usize
        );
        assert!(
            clone.is_rate_limited(),
            "the pause is shared, so the sync worker sees it and stops early"
        );
    }

    #[tokio::test]
    async fn not_found_is_not_retried() {
        let upstream = serve(vec![status("404 Not Found", "")]).await;
        let client = AlbionBbApiClient::new(Some(upstream.base_url.clone()), None)
            .with_retry_policy(instant_retry());

        let error = client.get_battle(Some("eu"), 7).await.unwrap_err();

        assert!(matches!(error, AppError::NotFound(_)));
        assert_eq!(upstream.request_count(), 1);
    }
}
