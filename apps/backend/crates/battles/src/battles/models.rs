//! Clean public-facing types for the `battles` module.
//!
//! These are reshaped from the raw `AlbionBB` payload into `snake_case` types
//! consistent with the rest of the codebase. Missing upstream fields fall back
//! to safe defaults so the frontend never has to handle nulls.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::battles::outcome::BattleOutcome;
use backend_albion_data::albionbb::client::{
    AlbionBbBattleDetail, AlbionBbBattleSummary, AlbionBbGuild, AlbionBbKillEvent,
};
use backend_entities::battles::{BattleLossEstimate, BattlePlayer};

/// A guild summary nested in a battle.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleGuildSummary {
    /// Guild id.
    pub id: String,
    /// Guild name.
    pub name: String,
    /// Alliance name, if in an alliance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alliance_name: Option<String>,
    /// Alliance id, if in an alliance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alliance_id: Option<String>,
    /// Players from this guild.
    pub players: i64,
    /// Kills by this guild.
    pub kills: i64,
    /// Deaths by this guild.
    pub deaths: i64,
    /// Kill fame.
    pub kill_fame: i64,
    /// `true` if this guild won.
    pub winner: bool,
    /// Average item power of guild members.
    #[serde(default)]
    pub average_item_power: f64,
    /// `true` when this guild fights on the requesting tenant's side (its own
    /// guild, an explicit ally, or an alliance member).
    ///
    /// Stamped by the backend on read from the tenant's Albion scope and never
    /// persisted, so clients must not infer "our guild" from names.
    #[serde(default)]
    pub is_friendly: bool,
    /// `true` only for the requesting tenant's own guild.
    #[serde(default)]
    pub is_own: bool,
}

/// Canonical Fight metadata attached to a battle list item when it has been mapped.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleFightMetadata {
    /// Canonical Fight database ID.
    pub fight_id: i64,
    /// How the Fight's battle segments were grouped.
    pub grouping_method: String,
    /// Whether an officer should review the grouping.
    pub needs_review: bool,
    /// This battle's position within the canonical Fight.
    pub sequence_number: i32,
}

/// A battle summary for list views.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleSummary {
    /// `AlbionBB` battle id.
    pub battle_id: i64,
    /// ISO 8601 start time.
    pub start_time: String,
    /// ISO 8601 end time (may equal start time when unknown).
    pub end_time: String,
    /// Total players across all guilds.
    pub total_players: i64,
    /// Total kills in the battle.
    pub total_kills: i64,
    /// Total fame generated.
    pub total_fame: i64,
    /// Per-guild breakdown (includes opponents).
    pub guilds: Vec<BattleGuildSummary>,
    /// Canonical Fight metadata, when this battle has been mapped to a Fight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fight: Option<BattleFightMetadata>,
    /// Our side's outcome, decided by [`crate::battles::outcome`].
    ///
    /// Absent only on summaries that never passed through a guild-scoped
    /// service call, because the rule needs to know which guilds are ours.
    /// Clients must render the value rather than deriving their own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<BattleOutcome>,
    /// The calling player's own line in this battle. Set only by `GET /api/battles/me`, so the
    /// personal list needs no per-battle detail request to show the player's kills and deaths.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub personal: Option<PersonalBattleStats>,
}

/// One player's stat line in a battle, as stored in the battle evidence.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct PersonalBattleStats {
    /// Kills the player landed.
    pub kills: i64,
    /// Deaths the player suffered.
    pub deaths: i64,
    /// Fame earned by the player's kills.
    pub kill_fame: i64,
}

/// A kill participant (killer or victim).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleKillParticipant {
    /// Player id.
    pub id: String,
    /// Player name.
    pub name: String,
    /// Guild id, if known.
    pub guild_id: Option<String>,
    /// Guild name, if known.
    pub guild_name: Option<String>,
    /// Alliance name, if known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alliance_name: Option<String>,
    /// Alliance id, if known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alliance_id: Option<String>,
    /// `true` when the participant's guild fights on the requesting tenant's
    /// side. Stamped by the backend on read.
    #[serde(default)]
    pub is_friendly: bool,
}

