//! Tells the staff that a member linked an Albion character.
//!
//! A self-service link applies at once, so nothing asks the officers for approval; this notice
//! only lets them see links happen. The message goes to the guild's audit-log channel (the
//! `discord_audit_log_channel_id` setting), which the admins already point at their staff
//! channel. It is one bare line in the server language, and it never pings anyone.

use chrono::{DateTime, Utc};

use super::client::AlbionPlayer;
use crate::admin::service::AdminService;
use crate::audit::service::AuditService;
use crate::discord_ui::{Locale, Mentions, PostContext, message, plain, text, ts, user_mention};
use backend_core::config::Config;
use sea_orm::DatabaseConnection;

/// The Discord message announcing a new link.
///
/// The mention only names the member: `allowed_mentions` lists nobody, so nobody is notified.
#[must_use]
pub fn link_payload(
    discord_id: &str,
    player: &AlbionPlayer,
    locale: Locale,
    at: DateTime<Utc>,
) -> serde_json::Value {
    let member = user_mention(discord_id);
    let character = plain(&player.name, 80);
    let guild = player
        .guild_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map_or_else(
            || locale.pick("nessuna gilda", "no guild").to_owned(),
            |name| format!("{} {}", locale.pick("gilda", "guild"), plain(name, 80)),
        );
    let sentence = locale.pick(
        format!("🔗 {member} ha collegato il personaggio **{character}**."),
        format!("🔗 {member} linked the character **{character}**."),
    );
    message(
        vec![text(format!("{sentence}\n-# {} · {guild}", ts(at, 't')))],
        &Mentions::default(),
    )
}

/// Best-effort: posts the link to the audit-log channel when one is configured.
///
/// Never fails and never delays the caller — the Discord call runs in the background, and a
/// missing channel, token or Discord outage only means the officers do not see the notice.
pub async fn announce_link(
    db: &DatabaseConnection,
    cfg: &Config,
    discord_id: &str,
    player: &AlbionPlayer,
) {
    let Some(token) = cfg
        .discord_bot_token
        .clone()
        .filter(|token| !token.trim().is_empty())
    else {
        return;
    };
    let settings = match AdminService::get_guild_settings(db).await {
        Ok(settings) => settings,
        Err(error) => {
            tracing::warn!(error = %error, "albion link: could not read guild settings");
            return;
        }
    };
    let Some(channel) = settings
        .discord_audit_log_channel_id
        .clone()
        .filter(|id| !id.trim().is_empty())
    else {
        return;
    };
    let post = PostContext::resolve(db, cfg, &settings.discord_locale).await;
    let payload = link_payload(discord_id, player, post.locale, Utc::now());
    tokio::spawn(async move {
        AuditService::send_discord_payload(&channel, &token, payload).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player(guild: Option<&str>) -> AlbionPlayer {
        AlbionPlayer {
            id: "p1".to_owned(),
            name: "RekAO".to_owned(),
            guild_id: None,
            guild_name: guild.map(ToOwned::to_owned),
            kill_fame: None,
            death_fame: None,
        }
    }

    fn at() -> DateTime<Utc> {
        "2026-12-02T18:40:00Z".parse().unwrap()
    }

    #[test]
    fn the_notice_is_one_line_in_italian() {
        let payload = link_payload("42", &player(Some("Weaklings")), Locale::It, at());
        assert_eq!(
            payload,
            serde_json::json!({
                "flags": 32768,
                "components": [{
                    "type": 10,
                    "content": "🔗 <@42> ha collegato il personaggio **RekAO**.\n-# <t:1796236800:t> · gilda Weaklings"
                }],
                "allowed_mentions": { "parse": [], "users": [], "roles": [] }
            })
        );
    }

    #[test]
    fn the_notice_is_one_line_in_english() {
        let payload = link_payload("42", &player(None), Locale::En, at());
        assert_eq!(
            payload["components"][0]["content"],
            "🔗 <@42> linked the character **RekAO**.\n-# <t:1796236800:t> · no guild"
        );
    }

    #[test]
    fn the_message_never_pings_anyone() {
        let payload = link_payload("42", &player(None), Locale::En, at());
        assert_eq!(payload["allowed_mentions"]["parse"], serde_json::json!([]));
        assert_eq!(payload["allowed_mentions"]["users"], serde_json::json!([]));
    }
}
