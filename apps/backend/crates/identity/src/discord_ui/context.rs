//! Who a backend message speaks for, and in which language.
//!
//! The code that posts to Discord only holds a tenant's database connection. The tenant registry
//! records each tenant's schema, Discord guild id and registered name here when it opens the
//! pool ([`remember_tenant`]); a message looks itself up by the connection's current schema.
//! A connection with no recorded tenant (SQLite tests, a single-tenant setup) gets no brand and,
//! for `auto`, English.
//!
//! The language is the `discord_locale` guild setting. `auto` asks Discord for the guild's
//! `preferred_locale` with the bot token. The answer is cached for six hours (a failed lookup
//! for ten minutes, so an outage does not turn every message into a Discord call).

use std::sync::LazyLock;
use std::time::{Duration, Instant};

use backend_core::config::Config;
use dashmap::DashMap;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::Locale;

/// One registered tenant, as a message needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TenantIdentity {
    /// Discord guild id (`tenants.id`).
    pub guild_id: String,
    /// Registered tenant name, the brand of the header line.
    pub name: String,
}

/// Tenants by Postgres schema name.
static TENANTS: LazyLock<DashMap<String, TenantIdentity>> = LazyLock::new(DashMap::new);

/// Resolved `preferred_locale` by guild id, with the time it was read and whether Discord answered.
static GUILD_LOCALES: LazyLock<DashMap<String, (Locale, Instant, bool)>> =
    LazyLock::new(DashMap::new);

const LOCALE_TTL: Duration = Duration::from_hours(6);
const FAILED_LOCALE_TTL: Duration = Duration::from_mins(10);
const DISCORD_TIMEOUT: Duration = Duration::from_secs(5);

/// Records the tenant behind `schema`. Called by the tenant registry whenever it opens or
/// refreshes a tenant, so a rename is picked up on the next refresh.
pub fn remember_tenant(schema: &str, guild_id: &str, name: &str) {
    TENANTS.insert(
        schema.to_owned(),
        TenantIdentity {
            guild_id: guild_id.to_owned(),
            name: name.trim().to_owned(),
        },
    );
}

/// The tenant whose schema `db` is pinned to, when the registry recorded one.
pub async fn current_tenant(db: &DatabaseConnection) -> Option<TenantIdentity> {
    if TENANTS.is_empty() || db.get_database_backend() != DbBackend::Postgres {
        return None;
    }
    let row = db
        .query_one(Statement::from_string(
            DbBackend::Postgres,
            "SELECT current_schema()",
        ))
        .await
        .ok()??;
    let schema: String = row.try_get_by_index(0).ok()?;
    TENANTS.get(&schema).map(|entry| entry.value().clone())
}

/// The language for `setting` when Discord reports `preferred` for the guild.
#[must_use]
pub fn resolve_locale(setting: &str, preferred: Option<&str>) -> Locale {
    Locale::from_setting(setting)
        .unwrap_or_else(|| preferred.map_or(Locale::En, Locale::from_discord))
}

/// The guild's `preferred_locale` from Discord, cached. English when it cannot be read.
pub async fn guild_locale(cfg: &Config, guild_id: &str) -> Locale {
    if let Some(entry) = GUILD_LOCALES.get(guild_id) {
        let (locale, read_at, answered) = *entry.value();
        let ttl = if answered {
            LOCALE_TTL
        } else {
            FAILED_LOCALE_TTL
        };
        if read_at.elapsed() < ttl {
            return locale;
        }
    }
    let preferred = fetch_preferred_locale(cfg, guild_id).await;
    let locale = resolve_locale("auto", preferred.as_deref());
    GUILD_LOCALES.insert(
        guild_id.to_owned(),
        (locale, Instant::now(), preferred.is_some()),
    );
    locale
}

async fn fetch_preferred_locale(cfg: &Config, guild_id: &str) -> Option<String> {
    let token = cfg
        .discord_bot_token
        .as_deref()
        .map(str::trim)
        .filter(|token| !token.is_empty())?;
    let url = format!(
        "{}/guilds/{guild_id}",
        cfg.discord_api_base.trim_end_matches('/')
    );
    let response = reqwest::Client::new()
        .get(url)
        .header("Authorization", format!("Bot {token}"))
        .timeout(DISCORD_TIMEOUT)
        .send()
        .await;
    match response {
        Ok(response) if response.status().is_success() => response
            .json::<serde_json::Value>()
            .await
            .ok()?
            .get("preferred_locale")?
            .as_str()
            .map(ToOwned::to_owned),
        Ok(response) => {
            tracing::warn!(guild_id, status = %response.status(), "discord guild locale lookup refused");
            None
        }
        Err(error) => {
            tracing::warn!(guild_id, error = %error, "discord guild locale lookup failed");
            None
        }
    }
}

/// Brand, language and site origin of one backend message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostContext {
    /// Registered tenant name; empty when unknown, and the header then leaves it out.
    pub brand: String,
    /// Language of the message.
    pub locale: Locale,
    /// Website origin without a trailing slash; empty when not configured.
    pub frontend_url: String,
}

impl PostContext {
    /// Resolves the brand and the language for the tenant behind `db`.
    ///
    /// `locale_setting` is the `discord_locale` guild setting (`it`, `en` or `auto`).
    pub async fn resolve(db: &DatabaseConnection, cfg: &Config, locale_setting: &str) -> Self {
        let tenant = current_tenant(db).await;
        let locale = match (Locale::from_setting(locale_setting), &tenant) {
            (Some(locale), _) => locale,
            (None, Some(tenant)) => guild_locale(cfg, &tenant.guild_id).await,
            (None, None) => Locale::En,
        };
        Self {
            brand: tenant.map(|tenant| tenant.name).unwrap_or_default(),
            locale,
            frontend_url: cfg.frontend_url.trim().trim_end_matches('/').to_owned(),
        }
    }

    /// Absolute website URL for an app path, or `None` without a configured site.
    #[must_use]
    pub fn link(&self, path: &str) -> Option<String> {
        if self.frontend_url.is_empty() {
            return None;
        }
        Some(format!(
            "{}/{}",
            self.frontend_url,
            path.trim_start_matches('/')
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pinned_setting_wins_over_the_server_locale() {
        assert_eq!(resolve_locale("en", Some("it")), Locale::En);
        assert_eq!(resolve_locale("it", None), Locale::It);
    }

    #[test]
    fn auto_follows_the_server_and_falls_back_to_english() {
        assert_eq!(resolve_locale("auto", Some("it")), Locale::It);
        assert_eq!(resolve_locale("auto", Some("de")), Locale::En);
        assert_eq!(resolve_locale("auto", None), Locale::En);
    }

    #[test]
    fn links_join_the_origin_and_the_path() {
        let context = PostContext {
            brand: String::new(),
            locale: Locale::En,
            frontend_url: "https://guild.example".to_owned(),
        };
        assert_eq!(
            context.link("/admin/bank-log").as_deref(),
            Some("https://guild.example/admin/bank-log")
        );
        let none = PostContext {
            frontend_url: String::new(),
            ..context
        };
        assert_eq!(none.link("/admin/bank-log"), None);
    }

    #[tokio::test]
    async fn sqlite_connections_have_no_tenant_and_resolve_auto_to_english() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        remember_tenant("t_test", "1", "Iron Wolves");
        assert_eq!(current_tenant(&db).await, None);
        let context = PostContext::resolve(&db, &Config::for_tests(), "auto").await;
        assert_eq!(context.locale, Locale::En);
        assert_eq!(context.brand, "");
    }
}