/// A kill event in the battle timeline.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleKillEvent {
    /// `AlbionBB` kill event id.
    pub event_id: i64,
    /// ISO 8601 kill time.
    pub time: String,
    /// The killer.
    pub killer: BattleKillParticipant,
    /// The victim.
    pub victim: BattleKillParticipant,
    /// Killer average item power.
    pub killer_item_power: f64,
    /// Victim average item power.
    pub victim_item_power: f64,
    /// Total fame awarded for this kill.
    pub total_kill_fame: i64,
    /// The entire upstream kill event preserved verbatim, so the frontend can
    /// render any `AlbionBB` field we did not model explicitly.
    pub raw: serde_json::Value,
}

/// Full battle detail, extending the summary with per-player and kill timeline.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BattleDetail {
    /// All summary fields inlined.
    #[serde(flatten)]
    pub summary: BattleSummary,
    /// Per-player breakdown.
    pub players: Vec<BattlePlayer>,
    /// Kill timeline (newest last, as returned by `AlbionBB`).
    pub kills: Vec<BattleKillEvent>,
    /// Market-based loss estimate from victim equipment, when Albion Data is reachable.
    pub estimated_losses: BattleLossEstimate,
    /// The guild event this battle was fought under, when it was linked to one.
    ///
    /// `AlbionBB` knows nothing about our events, so this is resolved locally.
    /// Its absence is meaningful rather than missing data: a battle with no
    /// event was picked up by the background sync and cannot be attributed to
    /// a composition.
    pub linked_event: Option<LinkedEvent>,
}

/// The event a battle belongs to.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LinkedEvent {
    /// Event id, for linking through to it.
    pub id: i64,
    /// Event title.
    pub title: String,
    /// Whether the event was a call-to-arms announcement.
    pub call_to_arms: bool,
    /// Whether the event enables regear processing.
    pub regear: bool,
}

impl From<&AlbionBbGuild> for BattleGuildSummary {
    fn from(g: &AlbionBbGuild) -> Self {
        Self {
            id: g.id.clone(),
            name: g.name.clone(),
            alliance_name: g.alliance_name.clone(),
            alliance_id: g.alliance_id.clone(),
            players: g.players,
            kills: g.kills,
            deaths: g.deaths,
            kill_fame: g.kill_fame,
            winner: g.winner,
            average_item_power: g.average_item_power,
            is_friendly: false,
            is_own: false,
        }
    }
}

impl From<&AlbionBbBattleSummary> for BattleSummary {
    fn from(s: &AlbionBbBattleSummary) -> Self {
        let max_kill_fame = s.guilds.iter().map(|g| g.kill_fame).max().unwrap_or(0);
        let max_kill_fame_holders = s
            .guilds
            .iter()
            .filter(|g| g.kill_fame == max_kill_fame)
            .count();
        // Only crown a winner when one guild uniquely holds the highest kill fame
        // and that fame is actually greater than zero; a 0-0/aborted battle or a
        // tie for the top spot has no winner.
        let is_undisputed_max = max_kill_fame > 0 && max_kill_fame_holders == 1;
        let guilds = s
            .guilds
            .iter()
            .map(|g| BattleGuildSummary {
                winner: g.winner || (is_undisputed_max && g.kill_fame == max_kill_fame),
                ..BattleGuildSummary::from(g)
            })
            .collect();

        Self {
            battle_id: s.id,
            start_time: s.start_time.clone(),
            end_time: if s.end_time.is_empty() {
                s.start_time.clone()
            } else {
                s.end_time.clone()
            },
            total_players: s.total_players,
            total_kills: s.total_kills,
            total_fame: s.total_fame,
            guilds,
            fight: None,
            outcome: None,
            personal: None,
        }
    }
}

impl From<AlbionBbBattleSummary> for BattleSummary {
    fn from(s: AlbionBbBattleSummary) -> Self {
        Self::from(&s)
    }
}

impl From<&AlbionBbKillEvent> for BattleKillEvent {
    fn from(e: &AlbionBbKillEvent) -> Self {
        Self {
            event_id: e.event_id,
            time: e.time.clone(),
            killer: BattleKillParticipant {
                id: e.killer.id.clone(),
                name: e.killer.name.clone(),
                guild_id: e.killer.guild_id.clone(),
                guild_name: e.killer.guild_name.clone(),
                alliance_name: e.killer.alliance_name.clone(),
                alliance_id: e.killer.alliance_id.clone(),
                is_friendly: false,
            },
            victim: BattleKillParticipant {
                id: e.victim.id.clone(),
                name: e.victim.name.clone(),
                guild_id: e.victim.guild_id.clone(),
                guild_name: e.victim.guild_name.clone(),
                alliance_name: e.victim.alliance_name.clone(),
                alliance_id: e.victim.alliance_id.clone(),
                is_friendly: false,
            },
            killer_item_power: e.killer_item_power,
            victim_item_power: e.victim_item_power,
            total_kill_fame: e.total_kill_fame,
            raw: e.raw.clone(),
        }
    }
}

