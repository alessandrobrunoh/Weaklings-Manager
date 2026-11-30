//! Daily Discord reminder to import the Albion bank log.
//!
//! The game keeps 28 days of log. From day 5 after the last import, the backend pings the
//! guild's staff role once per UTC day in the configured channel until someone imports. Days
//! are counted in UTC, the timezone of the export itself.
//!
//! A guild that never imported gets no reminder. When the channel, the staff role or the bot
//! token is missing, or Discord refuses the message, nothing is sent and the reason is stored on
//! the guild settings so the admin pages can show it.

use chrono::{DateTime, NaiveDate, Utc};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, Set,
};

use backend_core::config::Config;
use backend_core::errors::AppError;
use backend_entities::admin::{ActiveModel as GuildSettingsActiveModel, Entity as GuildSettingsEntity};
use backend_entities::auth::role::{Column as RoleColumn, Entity as RoleEntity};
use backend_entities::bank_log::entry::{Column as EntryColumn, Entity as EntryEntity};
use backend_identity::audit::service::AuditService;
use backend_identity::discord_ui::{
    Mentions, PostContext, Tone, container, header, link_button, message, role_mention, row, text,
};

/// The game log window.
pub const GAME_LOG_DAYS: i64 = 28;
/// Reminders start this many days after the last import.
pub const REMINDER_AFTER_DAYS: i64 = 5;

/// Stored reasons a reminder was not sent (the frontend translates them).
pub const ERROR_MISSING_CHANNEL: &str = "missing_channel";
pub const ERROR_MISSING_STAFF_ROLE: &str = "missing_staff_role";
pub const ERROR_MISSING_BOT_TOKEN: &str = "missing_bot_token";
pub const ERROR_DISCORD_REFUSED: &str = "discord_refused";

/// Whole days since the last import when a reminder is due today, `None` otherwise.
#[must_use]
pub fn reminder_due(
    last_import: Option<DateTime<Utc>>,
    reminded_on: Option<&str>,
    now: DateTime<Utc>,
) -> Option<i64> {
    let last_import = last_import?;
    let today = now.date_naive();
    let days = (today - last_import.date_naive()).num_days();
    if days < REMINDER_AFTER_DAYS {
        return None;
    }
    let already = reminded_on
        .and_then(|day| NaiveDate::parse_from_str(day, "%Y-%m-%d").ok())
        .is_some_and(|day| day >= today);
    (!already).then_some(days)
}

/// The site page where the bank log is imported.
pub const IMPORT_PATH: &str = "/admin/bank-log";

/// The reminder card: warning tone, the staff role pinged under the header, and a link button
/// to the import page when the site URL is configured. Only `role_id` can be pinged.
#[must_use]
pub fn reminder_payload(role_id: &str, days: i64, post: &PostContext) -> serde_json::Value {
    let locale = post.locale;
    let left = GAME_LOG_DAYS - days;
    let title = locale.pick(
        format!("Bank log non importato da {days} giorni"),
        format!("Bank log not imported for {days} days"),
    );
    let body = if left > 0 {
        let days_left_it = if left == 1 {
            "1 giorno".to_owned()
        } else {
            format!("{left} giorni")
        };
        let days_left_en = if left == 1 {
            "1 day".to_owned()
        } else {
            format!("{left} days")
        };
        locale.pick(
            format!(
                "Esporta il log dal gioco e caricalo sul sito, così i saldi restano allineati. \
                 Tra {days_left_it} le righe più vecchie escono dal log del gioco."
            ),
            format!(
                "Export the log in game and upload it on the site, so balances stay in line. \
                 In {days_left_en} the oldest rows leave the game log."
            ),
        )
    } else {
        locale.pick(
            format!(
                "Le righe più vecchie di {GAME_LOG_DAYS} giorni sono già uscite dal log del gioco \
                 e non si possono recuperare. Importalo ora per non perderne altre."
            ),
            format!(
                "Rows older than {GAME_LOG_DAYS} days have already left the game log and cannot \
                 be recovered. Import it now to stop losing more."
            ),
        )
    };
    let content = format!(
        "{}\n{}\n### {title}\n{body}",
        header(&post.brand, "Bank log", &[]),
        role_mention(role_id),
    );
    let mut inner = vec![text(content)];
    if let Some(url) = post.link(IMPORT_PATH) {
        inner.push(row(vec![link_button(
            locale.pick("Importa sul sito", "Import on the site"),
            &url,
        )]));
    }
    message(
        vec![container(Tone::Warning, inner)],
        &Mentions {
            users: Vec::new(),
            roles: vec![role_id.to_owned()],
        },
    )
}