fn extract_alliance_from_json(value: &serde_json::Value) -> Option<String> {
    for key in &[
        "Alliance",
        "alliance",
        "AllianceName",
        "allianceName",
        "AllianceTag",
        "allianceTag",
        "alliance_name",
        "alliance_tag",
        "Alliance_Name",
        "Alliance_Tag",
        "Tag",
        "tag",
    ] {
        if let Some(val) = value.get(*key).and_then(|v| v.as_str()) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_alliance_id_from_json(value: &serde_json::Value) -> Option<String> {
    for key in &["AllianceId", "allianceId", "alliance_id", "Alliance_Id"] {
        if let Some(val) = value.get(*key).and_then(|v| v.as_str()) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

impl BattleSummary {
    /// Composes a `BattleSummary` from a full battle detail, cross-hydrating guild alliances
    /// from player records and raw kill event payloads.
    pub fn from_detail(detail: &AlbionBbBattleDetail) -> Self {
        let mut summary = Self::from(&detail.summary);
        let mut guild_to_alliance: std::collections::HashMap<String, (String, Option<String>)> =
            std::collections::HashMap::new();

        // 1. Seed from summary guilds
        for g in &detail.summary.guilds {
            if let Some(ally) = g.alliance_name.as_ref().filter(|s| !s.trim().is_empty()) {
                guild_to_alliance.insert(
                    g.name.to_lowercase(),
                    (ally.trim().to_string(), g.alliance_id.clone()),
                );
            }
        }

        // 2. Seed from players
        for p in &detail.players {
            if let Some(ally) = p.alliance_name.as_ref().filter(|s| !s.trim().is_empty())
                && !p.guild_name.trim().is_empty()
            {
                guild_to_alliance
                    .entry(p.guild_name.to_lowercase())
                    .or_insert_with(|| (ally.trim().to_string(), p.alliance_id.clone()));
            }
        }

        // Apply cross-hydrated alliances to all guilds
        for g in &mut summary.guilds {
            if g.alliance_name.as_ref().is_none_or(|s| s.trim().is_empty())
                && let Some((ally_name, ally_id)) = guild_to_alliance.get(&g.name.to_lowercase())
            {
                g.alliance_name = Some(ally_name.clone());
                if g.alliance_id.is_none() {
                    g.alliance_id = ally_id.clone();
                }
            }
        }

        summary
    }
}

/// Builds a [`BattleDetail`] from a battle detail + its kills with complete alliance cross-hydration.
impl BattleDetail {
    /// Composes a `BattleDetail` from the upstream battle payload and kill feed.
    pub fn from_upstream(detail: &AlbionBbBattleDetail, kills: &[AlbionBbKillEvent]) -> Self {
        let mut guild_to_alliance: std::collections::HashMap<String, (String, Option<String>)> =
            std::collections::HashMap::new();

        // 1. Seed from summary guilds
        for g in &detail.summary.guilds {
            if let Some(ally) = g.alliance_name.as_ref().filter(|s| !s.trim().is_empty()) {
                guild_to_alliance.insert(
                    g.name.to_lowercase(),
                    (ally.trim().to_string(), g.alliance_id.clone()),
                );
            }
        }

        // 2. Seed from players
        for p in &detail.players {
            if let Some(ally) = p.alliance_name.as_ref().filter(|s| !s.trim().is_empty())
                && !p.guild_name.trim().is_empty()
            {
                guild_to_alliance
                    .entry(p.guild_name.to_lowercase())
                    .or_insert_with(|| (ally.trim().to_string(), p.alliance_id.clone()));
            }
        }

        // 3. Seed from kills & raw JSON payloads
        for k in kills {
            if let Some(guild) = &k.killer.guild_name
                && let Some(ally) = k
                    .killer
                    .alliance_name
                    .as_ref()
                    .filter(|s| !s.trim().is_empty())
            {
                guild_to_alliance
                    .entry(guild.to_lowercase())
                    .or_insert_with(|| (ally.trim().to_string(), k.killer.alliance_id.clone()));
            }
            if let Some(guild) = &k.victim.guild_name
                && let Some(ally) = k
                    .victim
                    .alliance_name
                    .as_ref()
                    .filter(|s| !s.trim().is_empty())
            {
                guild_to_alliance
                    .entry(guild.to_lowercase())
                    .or_insert_with(|| (ally.trim().to_string(), k.victim.alliance_id.clone()));
            }

            // Inspect nested raw Killer
            if let Some(killer_val) = k.raw.get("Killer").or_else(|| k.raw.get("killer")) {
                let guild = killer_val
                    .get("GuildName")
                    .or_else(|| killer_val.get("guildName"))
                    .and_then(|v| v.as_str());
                if let Some(g) = guild.filter(|s| !s.trim().is_empty())
                    && let Some(ally) = extract_alliance_from_json(killer_val)
                {
                    let ally_id = extract_alliance_id_from_json(killer_val);
                    guild_to_alliance
                        .entry(g.to_lowercase())
                        .or_insert_with(|| (ally, ally_id));
                }
            }

            // Inspect nested raw Victim
            if let Some(victim_val) = k.raw.get("Victim").or_else(|| k.raw.get("victim")) {
                let guild = victim_val
                    .get("GuildName")
                    .or_else(|| victim_val.get("guildName"))
                    .and_then(|v| v.as_str());
                if let Some(g) = guild.filter(|s| !s.trim().is_empty())
                    && let Some(ally) = extract_alliance_from_json(victim_val)
                {
                    let ally_id = extract_alliance_id_from_json(victim_val);
                    guild_to_alliance
                        .entry(g.to_lowercase())
                        .or_insert_with(|| (ally, ally_id));
                }
            }

            // Inspect nested raw GroupMembers / Participants
            let participants = k
                .raw
                .get("GroupMembers")
                .or_else(|| k.raw.get("groupMembers"))
                .or_else(|| k.raw.get("Participants"))
                .or_else(|| k.raw.get("participants"))
                .and_then(|v| v.as_array());
            if let Some(members) = participants {
                for member in members {
                    let guild = member
                        .get("GuildName")
                        .or_else(|| member.get("guildName"))
                        .and_then(|v| v.as_str());
                    if let Some(g) = guild.filter(|s| !s.trim().is_empty())
                        && let Some(ally) = extract_alliance_from_json(member)
                    {
                        let ally_id = extract_alliance_id_from_json(member);
                        guild_to_alliance
                            .entry(g.to_lowercase())
                            .or_insert_with(|| (ally, ally_id));
                    }
                }
            }
        }

        // Cross-hydrate summary guilds
        let mut summary = BattleSummary::from(&detail.summary);
        for g in &mut summary.guilds {
            if g.alliance_name.as_ref().is_none_or(|s| s.trim().is_empty())
                && let Some((ally_name, ally_id)) = guild_to_alliance.get(&g.name.to_lowercase())
            {
                g.alliance_name = Some(ally_name.clone());
                if g.alliance_id.is_none() {
                    g.alliance_id = ally_id.clone();
                }
            }
        }

        // Cross-hydrate players
        let mut players: Vec<BattlePlayer> =
            detail.players.iter().map(BattlePlayer::from).collect();
        for p in &mut players {
            if p.alliance_name.as_ref().is_none_or(|s| s.trim().is_empty())
                && let Some((ally_name, ally_id)) =
                    guild_to_alliance.get(&p.guild_name.to_lowercase())
            {
                p.alliance_name = Some(ally_name.clone());
                if p.alliance_id.is_none() {
                    p.alliance_id = ally_id.clone();
                }
            }
        }

        enrich_players_from_kills(&mut players, kills);
        fill_guild_item_power(&mut summary.guilds, &players);

        // Cross-hydrate kills
        let mut kills: Vec<BattleKillEvent> = kills.iter().map(BattleKillEvent::from).collect();
        for k in &mut kills {
            if let Some(g) = &k.killer.guild_name
                && k.killer
                    .alliance_name
                    .as_ref()
                    .is_none_or(|s| s.trim().is_empty())
                && let Some((ally_name, ally_id)) = guild_to_alliance.get(&g.to_lowercase())
            {
                k.killer.alliance_name = Some(ally_name.clone());
                if k.killer.alliance_id.is_none() {
                    k.killer.alliance_id = ally_id.clone();
                }
            }
            if let Some(g) = &k.victim.guild_name
                && k.victim
                    .alliance_name
                    .as_ref()
                    .is_none_or(|s| s.trim().is_empty())
                && let Some((ally_name, ally_id)) = guild_to_alliance.get(&g.to_lowercase())
            {
                k.victim.alliance_name = Some(ally_name.clone());
                if k.victim.alliance_id.is_none() {
                    k.victim.alliance_id = ally_id.clone();
                }
            }
        }

        Self {
            summary,
            players,
            kills,
            estimated_losses: BattleLossEstimate::default(),
            linked_event: None,
        }
    }
}

/// What the kill feed says about one player.
#[derive(Default)]
struct KillFeedStats {
    item_power_sum: f64,
    item_power_seen: u32,
    death_fame: i64,
    damage_done: f64,
    healing_done: f64,
    assists: i64,
    /// `(kill time, main-hand type)` of the latest sighting.
    weapon: Option<(String, String)>,
}

impl KillFeedStats {
    /// Records the item power and main hand worn in one kill.
    fn observe(&mut self, entity: &serde_json::Value, time: &str) {
        if let Some(item_power) = entity
            .get("AverageItemPower")
            .and_then(serde_json::Value::as_f64)
            .filter(|ip| *ip > 0.0)
        {
            self.item_power_sum += item_power;
            self.item_power_seen += 1;
        }
        let weapon = entity
            .pointer("/Equipment/MainHand/Type")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|weapon| !weapon.is_empty());
        if let Some(weapon) = weapon
            && self
                .weapon
                .as_ref()
                .is_none_or(|(seen_at, _)| time >= seen_at.as_str())
        {
            self.weapon = Some((time.to_string(), weapon.to_string()));
        }
    }
}

/// Lower-cased id, or `name:<name>` when the upstream sent no id.
fn player_key(id: &str, name: &str) -> String {
    let id = id.trim();
    if id.is_empty() {
        format!("name:{}", name.trim().to_lowercase())
    } else {
        id.to_string()
    }
}

fn json_str<'a>(value: &'a serde_json::Value, key: &str) -> &'a str {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
}

/// Fills each player's item power, death fame, damage, healing, assists and
/// main weapon from the kill feed.
///
/// The battle endpoint has none of these. Item power is the mean over every
/// kill the player appears in; death fame sums the fame of the player's deaths.
/// Damage and healing count only toward kills (that is all gameinfo records),
/// and an assist is a kill the player took part in without the final blow.
/// Values the upstream did send are kept.
pub fn enrich_players_from_kills(players: &mut [BattlePlayer], kills: &[AlbionBbKillEvent]) {
    let mut stats: std::collections::HashMap<String, KillFeedStats> =
        std::collections::HashMap::new();
    for kill in kills {
        let killer_key = player_key(&kill.killer.id, &kill.killer.name);
        if let Some(killer) = kill.raw.get("Killer") {
            stats
                .entry(killer_key.clone())
                .or_default()
                .observe(killer, &kill.time);
        }
        let victim = stats
            .entry(player_key(&kill.victim.id, &kill.victim.name))
            .or_default();
        victim.death_fame += kill.total_kill_fame;
        if let Some(raw_victim) = kill.raw.get("Victim") {
            victim.observe(raw_victim, &kill.time);
        }
        let participants = kill
            .raw
            .get("Participants")
            .and_then(serde_json::Value::as_array);
        for participant in participants.into_iter().flatten() {
            let key = player_key(json_str(participant, "Id"), json_str(participant, "Name"));
            let entry = stats.entry(key.clone()).or_default();
            entry.observe(participant, &kill.time);
            entry.damage_done += participant
                .get("DamageDone")
                .and_then(serde_json::Value::as_f64)
                .unwrap_or_default();
            entry.healing_done += participant
                .get("SupportHealingDone")
                .and_then(serde_json::Value::as_f64)
                .unwrap_or_default();
            if key != killer_key {
                entry.assists += 1;
            }
        }
    }

    for player in players {
        let found = stats
            .get(&player_key(&player.id, &player.name))
            .or_else(|| stats.get(&player_key("", &player.name)));
        let Some(found) = found else {
            continue;
        };
        if player.item_power <= 0.0 && found.item_power_seen > 0 {
            player.item_power = found.item_power_sum / f64::from(found.item_power_seen);
        }
        if player.death_fame == 0 {
            player.death_fame = found.death_fame;
        }
        player.damage_done = found.damage_done;
        player.healing_done = found.healing_done;
        player.assists = found.assists;
        if player.main_weapon.is_none() {
            player.main_weapon = found.weapon.as_ref().map(|(_, weapon)| weapon.clone());
        }
    }
}

/// Sets a guild's average item power from its players when the upstream sent none.
pub fn fill_guild_item_power(guilds: &mut [BattleGuildSummary], players: &[BattlePlayer]) {
    for guild in guilds
        .iter_mut()
        .filter(|guild| guild.average_item_power <= 0.0)
    {
        let powers: Vec<f64> = players
            .iter()
            .filter(|player| {
                if guild.id.is_empty() {
                    player.guild_name.eq_ignore_ascii_case(&guild.name)
                } else {
                    player.guild_id == guild.id
                }
            })
            .map(|player| player.item_power)
            .filter(|ip| *ip > 0.0)
            .collect();
        if !powers.is_empty() {
            guild.average_item_power = powers.iter().sum::<f64>() / powers.len() as f64;
        }
    }
}

#[cfg(test)]
mod kill_feed_tests {
    use super::*;

    fn kill(time: &str, killer: &str, victim: &str, fame: i64) -> AlbionBbKillEvent {
        let raw = serde_json::json!({
            "EventId": 1,
            "TimeStamp": time,
            "TotalVictimKillFame": fame,
            "Killer": { "Id": killer, "Name": killer, "AverageItemPower": 1400.0,
                        "Equipment": { "MainHand": { "Type": "T8_2H_BOW" } } },
            "Victim": { "Id": victim, "Name": victim, "AverageItemPower": 1300.0,
                        "Equipment": { "MainHand": { "Type": "T6_MAIN_SWORD" } } },
            "Participants": [
                { "Id": killer, "Name": killer, "DamageDone": 900.0, "SupportHealingDone": 0.0,
                  "AverageItemPower": 1400.0 },
                { "Id": "healer", "Name": "Healer", "DamageDone": 10.0, "SupportHealingDone": 5000.0,
                  "AverageItemPower": 1500.0,
                  "Equipment": { "MainHand": { "Type": "T8_2H_HOLYSTAFF" } } }
            ]
        });
        let mut event: AlbionBbKillEvent = serde_json::from_value(raw.clone()).expect("kill");
        event.raw = raw;
        event
    }

    fn player(id: &str) -> BattlePlayer {
        BattlePlayer {
            id: id.to_string(),
            name: id.to_string(),
            guild_id: "g1".to_string(),
            ..BattlePlayer::default()
        }
    }

    #[test]
    fn kill_feed_fills_player_and_guild_figures() {
        let kills = vec![
            kill("2026-11-29T20:00:00Z", "archer", "knight", 1000),
            kill("2026-11-29T20:01:00Z", "archer", "squire", 500),
        ];
        let mut players = vec![player("archer"), player("knight"), player("healer")];

        enrich_players_from_kills(&mut players, &kills);

        let [archer, knight, healer] = &players[..] else {
            panic!("three players");
        };
        assert!((archer.item_power - 1400.0).abs() < f64::EPSILON);
        assert!((archer.damage_done - 1800.0).abs() < f64::EPSILON);
        assert_eq!(archer.assists, 0, "the final blow is not an assist");
        assert_eq!(archer.main_weapon.as_deref(), Some("T8_2H_BOW"));
        assert_eq!(knight.death_fame, 1000);
        assert_eq!(knight.main_weapon.as_deref(), Some("T6_MAIN_SWORD"));
        assert_eq!(healer.assists, 2);
        assert!((healer.healing_done - 10_000.0).abs() < f64::EPSILON);

        let mut guilds = vec![BattleGuildSummary {
            id: "g1".to_string(),
            name: "G".to_string(),
            alliance_name: None,
            alliance_id: None,
            players: 3,
            kills: 2,
            deaths: 1,
            kill_fame: 1500,
            winner: true,
            average_item_power: 0.0,
            is_friendly: true,
            is_own: true,
        }];
        fill_guild_item_power(&mut guilds, &players);
        assert!((guilds[0].average_item_power - 1400.0).abs() < 1e-9);
    }
}