/// What one reminder check did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReminderOutcome {
    NotDue,
    Sent { days: i64 },
    Skipped { reason: &'static str },
}

/// Checks one tenant and sends today's reminder when it is due.
///
/// `cfg` carries the bot token, the site URL for the import link and the Discord API base used
/// to read the server language; `None` (no usable environment) counts as a missing token.
pub async fn run_once(
    db: &DatabaseConnection,
    now: DateTime<Utc>,
    cfg: Option<&Config>,
) -> Result<ReminderOutcome, AppError> {
    let bot_token = cfg
        .and_then(|cfg| cfg.discord_bot_token.as_deref())
        .map(str::trim)
        .filter(|token| !token.is_empty());
    let Some(settings) = GuildSettingsEntity::find_by_id(1).one(db).await? else {
        return Ok(ReminderOutcome::NotDue);
    };
    let last_import = EntryEntity::find()
        .order_by_desc(EntryColumn::ImportedAt)
        .one(db)
        .await?
        .map(|entry| entry.imported_at.with_timezone(&Utc));
    let Some(days) = reminder_due(last_import, settings.bank_log_reminded_on.as_deref(), now)
    else {
        if settings.bank_log_reminder_error.is_some() && last_import.is_some_and(|at| {
            (now.date_naive() - at.date_naive()).num_days() < REMINDER_AFTER_DAYS
        }) {
            // An import happened: an old failure no longer matters.
            let mut active: GuildSettingsActiveModel = settings.into();
            active.bank_log_reminder_error = Set(None);
            active.update(db).await?;
        }
        return Ok(ReminderOutcome::NotDue);
    };

    let channel = settings
        .discord_bank_log_channel_id
        .clone()
        .filter(|id| !id.trim().is_empty());
    let role = RoleEntity::find()
        .filter(RoleColumn::IsStaff.eq(true))
        .one(db)
        .await?
        .and_then(|role| role.discord_role_id)
        .filter(|id| !id.trim().is_empty());
    let skip = match (&channel, &role, bot_token) {
        (None, _, _) => Some(ERROR_MISSING_CHANNEL),
        (_, None, _) => Some(ERROR_MISSING_STAFF_ROLE),
        (_, _, None) => Some(ERROR_MISSING_BOT_TOKEN),
        _ => None,
    };
    if let Some(reason) = skip {
        if settings.bank_log_reminder_error.as_deref() != Some(reason) {
            let mut active: GuildSettingsActiveModel = settings.into();
            active.bank_log_reminder_error = Set(Some(reason.to_string()));
            active.update(db).await?;
        }
        return Ok(ReminderOutcome::Skipped { reason });
    }
    let (Some(channel), Some(role), Some(token), Some(cfg)) = (channel, role, bot_token, cfg)
    else {
        return Ok(ReminderOutcome::Skipped {
            reason: ERROR_MISSING_BOT_TOKEN,
        });
    };
    let post = PostContext::resolve(db, cfg, &settings.discord_locale).await;
    let payload = reminder_payload(&role, days, &post);
    let sent = AuditService::send_discord_payload(&channel, token, payload).await;
    let mut active: GuildSettingsActiveModel = settings.into();
    if sent.is_some() {
        active.bank_log_reminded_on = Set(Some(now.date_naive().to_string()));
        active.bank_log_reminder_error = Set(None);
        active.update(db).await?;
        tracing::info!(days, "bank log import reminder sent");
        Ok(ReminderOutcome::Sent { days })
    } else {
        active.bank_log_reminder_error = Set(Some(ERROR_DISCORD_REFUSED.to_string()));
        active.update(db).await?;
        Ok(ReminderOutcome::Skipped {
            reason: ERROR_DISCORD_REFUSED,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_identity::discord_ui::Locale;

    fn at(s: &str) -> DateTime<Utc> {
        s.parse().unwrap()
    }

    #[test]
    fn no_import_means_no_reminder() {
        assert_eq!(reminder_due(None, None, at("2026-11-17T12:00:00Z")), None);
    }

    #[test]
    fn the_reminder_starts_on_day_five_and_repeats_daily() {
        let last = Some(at("2026-11-10T20:00:00Z"));
        assert_eq!(reminder_due(last, None, at("2026-11-14T23:00:00Z")), None);
        assert_eq!(reminder_due(last, None, at("2026-11-15T00:30:00Z")), Some(5));
        assert_eq!(
            reminder_due(last, Some("2026-11-15"), at("2026-11-15T18:00:00Z")),
            None
        );
        assert_eq!(
            reminder_due(last, Some("2026-11-15"), at("2026-11-16T08:00:00Z")),
            Some(6)
        );
    }

    fn post(locale: Locale) -> PostContext {
        PostContext {
            brand: "Iron Wolves".to_owned(),
            locale,
            frontend_url: "https://guild.example".to_owned(),
        }
    }

    #[test]
    fn the_reminder_card_in_italian() {
        assert_eq!(
            reminder_payload("42", 5, &post(Locale::It)),
            serde_json::json!({
                "flags": 32768,
                "components": [{
                    "type": 17,
                    "accent_color": 0x00F0_B232,
                    "components": [
                        {
                            "type": 10,
                            "content": "-# ⚔ Iron Wolves · Bank log\n<@&42>\n### Bank log non importato da 5 giorni\nEsporta il log dal gioco e caricalo sul sito, così i saldi restano allineati. Tra 23 giorni le righe più vecchie escono dal log del gioco."
                        },
                        {
                            "type": 1,
                            "components": [{
                                "type": 2,
                                "style": 5,
                                "label": "Importa sul sito",
                                "url": "https://guild.example/admin/bank-log"
                            }]
                        }
                    ]
                }],
                "allowed_mentions": { "parse": [], "users": [], "roles": ["42"] }
            })
        );
    }

    #[test]
    fn the_reminder_card_in_english() {
        let payload = reminder_payload("42", 27, &post(Locale::En));
        let card = &payload["components"][0];
        assert_eq!(
            card["components"][0]["content"],
            "-# ⚔ Iron Wolves · Bank log\n<@&42>\n### Bank log not imported for 27 days\nExport the log in game and upload it on the site, so balances stay in line. In 1 day the oldest rows leave the game log."
        );
        assert_eq!(card["components"][1]["components"][0]["label"], "Import on the site");
        assert_eq!(payload["allowed_mentions"]["roles"], serde_json::json!(["42"]));
    }

    #[test]
    fn past_the_game_window_the_card_says_rows_are_lost() {
        let payload = reminder_payload("1", 30, &post(Locale::En));
        let content = payload["components"][0]["components"][0]["content"]
            .as_str()
            .unwrap();
        assert!(content.contains("cannot be recovered"));
        let italian = reminder_payload("1", 30, &post(Locale::It));
        assert!(
            italian["components"][0]["components"][0]["content"]
                .as_str()
                .unwrap()
                .contains("non si possono recuperare")
        );
    }

    #[test]
    fn without_a_site_url_the_card_has_no_link() {
        let mut context = post(Locale::En);
        context.frontend_url = String::new();
        let payload = reminder_payload("1", 5, &context);
        assert_eq!(
            payload["components"][0]["components"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}
