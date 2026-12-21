//! Service logic for the admin module: guild settings and role CRUD.

use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait, QueryFilter,
    Set, TransactionTrait,
};

use std::collections::HashSet;

use crate::auth::Permission;
use crate::discord_api::{
    DiscordChannelPayload, DiscordGuildMemberPayload, DiscordRest, DiscordRolePayload,
    DiscordUserPayload, LiveDiscordRest, upstream,
};
use backend_core::config::Config;
use backend_core::errors::AppError;
use backend_entities::auth::{role, role_permission};
use backend_entities::users::{Column as UserColumn, Entity as UserEntity};

use super::models::{
    BrandColorsView, CreateRoleRequest, GuildSettingsView, PermissionCatalogEntry,
    PermissionMatrix, RolePermissionsView, UpdateBrandColorsRequest, UpdateGuildSettingsRequest,
    UpdateRoleRequest, VOICE_HUB_USER_PLACEHOLDER, VoiceHubView,
};
use backend_entities::admin::{
    ActiveModel as GuildSettingActiveModel, Entity as GuildSettingEntity, Model,
};

pub struct AdminService;

impl AdminService {
    /// Returns the singleton `guild_settings` row as a view.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Internal`] if the singleton is missing.
    pub async fn get_guild_settings(
        db: &DatabaseConnection,
    ) -> Result<GuildSettingsView, AppError> {
        let model = load_settings(db).await?;
        let mut view = GuildSettingsView::from_model(model);
        view.default_role_discord_id = default_role_discord_id(db).await?;
        Ok(view)
    }

    /// Returns the guild's brand colours.
    ///
    /// Cheap and permission-free on purpose: every member's session carries
    /// these so the app can theme itself, not just the admins who set them.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Internal`] if the settings singleton is missing.
    pub async fn get_brand_colors(db: &DatabaseConnection) -> Result<BrandColorsView, AppError> {
        let model = load_settings(db).await?;
        Ok(BrandColorsView {
            primary: model.brand_primary_color,
            secondary: model.brand_secondary_color,
            tertiary: model.brand_tertiary_color,
        })
    }

    /// Replaces the guild's brand colours.
    ///
    /// An absent field is left as-is; `""` clears the colour back to the
    /// product default.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Validation`] when a colour is not a hex triplet, or
    /// [`AppError::Database`] on DB failure.
    pub async fn update_brand_colors(
        db: &DatabaseConnection,
        editor_user_id: i64,
        req: &UpdateBrandColorsRequest,
    ) -> Result<BrandColorsView, AppError> {
        let existing = load_settings(db).await?;
        let mut active: GuildSettingActiveModel = existing.into();

        if let Some(value) = &req.primary {
            active.brand_primary_color = Set(normalize_hex_color(value, "primary")?);
        }
        if let Some(value) = &req.secondary {
            active.brand_secondary_color = Set(normalize_hex_color(value, "secondary")?);
        }
        if let Some(value) = &req.tertiary {
            active.brand_tertiary_color = Set(normalize_hex_color(value, "tertiary")?);
        }

        active.updated_at = Set(chrono::Utc::now().into());
        active.updated_by_user_id = Set(Some(editor_user_id));
        let saved = active.update(db).await?;
        Ok(BrandColorsView {
            primary: saved.brand_primary_color,
            secondary: saved.brand_secondary_color,
            tertiary: saved.brand_tertiary_color,
        })
    }

    /// Updates the singleton `guild_settings` row with the non-`None` fields of `req`.
    ///
    /// An empty string clears the field (see [`UpdateGuildSettingsRequest`]); a field that is
    /// simply absent (`None`) is left as-is.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] on DB failure.
    pub async fn update_guild_settings(
        db: &DatabaseConnection,
        editor_user_id: i64,
        req: &UpdateGuildSettingsRequest,
    ) -> Result<GuildSettingsView, AppError> {
        let existing = load_settings(db).await?;
        let mut active: GuildSettingActiveModel = existing.into();

        if let Some(value) = &req.discord_events_channel_id {
            active.discord_events_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_battles_channel_id {
            active.discord_battles_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_battles_cta_channel_id {
            active.discord_battles_cta_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_flash_mass_channel_id {
            active.discord_flash_mass_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_events_forum_channel_id {
            active.discord_events_forum_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_delivery {
            let delivery = crate::admin::models::normalize_discord_delivery(value)
                .map_err(AppError::Validation)?;
            active.discord_event_delivery = Set(delivery.to_string());
        }
        if let Some(value) = &req.discord_event_scheduled_tag_id {
            active.discord_event_scheduled_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_live_tag_id {
            active.discord_event_live_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_cta_tag_id {
            active.discord_event_cta_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_flash_tag_id {
            active.discord_event_flash_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_timezone {
            let timezone = value.trim();
            if timezone.is_empty() || timezone.len() > 64 {
                return Err(AppError::Validation(
                    "discord_event_timezone must be a non-empty IANA timezone name (max 64 characters)"
                        .to_string(),
                ));
            }
            active.discord_event_timezone = Set(timezone.to_string());
        }
        if let Some(value) = &req.discord_audit_log_channel_id {
            active.discord_audit_log_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_transaction_spam_channel_id {
            active.discord_transaction_spam_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_role_id {
            active.discord_event_role_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_auto_role_id {
            active.discord_auto_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_alliance_role_id {
            active.discord_alliance_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_splits_forum_channel_id {
            active.discord_splits_forum_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_split_pending_tag_id {
            active.discord_split_pending_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_split_completed_tag_id {
            active.discord_split_completed_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_split_not_completed_tag_id {
            active.discord_split_not_completed_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_split_lost_tag_id {
            active.discord_split_lost_tag_id = Set(normalize(value));
        }
        if let Some(value) = &req.discord_event_voice_category_id {
            active.discord_event_voice_category_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_community_role_id {
            active.discord_community_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_community_events_channel_id {
            active.discord_community_events_channel_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_community_voice_category_id {
            active.discord_community_voice_category_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(hubs) = &req.discord_voice_hubs {
            let hubs = normalize_voice_hubs(hubs)?;
            active.discord_voice_hubs = Set(if hubs.is_empty() {
                None
            } else {
                Some(serde_json::to_value(hubs).map_err(|error| {
                    AppError::Internal(format!("serialize voice hubs: {error}"))
                })?)
            });
        }
        if let Some(value) = &req.discord_giveaways_channel_id {
            active.discord_giveaways_channel_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_giveaways_role_id {
            active.discord_giveaways_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_channel_id {
            active.discord_applications_channel_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_category_id {
            active.discord_applications_category_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_archive_category_id {
            active.discord_applications_archive_category_id =
                Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_manage_role_id {
            active.discord_applications_manage_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_accepted_role_id {
            active.discord_applications_accepted_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_status_channel_id {
            active.discord_applications_status_channel_id =
                Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_applications_status_role_id {
            active.discord_applications_status_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.trial_role_id {
            active.trial_role_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(days) = req.trial_duration_days {
            if !(1..=365).contains(&days) {
                return Err(AppError::Validation(
                    "trial_duration_days must be between 1 and 365".into(),
                ));
            }
            active.trial_duration_days = Set(Some(days));
        }
        if let Some(value) = &req.discord_trials_channel_id {
            active.discord_trials_channel_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_locale {
            let locale = crate::admin::models::normalize_discord_locale(value)
                .map_err(AppError::Validation)?;
            active.discord_locale = Set(locale.to_string());
        }
        if let Some(value) = req.discord_applications_open {
            active.discord_applications_open = Set(value);
        }
        if let Some(value) = &req.discord_applications_panel_title {
            active.discord_applications_panel_title =
                Set(normalize_application_text(value, 256, "panel title")?);
        }
        if let Some(value) = &req.discord_applications_panel_message {
            active.discord_applications_panel_message =
                Set(normalize_application_text(value, 4000, "panel message")?);
        }
        if let Some(value) = &req.discord_applications_manage_title {
            active.discord_applications_manage_title =
                Set(normalize_application_text(value, 256, "manage title")?);
        }
        if let Some(value) = &req.discord_applications_manage_message {
            active.discord_applications_manage_message =
                Set(normalize_application_text(value, 4000, "manage message")?);
        }
        if let Some(value) = &req.discord_applications_closed_message {
            active.discord_applications_closed_message =
                Set(normalize_application_text(value, 4000, "closed message")?);
        }
        if let Some(value) = &req.discord_applications_closed_title {
            active.discord_applications_closed_title =
                Set(normalize_application_text(value, 256, "closed title")?);
        }
        if let Some(value) = &req.discord_applications_close_title {
            active.discord_applications_close_title =
                Set(normalize_application_text(value, 256, "close title")?);
        }
        if let Some(value) = &req.discord_applications_close_message {
            active.discord_applications_close_message =
                Set(normalize_application_text(value, 4000, "close message")?);
        }
        if let Some(value) = &req.discord_applications_accept_title {
            active.discord_applications_accept_title =
                Set(normalize_application_text(value, 256, "accept title")?);
        }
        if let Some(value) = &req.discord_applications_decline_title {
            active.discord_applications_decline_title =
                Set(normalize_application_text(value, 256, "decline title")?);
        }
        if let Some(value) = &req.discord_applications_no_permission_title {
            active.discord_applications_no_permission_title =
                Set(normalize_application_text(value, 256, "permission title")?);
        }
        if let Some(value) = &req.discord_applications_already_open_title {
            active.discord_applications_already_open_title = Set(normalize_application_text(
                value,
                256,
                "already-open title",
            )?);
        }
        if let Some(value) = &req.discord_applications_final_title {
            active.discord_applications_final_title =
                Set(normalize_application_text(value, 256, "final title")?);
        }
        if let Some(value) = &req.discord_applications_no_permission_message {
            active.discord_applications_no_permission_message = Set(normalize_application_text(
                value,
                4000,
                "permission message",
            )?);
        }
        if let Some(value) = &req.discord_applications_already_open_message {
            active.discord_applications_already_open_message = Set(normalize_application_text(
                value,
                4000,
                "already-open message",
            )?);
        }
        if let Some(value) = &req.discord_applications_accept_message {
            active.discord_applications_accept_message =
                Set(normalize_application_text(value, 4000, "accept message")?);
        }
        if let Some(value) = &req.discord_applications_decline_message {
            active.discord_applications_decline_message =
                Set(normalize_application_text(value, 4000, "decline message")?);
        }
        if let Some(value) = &req.discord_applications_error_message {
            active.discord_applications_error_message =
                Set(normalize_application_text(value, 4000, "error message")?);
        }
        if let Some(value) = &req.discord_applications_result_message {
            active.discord_applications_result_message =
                Set(normalize_application_text(value, 4000, "result message")?);
        }
        if let Some(value) = &req.discord_applications_welcome_title {
            active.discord_applications_welcome_title =
                Set(normalize_application_text(value, 256, "welcome title")?);
        }
        if let Some(value) = &req.discord_applications_welcome_message {
            active.discord_applications_welcome_message =
                Set(normalize_application_text(value, 4000, "welcome message")?);
        }
        if let Some(value) = &req.discord_applications_status_open_message {
            active.discord_applications_status_open_message = Set(normalize_application_text(
                value,
                4000,
                "open status message",
            )?);
        }
        if let Some(value) = &req.discord_applications_status_closed_message {
            active.discord_applications_status_closed_message = Set(normalize_application_text(
                value,
                4000,
                "closed status message",
            )?);
        }
        if let Some(value) = &req.discord_applications_panel_message_id {
            active.discord_applications_panel_message_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_tickets_archive_channel_id {
            active.discord_tickets_archive_channel_id = Set(normalize_discord_snowflake(value)?);
        }
        if let Some(value) = &req.discord_tickets_welcome_title {
            active.discord_tickets_welcome_title = Set(normalize_application_text(
                value,
                256,
                "ticket welcome title",
            )?);
        }
        if let Some(value) = &req.discord_tickets_welcome_message {
            active.discord_tickets_welcome_message = Set(normalize_application_text(
                value,
                4000,
                "ticket welcome message",
            )?);
        }
        if let Some(value) = &req.discord_tickets_closed_title {
            active.discord_tickets_closed_title = Set(normalize_application_text(
                value,
                256,
                "ticket closed title",
            )?);
        }
        if let Some(value) = &req.discord_tickets_closed_message {
            active.discord_tickets_closed_message = Set(normalize_application_text(
                value,
                4000,
                "ticket closed message",
            )?);
        }
        if let Some(value) = req.default_split_fee {
            if !(sea_orm::prelude::Decimal::ZERO..=sea_orm::prelude::Decimal::from(100))
                .contains(&value)
            {
                return Err(AppError::Validation(
                    "default split fee must be between 0 and 100".to_string(),
                ));
            }
            active.default_split_fee = Set(value);
        }
        if let Some(value) = req.market_tax_percent {
            if !(sea_orm::prelude::Decimal::ZERO..=sea_orm::prelude::Decimal::from(100))
                .contains(&value)
            {
                return Err(AppError::Validation(
                    "market tax must be between 0 and 100".to_string(),
                ));
            }
            active.market_tax_percent = Set(value);
        }
        if let Some(value) = req.city_split_fee {
            if !(sea_orm::prelude::Decimal::ZERO..=sea_orm::prelude::Decimal::from(100))
                .contains(&value)
            {
                return Err(AppError::Validation(
                    "city split fee must be between 0 and 100".to_string(),
                ));
            }
            active.city_split_fee = Set(value);
        }
        if let Some(value) = req.hideout_split_fee {
            if !(sea_orm::prelude::Decimal::ZERO..=sea_orm::prelude::Decimal::from(100))
                .contains(&value)
            {
                return Err(AppError::Validation(
                    "hideout split fee must be between 0 and 100".to_string(),
                ));
            }
            active.hideout_split_fee = Set(value);
        }
        if let Some(value) = &req.discord_bank_log_channel_id {
            active.discord_bank_log_channel_id = Set(normalize(value));
        }
        if let Some(value) = &req.bank_log_seller_accounts {
            active.bank_log_seller_accounts = Set(normalize_seller_accounts(value)?);
        }
        active.updated_at = Set(chrono::Utc::now().into());
        active.updated_by_user_id = Set(Some(editor_user_id));
        let updated = active.update(db).await.map_err(AppError::Database)?;

        let _ = crate::audit::service::AuditService::log(
            db,
            "GUILD_SETTINGS_SET",
            Some("GUILD_SETTINGS"),
            Some(1),
            Some(editor_user_id),
            Some(serde_json::json!({
                "discord_events_channel_id": req.discord_events_channel_id,
                "discord_battles_channel_id": req.discord_battles_channel_id,
                "discord_battles_cta_channel_id": req.discord_battles_cta_channel_id,
                "discord_flash_mass_channel_id": req.discord_flash_mass_channel_id,
                "discord_event_timezone": req.discord_event_timezone,
                "discord_audit_log_channel_id": req.discord_audit_log_channel_id,
                "discord_transaction_spam_channel_id": req.discord_transaction_spam_channel_id,
                "discord_event_role_id": req.discord_event_role_id,
                "discord_auto_role_id": req.discord_auto_role_id,
                "discord_alliance_role_id": req.discord_alliance_role_id,
                "discord_splits_forum_channel_id": req.discord_splits_forum_channel_id,
                "discord_split_pending_tag_id": req.discord_split_pending_tag_id,
                "discord_split_completed_tag_id": req.discord_split_completed_tag_id,
                "discord_split_not_completed_tag_id": req.discord_split_not_completed_tag_id,
                "discord_split_lost_tag_id": req.discord_split_lost_tag_id,
                "discord_event_voice_category_id": req.discord_event_voice_category_id,
                "discord_community_role_id": req.discord_community_role_id,
                "discord_community_events_channel_id": req.discord_community_events_channel_id,
                "discord_community_voice_category_id": req.discord_community_voice_category_id,
                "discord_voice_hubs": req.discord_voice_hubs,
                "discord_applications_channel_id": req.discord_applications_channel_id,
                "discord_applications_category_id": req.discord_applications_category_id,
                "discord_applications_archive_category_id": req.discord_applications_archive_category_id,
                "discord_applications_manage_role_id": req.discord_applications_manage_role_id,
                "discord_applications_accepted_role_id": req.discord_applications_accepted_role_id,
                "discord_applications_status_channel_id": req.discord_applications_status_channel_id,
                "discord_applications_status_role_id": req.discord_applications_status_role_id,
                "trial_role_id": req.trial_role_id,
                "trial_duration_days": req.trial_duration_days,
                "discord_trials_channel_id": req.discord_trials_channel_id,
                "discord_locale": req.discord_locale,
                "discord_applications_open": req.discord_applications_open,
                "discord_applications_panel_title": req.discord_applications_panel_title,
                "discord_applications_panel_message": req.discord_applications_panel_message,
                "discord_applications_manage_title": req.discord_applications_manage_title,
                "discord_applications_manage_message": req.discord_applications_manage_message,
                "discord_applications_closed_message": req.discord_applications_closed_message,
                "discord_applications_closed_title": req.discord_applications_closed_title,
                "discord_applications_close_title": req.discord_applications_close_title,
                "discord_applications_close_message": req.discord_applications_close_message,
                "discord_applications_accept_title": req.discord_applications_accept_title,
                "discord_applications_decline_title": req.discord_applications_decline_title,
                "discord_applications_no_permission_title": req.discord_applications_no_permission_title,
                "discord_applications_already_open_title": req.discord_applications_already_open_title,
                "discord_applications_final_title": req.discord_applications_final_title,
                "discord_applications_no_permission_message": req.discord_applications_no_permission_message,
                "discord_applications_already_open_message": req.discord_applications_already_open_message,
                "discord_applications_accept_message": req.discord_applications_accept_message,
                "discord_applications_decline_message": req.discord_applications_decline_message,
                "discord_applications_error_message": req.discord_applications_error_message,
                "discord_applications_result_message": req.discord_applications_result_message,
                "discord_applications_welcome_title": req.discord_applications_welcome_title,
                "discord_applications_welcome_message": req.discord_applications_welcome_message,
                "discord_applications_status_open_message": req.discord_applications_status_open_message,
                "discord_applications_status_closed_message": req.discord_applications_status_closed_message,
                "discord_applications_panel_message_id": req.discord_applications_panel_message_id,
                "discord_tickets_archive_channel_id": req.discord_tickets_archive_channel_id,
                "discord_tickets_welcome_title": req.discord_tickets_welcome_title,
                "discord_tickets_welcome_message": req.discord_tickets_welcome_message,
                "discord_tickets_closed_title": req.discord_tickets_closed_title,
                "discord_tickets_closed_message": req.discord_tickets_closed_message,
                "default_split_fee": req.default_split_fee,
                "market_tax_percent": req.market_tax_percent,
                "city_split_fee": req.city_split_fee,
                "hideout_split_fee": req.hideout_split_fee,
                "discord_bank_log_channel_id": req.discord_bank_log_channel_id,
                "bank_log_seller_accounts": req.bank_log_seller_accounts,
            })),
        )
        .await;

        let mut view = GuildSettingsView::from_model(updated);
        view.default_role_discord_id = default_role_discord_id(db).await?;
        Ok(view)
    }

    /// Returns the `AutoRole` configuration without exposing unrelated guild settings.
    pub async fn get_autorole_settings(
        db: &DatabaseConnection,
    ) -> Result<super::models::AutoRoleSettingsView, AppError> {
        autorole_view(db).await
    }

    /// Updates the `AutoRole` after confirming that the selected Discord role exists and is not
    /// managed by an integration or the guild itself (`@everyone`).
    pub async fn update_autorole(
        db: &DatabaseConnection,
        editor_user_id: i64,
        cfg: &Config,
        guild_id: &str,
        raw_role_id: &str,
    ) -> Result<super::models::AutoRoleSettingsView, AppError> {
        let role_id = parse_discord_role_id(Some(raw_role_id))?;
        if let Some(role_id) = &role_id {
            let roles = fetch_discord_roles(cfg, guild_id).await?;
            let role = roles
                .iter()
                .find(|role| role.id == *role_id)
                .ok_or_else(|| {
                    AppError::Validation("Discord role was not found in this server".to_string())
                })?;
            // A role whose id equals the guild id is @everyone.
            if role.id == guild_id || role.managed {
                return Err(AppError::Validation(
                    "the selected Discord role cannot be assigned by the bot".to_string(),
                ));
            }
        }

        let existing = load_settings(db).await?;
        let mut active: GuildSettingActiveModel = existing.into();
        active.discord_auto_role_id = Set(role_id.clone());
        active.updated_at = Set(chrono::Utc::now().into());
        active.updated_by_user_id = Set(Some(editor_user_id));
        active.update(db).await.map_err(AppError::Database)?;

        let _ = crate::audit::service::AuditService::log(
            db,
            "AUTOROLE_SET",
            Some("GUILD_SETTINGS"),
            Some(1),
            Some(editor_user_id),
            Some(serde_json::json!({ "discord_auto_role_id": role_id })),
        )
        .await;

        autorole_view(db).await
    }

    /// Retrieves the non-managed Discord roles available to this tenant's guild.
    pub async fn discord_roles(
        cfg: &Config,
        guild_id: &str,
    ) -> Result<Vec<super::models::DiscordRoleView>, AppError> {
        let mut roles: Vec<super::models::DiscordRoleView> = fetch_discord_roles(cfg, guild_id)
            .await?
            .into_iter()
            .filter(|role| role.id != guild_id && !role.managed)
            .map(|role| super::models::DiscordRoleView {
                id: role.id,
                name: role.name,
                position: role.position,
                managed: role.managed,
            })
            .collect();
        roles.sort_by(|a, b| {
            b.position
                .cmp(&a.position)
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(roles)
    }

    /// Retrieves Discord guild channels the admin can pick from (text, voice, category, forum).
    pub async fn discord_channels(
        cfg: &Config,
        guild_id: &str,
    ) -> Result<Vec<super::models::DiscordChannelView>, AppError> {
        let mut channels: Vec<super::models::DiscordChannelView> =
            fetch_discord_channels(cfg, guild_id)
                .await?
                .into_iter()
                .filter_map(map_discord_channel)
                .collect();
        channels.sort_by(|a, b| {
            a.position.cmp(&b.position).then_with(|| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            })
        });
        Ok(channels)
    }

    /// Human Discord guild members who do not yet have a local `users` row.
    ///
    /// Requires the bot token and the Server Members Intent. Bots are omitted.
    pub async fn discord_unregistered_members(
        db: &DatabaseConnection,
        cfg: &Config,
        guild_id: &str,
        query: Option<&str>,
    ) -> Result<Vec<super::models::DiscordMemberView>, AppError> {
        let members = fetch_discord_members(cfg, guild_id).await?;
        let registered = registered_discord_ids(db).await?;
        Ok(unregistered_discord_members(members, &registered, query))
    }

    /// One human guild member, used to verify the Discord id before provisioning.
    pub async fn discord_member(
        cfg: &Config,
        guild_id: &str,
        discord_user_id: &str,
    ) -> Result<(super::models::DiscordMemberView, Vec<String>), AppError> {
        let payload = fetch_discord_member(cfg, guild_id, discord_user_id).await?;
        let Some(user) = payload.user.filter(|user| !user.bot) else {
            return Err(AppError::Validation(
                "this Discord member is a bot or has no user payload".to_string(),
            ));
        };
        Ok((
            discord_member_view(&user, payload.nick.as_deref()),
            payload.roles,
        ))
    }

    /// The full role → permission matrix, including Discord-link fields.
    ///
    /// # Errors
    ///
    /// Returns [`AppError::Database`] when either table cannot be read.
    pub async fn permission_matrix(db: &DatabaseConnection) -> Result<PermissionMatrix, AppError> {
        let roles = role::Entity::find().all(db).await?;
        let mappings = role_permission::Entity::find().all(db).await?;

        let mut views: Vec<RolePermissionsView> = roles
            .into_iter()
            .map(|r| {
                let mut permissions: Vec<String> = mappings
                    .iter()
                    .filter(|m| m.role_id == r.id)
                    .map(|m| m.permission.clone())
                    .collect();
                permissions.sort();
                RolePermissionsView {
                    role_id: r.id,
                    role_name: r.name,
                    priority: r.priority,
                    discord_role_id: r.discord_role_id,
                    is_default: r.is_default,
                    is_staff: r.is_staff,
                    grants_staff: r.grants_staff,
                    permissions,
                }
            })
            .collect();
        views.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| a.role_name.cmp(&b.role_name))
        });

        let mut catalog: Vec<PermissionCatalogEntry> = Permission::catalog()
            .into_iter()
            .map(|info| PermissionCatalogEntry {
                key: info.key.to_string(),
                resource: info.resource.to_string(),
                action: info.action.to_string(),
            })
            .collect();
        catalog.sort_by(|a, b| a.resource.cmp(&b.resource).then_with(|| a.key.cmp(&b.key)));
        let available_permissions: Vec<String> = catalog.iter().map(|e| e.key.clone()).collect();

        Ok(PermissionMatrix {
            roles: views,
            available_permissions,
            permission_catalog: catalog,
        })
    }

    /// Creates a gestionale role, optionally linked to a Discord snowflake.
    ///
    /// # Errors
    ///
    /// `Validation` for empty name / malformed snowflake; `Conflict` for duplicate name or link.
    pub async fn create_role(
        db: &DatabaseConnection,
        editor_user_id: i64,
        req: &CreateRoleRequest,
    ) -> Result<PermissionMatrix, AppError> {
        let name = normalize_role_name(&req.name)?;
        let discord_role_id = parse_discord_role_id(req.discord_role_id.as_deref())?;
        let (is_staff, grants_staff) = normalize_staff_flags(
            &discord_role_id,
            req.is_default,
            req.is_staff,
            req.grants_staff,
        )?;

        ensure_name_available(db, &name, None).await?;
        if let Some(snowflake) = &discord_role_id {
            ensure_discord_link_available(db, snowflake, None).await?;
        }

        let model = role::ActiveModel {
            id: Set(uuid::Uuid::new_v4().to_string()),
            name: Set(name.clone()),
            priority: Set(req.priority),
            discord_role_id: Set(discord_role_id.clone()),
            is_default: Set(false),
            is_staff: Set(false),
            grants_staff: Set(false),
        };

        let txn = db.begin().await?;
        if req.is_default {
            unset_defaults(&txn).await?;
        }
        if is_staff {
            unset_staff(&txn).await?;
        }
        let mut model = model;
        model.is_default = Set(req.is_default);
        model.is_staff = Set(is_staff);
        model.grants_staff = Set(grants_staff);
        let inserted = model.insert(&txn).await.map_err(map_role_write_err)?;
        txn.commit().await?;

        let _ = crate::audit::service::AuditService::log(
            db,
            "ROLE_CREATE",
            Some("ROLE"),
            None,
            Some(editor_user_id),
            Some(serde_json::json!({
                "role_id": inserted.id,
                "name": inserted.name,
                "priority": inserted.priority,
                "discord_role_id": inserted.discord_role_id,
                "is_default": inserted.is_default,
                "is_staff": inserted.is_staff,
                "grants_staff": inserted.grants_staff,
            })),
        )
        .await;

        Self::permission_matrix(db).await
    }

    /// Partial-updates a gestionale role.
    ///
    /// # Errors
    ///
    /// `NotFound` if the id is unknown; `Validation`/`Conflict` as for create.
    pub async fn update_role(
        db: &DatabaseConnection,
        editor_user_id: i64,
        role_id: &str,
        req: &UpdateRoleRequest,
    ) -> Result<PermissionMatrix, AppError> {
        let existing = role::Entity::find_by_id(role_id.to_string())
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("role {role_id} not found")))?;

        let mut next_name = existing.name.clone();
        if let Some(name) = &req.name {
            next_name = normalize_role_name(name)?;
            ensure_name_available(db, &next_name, Some(&existing.id)).await?;
        }

        let mut next_discord = existing.discord_role_id.clone();
        if let Some(raw) = &req.discord_role_id {
            next_discord = parse_discord_role_id(Some(raw))?;
            if let Some(snowflake) = &next_discord {
                ensure_discord_link_available(db, snowflake, Some(&existing.id)).await?;
            }
        }

        let next_priority = req.priority.unwrap_or(existing.priority);
        let next_default = req.is_default.unwrap_or(existing.is_default);
        // Unlinking clears staff flags unless the request explicitly sets them true
        // (which `normalize_staff_flags` then rejects).
        let requested_staff = if next_discord.is_none() {
            req.is_staff.unwrap_or(false)
        } else {
            req.is_staff.unwrap_or(existing.is_staff)
        };
        let requested_grants = if next_discord.is_none() {
            req.grants_staff.unwrap_or(false)
        } else {
            req.grants_staff.unwrap_or(existing.grants_staff)
        };
        let (next_staff, next_grants) = normalize_staff_flags(
            &next_discord,
            next_default,
            requested_staff,
            requested_grants,
        )?;

        let txn = db.begin().await?;
        if next_default && !existing.is_default {
            unset_defaults(&txn).await?;
        }
        if next_staff && !existing.is_staff {
            unset_staff(&txn).await?;
        }

        let mut active: role::ActiveModel = existing.clone().into();
        active.name = Set(next_name.clone());
        active.priority = Set(next_priority);
        active.discord_role_id = Set(next_discord.clone());
        active.is_default = Set(next_default);
        active.is_staff = Set(next_staff);
        active.grants_staff = Set(next_grants);
        active.update(&txn).await.map_err(map_role_write_err)?;
        txn.commit().await?;

        let _ = crate::audit::service::AuditService::log(
            db,
            "ROLE_UPDATE",
            Some("ROLE"),
            None,
            Some(editor_user_id),
            Some(serde_json::json!({
                "role_id": role_id,
                "name": next_name,
                "priority": next_priority,
                "discord_role_id": next_discord,
                "is_default": next_default,
                "is_staff": next_staff,
                "grants_staff": next_grants,
            })),
        )
        .await;

        Self::permission_matrix(db).await
    }

    /// Deletes a gestionale role and its permission rows (FK cascade).
    ///
    /// # Errors
    ///
    /// `NotFound`; `Conflict` when deleting the default role or the last `roles.manage` grant
    /// (unless `is_superadmin`).
    pub async fn delete_role(
        db: &DatabaseConnection,
        editor_user_id: i64,
        role_id: &str,
        is_superadmin: bool,
    ) -> Result<PermissionMatrix, AppError> {
        let existing = role::Entity::find_by_id(role_id.to_string())
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound(format!("role {role_id} not found")))?;

        if existing.is_default {
            return Err(AppError::Conflict(
                "cannot delete the default fallback role; assign another default first".to_string(),
            ));
        }

        if !is_superadmin {
            let this_grants = role_grants(db, role_id, Permission::RolesManage).await?;
            if this_grants {
                let others = other_role_grants(db, role_id, Permission::RolesManage).await?;
                if !others {
                    return Err(AppError::Conflict(
                        "cannot delete the last role that grants roles.manage".to_string(),
                    ));
                }
            }
        }

        role::Entity::delete_by_id(role_id.to_string())
            .exec(db)
            .await?;

        let _ = crate::audit::service::AuditService::log(
            db,
            "ROLE_DELETE",
            Some("ROLE"),
            None,
            Some(editor_user_id),
            Some(serde_json::json!({
                "role_id": role_id,
                "name": existing.name,
            })),
        )
        .await;

        Self::permission_matrix(db).await
    }
}

async fn default_role_discord_id(db: &DatabaseConnection) -> Result<Option<String>, AppError> {
    Ok(role::Entity::find()
        .filter(role::Column::IsDefault.eq(true))
        .one(db)
        .await?
        .and_then(|row| row.discord_role_id))
}

async fn autorole_view(
    db: &DatabaseConnection,
) -> Result<super::models::AutoRoleSettingsView, AppError> {
    let settings = load_settings(db).await?;
    Ok(super::models::AutoRoleSettingsView {
        discord_auto_role_id: settings.discord_auto_role_id,
        default_role_discord_id: default_role_discord_id(db).await?,
    })
}

/// Maximum members per listing page (Discord caps it at 1000).
const MEMBER_PAGE_SIZE: u16 = 1000;

async fn fetch_discord_roles(
    cfg: &Config,
    guild_id: &str,
) -> Result<Vec<DiscordRolePayload>, AppError> {
    LiveDiscordRest::new(cfg)
        .guild_roles(guild_id)
        .await
        .map_err(|error| upstream("Discord roles request failed", error))
}

async fn fetch_discord_channels(
    cfg: &Config,
    guild_id: &str,
) -> Result<Vec<DiscordChannelPayload>, AppError> {
    LiveDiscordRest::new(cfg)
        .guild_channels(guild_id)
        .await
        .map_err(|error| upstream("Discord channels request failed", error))
}

async fn fetch_discord_members(
    cfg: &Config,
    guild_id: &str,
) -> Result<Vec<DiscordGuildMemberPayload>, AppError> {
    let discord = LiveDiscordRest::new(cfg);
    let mut members = Vec::new();
    let mut after: Option<String> = None;

    loop {
        let page = discord
            .guild_members_page(guild_id, after.as_deref(), MEMBER_PAGE_SIZE)
            .await
            .map_err(|error| upstream("Discord members request failed", error))?;
        if page.is_empty() {
            break;
        }
        let last_id = page
            .iter()
            .rev()
            .find_map(|member| member.user.as_ref().map(|user| user.id.clone()));
        let page_len = page.len();
        members.extend(page);
        if page_len < usize::from(MEMBER_PAGE_SIZE) {
            break;
        }
        match last_id {
            Some(id) => after = Some(id),
            None => break,
        }
    }

    Ok(members)
}

async fn fetch_discord_member(
    cfg: &Config,
    guild_id: &str,
    discord_user_id: &str,
) -> Result<DiscordGuildMemberPayload, AppError> {
    match LiveDiscordRest::new(cfg)
        .guild_member(guild_id, discord_user_id)
        .await
    {
        Ok(member) => Ok(member),
        Err(error) if error.is_already_gone() => Err(AppError::Validation(
            "this member is not in the Discord guild".to_string(),
        )),
        Err(error) => Err(upstream("Discord member request failed", error)),
    }
}

async fn registered_discord_ids(db: &DatabaseConnection) -> Result<HashSet<String>, AppError> {
    let users = UserEntity::find()
        .filter(UserColumn::DiscordId.is_not_null())
        .all(db)
        .await?;
    Ok(users
        .into_iter()
        .filter_map(|user| user.discord_id)
        .collect())
}

fn discord_member_view(
    user: &DiscordUserPayload,
    nick: Option<&str>,
) -> super::models::DiscordMemberView {
    super::models::DiscordMemberView {
        display_name: discord_display_name(nick, user.global_name.as_deref(), &user.username),
        id: user.id.clone(),
        username: user.username.clone(),
        global_name: user.global_name.clone(),
        nick: nick.map(str::to_string),
        avatar: user.avatar.clone(),
    }
}

fn discord_display_name(nick: Option<&str>, global_name: Option<&str>, username: &str) -> String {
    nick.map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| global_name.map(str::trim).filter(|value| !value.is_empty()))
        .unwrap_or(username)
        .to_string()
}

fn unregistered_discord_members(
    members: Vec<DiscordGuildMemberPayload>,
    registered_ids: &HashSet<String>,
    query: Option<&str>,
) -> Vec<super::models::DiscordMemberView> {
    let needle = query
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase);
    let mut views: Vec<super::models::DiscordMemberView> = members
        .into_iter()
        .filter_map(|member| {
            let user = member.user.filter(|user| !user.bot)?;
            if registered_ids.contains(&user.id) {
                return None;
            }
            let view = discord_member_view(&user, member.nick.as_deref());
            if let Some(needle) = &needle {
                let haystack = format!(
                    "{} {} {} {}",
                    view.display_name,
                    view.username,
                    view.global_name.as_deref().unwrap_or(""),
                    view.nick.as_deref().unwrap_or("")
                )
                .to_lowercase();
                if !haystack.contains(needle) {
                    return None;
                }
            }
            Some(view)
        })
        .collect();
    views.sort_by(|left, right| {
        left.display_name
            .to_lowercase()
            .cmp(&right.display_name.to_lowercase())
            .then_with(|| left.username.cmp(&right.username))
    });
    views
}

/// Maps a Discord channel type onto the picker kinds the admin UI understands.
#[must_use]
fn classify_discord_channel(type_id: i32) -> Option<&'static str> {
    match type_id {
        0 | 5 => Some("text"),
        2 | 13 => Some("voice"),
        4 => Some("category"),
        15 | 16 => Some("forum"),
        _ => None,
    }
}

fn map_discord_channel(
    payload: DiscordChannelPayload,
) -> Option<super::models::DiscordChannelView> {
    let kind = classify_discord_channel(payload.type_id)?;
    Some(super::models::DiscordChannelView {
        id: payload.id,
        name: payload.name,
        kind: kind.to_string(),
        type_id: payload.type_id,
        parent_id: payload.parent_id,
        position: payload.position,
        available_tags: payload
            .available_tags
            .into_iter()
            .map(|tag| super::models::DiscordForumTagView {
                id: tag.id,
                name: tag.name,
            })
            .collect(),
    })
}

/// Empty string means "clear"; anything else is stored verbatim (trimmed).
fn normalize(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Validates a brand colour and stores it in one canonical form.
///
/// These values are interpolated straight into CSS custom properties in the
/// browser, so nothing but a hex triplet may ever come back out of the
/// database: anything else would let whoever can edit guild settings inject
/// arbitrary CSS into every member's page. `#rgb` is expanded to `#rrggbb` and
/// the digits are lowercased so the stored value round-trips into a colour
/// input without surprises.
fn normalize_hex_color(value: &str, field: &str) -> Result<Option<String>, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let digits = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::Validation(format!(
            "{field} colour must be a hex colour like #5865f2"
        )));
    }
    let expanded = match digits.len() {
        3 => digits.chars().flat_map(|c| [c, c]).collect::<String>(),
        6 => digits.to_owned(),
        _ => {
            return Err(AppError::Validation(format!(
                "{field} colour must be a hex colour like #5865f2"
            )));
        }
    };
    Ok(Some(format!("#{}", expanded.to_ascii_lowercase())))
}

/// Validates a Discord snowflake while retaining the standard empty-string-means-clear convention.
fn normalize_application_text(
    value: &str,
    max_len: usize,
    field: &str,
) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation(format!(
            "application {field} cannot be empty"
        )));
    }
    if trimmed.chars().count() > max_len {
        return Err(AppError::Validation(format!(
            "application {field} exceeds {max_len} characters"
        )));
    }
    Ok(trimmed.to_string())
}

/// Trims, de-duplicates (case-insensitive) and re-joins a comma-separated list of in-game names.
fn normalize_seller_accounts(value: &str) -> Result<String, AppError> {
    let mut names: Vec<String> = Vec::new();
    for name in value
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        if name.chars().count() > 64 {
            return Err(AppError::Validation(
                "a seller account name is longer than 64 characters".to_string(),
            ));
        }
        if !names.iter().any(|known| known.eq_ignore_ascii_case(name)) {
            names.push(name.to_string());
        }
    }
    if names.len() > 20 {
        return Err(AppError::Validation(
            "at most 20 seller accounts can be set".to_string(),
        ));
    }
    Ok(names.join(", "))
}

fn normalize_discord_snowflake(value: &str) -> Result<Option<String>, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !trimmed.chars().all(|character| character.is_ascii_digit())
        || !(17..=20).contains(&trimmed.len())
    {
        return Err(AppError::Validation(format!(
            "'{trimmed}' is not a Discord ID: it must be a snowflake (17-20 digits)"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

/// Most hubs a guild may configure.
const MAX_VOICE_HUBS: usize = 10;
/// Discord's channel name limit.
const MAX_VOICE_HUB_NAME_CHARS: usize = 100;

/// Validates the hub list an admin sends: both ids are snowflakes, each trigger channel belongs
/// to one hub and is not its own category, and a blank name falls back to `{user}`.
fn normalize_voice_hubs(hubs: &[VoiceHubView]) -> Result<Vec<VoiceHubView>, AppError> {
    if hubs.len() > MAX_VOICE_HUBS {
        return Err(AppError::Validation(format!(
            "at most {MAX_VOICE_HUBS} voice hubs can be set"
        )));
    }
    let required = |value: &str, field: &str| -> Result<String, AppError> {
        let trimmed = value.trim();
        if trimmed.len() < 17
            || trimmed.len() > 20
            || !trimmed.chars().all(|character| character.is_ascii_digit())
        {
            return Err(AppError::Validation(format!(
                "every voice hub needs a {field} (a Discord snowflake, 17-20 digits)"
            )));
        }
        Ok(trimmed.to_string())
    };
    let mut triggers = HashSet::new();
    hubs.iter()
        .map(|hub| {
            let trigger_channel_id = required(&hub.trigger_channel_id, "trigger_channel_id")?;
            let category_id = required(&hub.category_id, "category_id")?;
            if trigger_channel_id == category_id {
                return Err(AppError::Validation(
                    "a voice hub's trigger channel cannot be its category".to_string(),
                ));
            }
            if !triggers.insert(trigger_channel_id.clone()) {
                return Err(AppError::Validation(
                    "each trigger channel can belong to only one voice hub".to_string(),
                ));
            }
            let name = hub.name_template.trim();
            if name.chars().count() > MAX_VOICE_HUB_NAME_CHARS {
                return Err(AppError::Validation(format!(
                    "a voice hub's name_template can be at most {MAX_VOICE_HUB_NAME_CHARS} characters"
                )));
            }
            Ok(VoiceHubView {
                trigger_channel_id,
                category_id,
                name_template: if name.is_empty() {
                    VOICE_HUB_USER_PLACEHOLDER.to_string()
                } else {
                    name.to_string()
                },
            })
        })
        .collect()
}

/// Loads the singleton settings row, raising `Internal` if it is missing (it is seeded by the
/// migration so this should only happen on a corrupted DB).
async fn load_settings(db: &DatabaseConnection) -> Result<Model, AppError> {
    GuildSettingEntity::find()
        .one(db)
        .await
        .map_err(AppError::Database)?
        .ok_or_else(|| AppError::Internal("guild_settings singleton row is missing".to_string()))
}

fn normalize_role_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("role name is required".to_string()));
    }
    if trimmed.eq_ignore_ascii_case("SuperAdmin") {
        return Err(AppError::Validation(
            "SuperAdmin is reserved for the env bypass and cannot be created as a role".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn parse_discord_role_id(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(value) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if !value.chars().all(|c| c.is_ascii_digit()) || value.len() < 17 || value.len() > 20 {
        return Err(AppError::Validation(
            "discord_role_id must be a Discord snowflake (17-20 digits)".to_string(),
        ));
    }
    Ok(Some(value.to_string()))
}

async fn ensure_name_available(
    db: &DatabaseConnection,
    name: &str,
    except_id: Option<&str>,
) -> Result<(), AppError> {
    let existing = role::Entity::find()
        .filter(role::Column::Name.eq(name))
        .one(db)
        .await?;
    if existing.is_some_and(|row| except_id.is_none_or(|id| row.id != id)) {
        return Err(AppError::Conflict(format!(
            "role name {name} is already taken"
        )));
    }
    Ok(())
}

async fn ensure_discord_link_available(
    db: &DatabaseConnection,
    snowflake: &str,
    except_id: Option<&str>,
) -> Result<(), AppError> {
    let existing = role::Entity::find()
        .filter(role::Column::DiscordRoleId.eq(snowflake))
        .one(db)
        .await?;
    if existing.is_some_and(|row| except_id.is_none_or(|id| row.id != id)) {
        return Err(AppError::Conflict(
            "that Discord role is already linked to another gestionale role".to_string(),
        ));
    }
    Ok(())
}

async fn unset_defaults<C: ConnectionTrait>(db: &C) -> Result<(), AppError> {
    let current = role::Entity::find()
        .filter(role::Column::IsDefault.eq(true))
        .all(db)
        .await?;
    for row in current {
        let mut active: role::ActiveModel = row.into();
        active.is_default = Set(false);
        active.update(db).await?;
    }
    Ok(())
}

async fn unset_staff<C: ConnectionTrait>(db: &C) -> Result<(), AppError> {
    let current = role::Entity::find()
        .filter(role::Column::IsStaff.eq(true))
        .all(db)
        .await?;
    for row in current {
        let mut active: role::ActiveModel = row.into();
        active.is_staff = Set(false);
        active.update(db).await?;
    }
    Ok(())
}

fn normalize_staff_flags(
    discord_role_id: &Option<String>,
    is_default: bool,
    is_staff: bool,
    grants_staff: bool,
) -> Result<(bool, bool), AppError> {
    if discord_role_id.is_none() {
        if is_staff {
            return Err(AppError::Validation(
                "the generic staff role must be linked to a Discord role".to_string(),
            ));
        }
        if grants_staff {
            return Err(AppError::Validation(
                "a staff-eligible role must be linked to a Discord role".to_string(),
            ));
        }
        return Ok((false, false));
    }
    if is_staff && is_default {
        return Err(AppError::Validation(
            "the generic staff role cannot also be the default fallback".to_string(),
        ));
    }
    Ok((is_staff, grants_staff))
}

fn map_role_write_err(err: sea_orm::DbErr) -> AppError {
    let text = err.to_string();
    if text.to_ascii_lowercase().contains("unique") {
        AppError::Conflict("role name or Discord link already exists".to_string())
    } else {
        AppError::Database(err)
    }
}

async fn role_grants(
    db: &DatabaseConnection,
    role_id: &str,
    perm: Permission,
) -> Result<bool, AppError> {
    let row = role_permission::Entity::find()
        .filter(role_permission::Column::RoleId.eq(role_id))
        .filter(role_permission::Column::Permission.eq(perm.as_str()))
        .one(db)
        .await?;
    Ok(row.is_some())
}

async fn other_role_grants(
    db: &DatabaseConnection,
    except_role_id: &str,
    perm: Permission,
) -> Result<bool, AppError> {
    let rows = role_permission::Entity::find()
        .filter(role_permission::Column::Permission.eq(perm.as_str()))
        .all(db)
        .await?;
    Ok(rows.iter().any(|row| row.role_id != except_role_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::{DiscordGuildMemberPayload, DiscordUserPayload, unregistered_discord_members};
    use backend_core::testkit::discord_stub::{DiscordStub, StubReply};
    use std::collections::HashSet;

    #[tokio::test]
    async fn discord_roles_listing_drops_managed_and_everyone_roles() {
        let stub = DiscordStub::start(|_| {
            StubReply::json(
                200,
                r#"[
                    {"id":"g-admin-1","name":"@everyone","position":0,"managed":false},
                    {"id":"r-officer","name":"Officer","position":5,"managed":false},
                    {"id":"r-bot","name":"Bot role","position":4,"managed":true}
                ]"#,
            )
        })
        .await;
        let mut cfg = Config::for_tests();
        cfg.discord_api_base = stub.base_url.clone();
        cfg.discord_bot_token = Some("bot-token".to_owned());

        let roles = AdminService::discord_roles(&cfg, "g-admin-1")
            .await
            .expect("roles");

        let ids: Vec<&str> = roles.iter().map(|role| role.id.as_str()).collect();
        assert_eq!(ids, vec!["r-officer"]);
        assert_eq!(
            stub.requests()[0].authorization.as_deref(),
            Some("Bot bot-token")
        );
    }

    #[tokio::test]
    async fn discord_member_lookup_maps_an_absent_member_to_a_validation_error() {
        let stub = DiscordStub::start(|_| {
            StubReply::json(404, r#"{"message":"Unknown Member","code":10007}"#)
        })
        .await;
        let mut cfg = Config::for_tests();
        cfg.discord_api_base = stub.base_url.clone();
        cfg.discord_bot_token = Some("bot-token".to_owned());

        let Err(error) = AdminService::discord_member(&cfg, "g-admin-2", "99").await else {
            panic!("a 10007 answer is an absent member");
        };

        assert!(
            matches!(error, AppError::Validation(message) if message.contains("not in the Discord guild"))
        );
    }

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    #[test]
    fn classify_discord_channel_keeps_picker_kinds() {
        assert_eq!(classify_discord_channel(0), Some("text"));
        assert_eq!(classify_discord_channel(5), Some("text"));
        assert_eq!(classify_discord_channel(2), Some("voice"));
        assert_eq!(classify_discord_channel(13), Some("voice"));
        assert_eq!(classify_discord_channel(4), Some("category"));
        assert_eq!(classify_discord_channel(15), Some("forum"));
        assert_eq!(classify_discord_channel(16), Some("forum"));
        assert_eq!(classify_discord_channel(11), None);
    }

    #[test]
    fn parse_discord_role_id_rejects_junk() {
        assert!(parse_discord_role_id(Some("not-a-snowflake")).is_err());
        assert!(parse_discord_role_id(Some("123")).is_err());
        assert_eq!(
            parse_discord_role_id(Some("123456789012345678")).unwrap(),
            Some("123456789012345678".into())
        );
        assert_eq!(parse_discord_role_id(Some("  ")).unwrap(), None);
        assert_eq!(parse_discord_role_id(Some("")).unwrap(), None);
    }

    fn hub(trigger: &str, category: &str, name: &str) -> VoiceHubView {
        VoiceHubView {
            trigger_channel_id: trigger.into(),
            category_id: category.into(),
            name_template: name.into(),
        }
    }

    #[tokio::test]
    async fn guild_settings_round_trip_voice_hubs() {
        let db = seed_db().await;
        assert!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load defaults")
                .discord_voice_hubs
                .is_empty()
        );

        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_voice_hubs: Some(vec![
                    hub(" 111111111111111111 ", "222222222222222222", "  "),
                    hub("333333333333333333", "444444444444444444", "🔒 {user}"),
                ]),
                ..Default::default()
            },
        )
        .await
        .expect("save hubs");
        let expected = vec![
            hub("111111111111111111", "222222222222222222", "{user}"),
            hub("333333333333333333", "444444444444444444", "🔒 {user}"),
        ];
        assert_eq!(saved.discord_voice_hubs, expected);
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load hubs")
                .discord_voice_hubs,
            expected
        );

        // Omitting the field leaves the hubs alone.
        let untouched = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_event_voice_category_id: Some(String::new()),
                ..Default::default()
            },
        )
        .await
        .expect("unrelated save");
        assert_eq!(untouched.discord_voice_hubs, expected);

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_voice_hubs: Some(Vec::new()),
                ..Default::default()
            },
        )
        .await
        .expect("clear hubs");
        assert!(cleared.discord_voice_hubs.is_empty());
    }

    #[test]
    fn normalize_voice_hubs_rejects_bad_lists() {
        let category = "222222222222222222";
        for hubs in [
            vec![hub("", category, "")],
            vec![hub("not-a-channel", category, "")],
            vec![hub("111111111111111111", "", "")],
            vec![hub(category, category, "")],
            vec![
                hub("111111111111111111", category, ""),
                hub("111111111111111111", "333333333333333333", ""),
            ],
            vec![hub("111111111111111111", category, &"x".repeat(101))],
            (0..11)
                .map(|index| hub(&format!("1111111111111111{index:02}"), category, ""))
                .collect(),
        ] {
            assert!(
                matches!(normalize_voice_hubs(&hubs), Err(AppError::Validation(_))),
                "{hubs:?} must be rejected"
            );
        }
    }

    #[tokio::test]
    async fn guild_settings_round_trip_event_voice_category_id() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_event_voice_category_id: Some(" 123456789012345678 ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save category");
        assert_eq!(
            saved.discord_event_voice_category_id.as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load category")
                .discord_event_voice_category_id
                .as_deref(),
            Some("123456789012345678")
        );

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_event_voice_category_id: Some("   ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("clear category");
        assert_eq!(cleared.discord_event_voice_category_id, None);

        let error = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_event_voice_category_id: Some("invalid-category".into()),
                ..Default::default()
            },
        )
        .await
        .expect_err("invalid snowflake must be rejected");
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn guild_settings_round_trip_community_settings() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_community_role_id: Some(" 111111111111111111 ".into()),
                discord_community_events_channel_id: Some("222222222222222222".into()),
                discord_community_voice_category_id: Some("333333333333333333".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save community settings");
        assert_eq!(
            saved.discord_community_role_id.as_deref(),
            Some("111111111111111111")
        );
        assert_eq!(
            saved.discord_community_events_channel_id.as_deref(),
            Some("222222222222222222")
        );
        assert_eq!(
            saved.discord_community_voice_category_id.as_deref(),
            Some("333333333333333333")
        );

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_community_role_id: Some(String::new()),
                ..Default::default()
            },
        )
        .await
        .expect("clear community role");
        assert_eq!(cleared.discord_community_role_id, None);
        assert_eq!(
            cleared.discord_community_events_channel_id.as_deref(),
            Some("222222222222222222"),
            "omitted fields stay unchanged"
        );

        for invalid in [
            UpdateGuildSettingsRequest {
                discord_community_role_id: Some("homie".into()),
                ..Default::default()
            },
            UpdateGuildSettingsRequest {
                discord_community_events_channel_id: Some("123".into()),
                ..Default::default()
            },
            UpdateGuildSettingsRequest {
                discord_community_voice_category_id: Some("not-a-category".into()),
                ..Default::default()
            },
        ] {
            let error = AdminService::update_guild_settings(&db, 1, &invalid)
                .await
                .expect_err("invalid snowflake must be rejected");
            assert!(matches!(error, AppError::Validation(_)));
        }
    }

    #[tokio::test]
    async fn guild_settings_round_trip_flash_mass_channel_id() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_flash_mass_channel_id: Some(" 123456789012345678 ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save flash mass channel");
        assert_eq!(
            saved.discord_flash_mass_channel_id.as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load flash mass channel")
                .discord_flash_mass_channel_id
                .as_deref(),
            Some("123456789012345678")
        );

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_flash_mass_channel_id: Some("   ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("clear flash mass channel");
        assert_eq!(cleared.discord_flash_mass_channel_id, None);
    }

    #[tokio::test]
    async fn guild_settings_round_trip_event_timezone() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_event_timezone: Some(" Europe/Rome ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save timezone");
        assert_eq!(saved.discord_event_timezone, "Europe/Rome");
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load timezone")
                .discord_event_timezone,
            "Europe/Rome"
        );

        let error = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_event_timezone: Some("   ".into()),
                ..Default::default()
            },
        )
        .await
        .expect_err("empty timezone must be rejected");
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn guild_settings_server_language_defaults_to_auto_and_round_trips() {
        let db = seed_db().await;
        let initial = AdminService::get_guild_settings(&db).await.expect("load");
        assert_eq!(initial.discord_locale, "auto");

        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_locale: Some("it".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save locale");
        assert_eq!(saved.discord_locale, "it");

        let error = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_locale: Some("fr".into()),
                ..Default::default()
            },
        )
        .await
        .expect_err("an unsupported locale must be rejected");
        assert!(matches!(error, AppError::Validation(_)));
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("reload")
                .discord_locale,
            "it"
        );
    }

    #[tokio::test]
    async fn guild_settings_application_status_role_is_optional() {
        let db = seed_db().await;
        let initial = AdminService::get_guild_settings(&db).await.expect("load");
        assert_eq!(initial.discord_applications_status_role_id, None);

        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_applications_status_role_id: Some("123456789012345678".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save role");
        assert_eq!(
            saved.discord_applications_status_role_id.as_deref(),
            Some("123456789012345678")
        );

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_applications_status_role_id: Some(String::new()),
                ..Default::default()
            },
        )
        .await
        .expect("clear role");
        assert_eq!(cleared.discord_applications_status_role_id, None);

        let error = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_applications_status_role_id: Some("everyone".into()),
                ..Default::default()
            },
        )
        .await
        .expect_err("a non-snowflake must be rejected");
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn guild_settings_round_trip_discord_auto_role_id() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_auto_role_id: Some(" 123456789012345678 ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save auto role");
        assert_eq!(
            saved.discord_auto_role_id.as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load auto role")
                .discord_auto_role_id
                .as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(
            AdminService::get_autorole_settings(&db)
                .await
                .expect("autorole view")
                .discord_auto_role_id
                .as_deref(),
            Some("123456789012345678")
        );

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_auto_role_id: Some("   ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("clear auto role");
        assert_eq!(cleared.discord_auto_role_id, None);

        let error = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_auto_role_id: Some("invalid-role".into()),
                ..Default::default()
            },
        )
        .await
        .expect_err("invalid snowflake must be rejected");
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn guild_settings_round_trip_discord_alliance_role_id() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_alliance_role_id: Some(" 123456789012345678 ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save alliance role");
        assert_eq!(
            saved.discord_alliance_role_id.as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(
            AdminService::get_guild_settings(&db)
                .await
                .expect("load alliance role")
                .discord_alliance_role_id
                .as_deref(),
            Some("123456789012345678")
        );

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_alliance_role_id: Some("   ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("clear alliance role");
        assert_eq!(cleared.discord_alliance_role_id, None);
    }

    #[tokio::test]
    async fn guild_settings_includes_default_role_discord_id() {
        let db = seed_db().await;
        let matrix = AdminService::permission_matrix(&db).await.expect("matrix");
        let default = matrix
            .roles
            .iter()
            .find(|role| role.is_default)
            .expect("seeded default role");
        AdminService::update_role(
            &db,
            1,
            &default.role_id,
            &UpdateRoleRequest {
                name: None,
                priority: None,
                discord_role_id: Some("123456789012345679".into()),
                is_default: None,
                is_staff: None,
                grants_staff: None,
            },
        )
        .await
        .expect("link default role");

        let settings = AdminService::get_guild_settings(&db)
            .await
            .expect("load settings");
        assert_eq!(
            settings.default_role_discord_id.as_deref(),
            Some("123456789012345679")
        );
        assert_eq!(
            AdminService::get_autorole_settings(&db)
                .await
                .expect("autorole view")
                .default_role_discord_id
                .as_deref(),
            Some("123456789012345679")
        );
    }

    #[tokio::test]
    async fn guild_settings_round_trip_application_configuration() {
        let db = seed_db().await;
        let saved = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_applications_channel_id: Some(" 123456789012345678 ".into()),
                discord_applications_category_id: Some("123456789012345679".into()),
                discord_applications_archive_category_id: Some("123456789012345680".into()),
                discord_applications_manage_role_id: Some("123456789012345681".into()),
                discord_applications_status_channel_id: Some("123456789012345682".into()),
                discord_applications_open: Some(true),
                discord_applications_panel_title: Some(" Recruitment ".into()),
                discord_applications_panel_message: Some(" Click to apply ".into()),
                discord_applications_manage_title: Some(" Manage ".into()),
                discord_applications_manage_message: Some(" Choose an action ".into()),
                discord_applications_closed_message: Some(" Closed ".into()),
                discord_applications_no_permission_message: Some(" Denied ".into()),
                discord_applications_already_open_message: Some(" Already open ".into()),
                discord_applications_accept_message: Some(" Accepted ".into()),
                discord_applications_decline_message: Some(" Declined ".into()),
                discord_applications_error_message: Some(" Error ".into()),
                discord_applications_result_message: Some(" Result ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("save application settings");

        assert_eq!(
            saved.discord_applications_channel_id.as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(
            saved.discord_applications_category_id.as_deref(),
            Some("123456789012345679")
        );
        assert_eq!(
            saved.discord_applications_archive_category_id.as_deref(),
            Some("123456789012345680")
        );
        assert_eq!(
            saved.discord_applications_manage_role_id.as_deref(),
            Some("123456789012345681")
        );
        assert_eq!(
            saved.discord_applications_status_channel_id.as_deref(),
            Some("123456789012345682")
        );
        assert!(saved.discord_applications_open);
        assert_eq!(saved.discord_applications_panel_title, "Recruitment");
        assert_eq!(saved.discord_applications_panel_message, "Click to apply");
        assert_eq!(saved.discord_applications_manage_title, "Manage");
        assert_eq!(
            saved.discord_applications_manage_message,
            "Choose an action"
        );
        assert_eq!(saved.discord_applications_closed_message, "Closed");
        assert_eq!(saved.discord_applications_no_permission_message, "Denied");
        assert_eq!(
            saved.discord_applications_already_open_message,
            "Already open"
        );
        assert_eq!(saved.discord_applications_accept_message, "Accepted");
        assert_eq!(saved.discord_applications_decline_message, "Declined");
        assert_eq!(saved.discord_applications_error_message, "Error");
        assert_eq!(saved.discord_applications_result_message, "Result");

        let cleared = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_applications_archive_category_id: Some("   ".into()),
                ..Default::default()
            },
        )
        .await
        .expect("clear archive category");
        assert_eq!(cleared.discord_applications_archive_category_id, None);

        let invalid = AdminService::update_guild_settings(
            &db,
            1,
            &UpdateGuildSettingsRequest {
                discord_applications_channel_id: Some("not-a-snowflake".into()),
                ..Default::default()
            },
        )
        .await
        .expect_err("invalid application channel must be rejected");
        assert!(matches!(invalid, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn create_role_links_discord_snowflake() {
        let db = seed_db().await;
        let matrix = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Raid Lead".into(),
                priority: 70,
                discord_role_id: Some("123456789012345678".into()),
                is_default: false,
                is_staff: false,
                grants_staff: false,
            },
        )
        .await
        .expect("create");
        let created = matrix
            .roles
            .iter()
            .find(|r| r.role_name == "Raid Lead")
            .expect("created role in matrix");
        assert_eq!(
            created.discord_role_id.as_deref(),
            Some("123456789012345678")
        );
        assert!(!created.is_default);
        assert!(created.permissions.is_empty());
        // Internal id is not the snowflake.
        assert_ne!(created.role_id, "123456789012345678");
    }

    #[tokio::test]
    async fn create_role_rejects_duplicate_discord_link() {
        let db = seed_db().await;
        let snowflake = "123456789012345678";
        AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "One".into(),
                priority: 1,
                discord_role_id: Some(snowflake.into()),
                is_default: false,
                is_staff: false,
                grants_staff: false,
            },
        )
        .await
        .expect("first");
        let err = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Two".into(),
                priority: 2,
                discord_role_id: Some(snowflake.into()),
                is_default: false,
                is_staff: false,
                grants_staff: false,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
    }

    #[tokio::test]
    async fn cannot_delete_default_role() {
        let db = seed_db().await;
        let matrix = AdminService::permission_matrix(&db).await.expect("matrix");
        let default = matrix
            .roles
            .iter()
            .find(|r| r.is_default)
            .expect("seeded User is default");
        let err = AdminService::delete_role(&db, 1, &default.role_id, false)
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(msg) if msg.contains("default")));
    }

    #[tokio::test]
    async fn unlink_clears_discord_role_id() {
        let db = seed_db().await;
        let created = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Temp".into(),
                priority: 5,
                discord_role_id: Some("123456789012345678".into()),
                is_default: false,
                is_staff: false,
                grants_staff: false,
            },
        )
        .await
        .expect("create");
        let id = created
            .roles
            .iter()
            .find(|r| r.role_name == "Temp")
            .unwrap()
            .role_id
            .clone();
        let updated = AdminService::update_role(
            &db,
            1,
            &id,
            &UpdateRoleRequest {
                name: None,
                priority: None,
                discord_role_id: Some(String::new()),
                is_default: None,
                is_staff: None,
                grants_staff: None,
            },
        )
        .await
        .expect("unlink");
        let temp = updated.roles.iter().find(|r| r.role_id == id).unwrap();
        assert_eq!(temp.discord_role_id, None);
        assert!(!temp.is_staff);
        assert!(!temp.grants_staff);
    }

    #[tokio::test]
    async fn create_role_marks_unique_staff_and_grants_staff() {
        let db = seed_db().await;
        let first = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Staff".into(),
                priority: 40,
                discord_role_id: Some("123456789012345678".into()),
                is_default: false,
                is_staff: true,
                grants_staff: false,
            },
        )
        .await
        .expect("create staff");
        let staff = first
            .roles
            .iter()
            .find(|role| role.role_name == "Staff")
            .expect("staff role");
        assert!(staff.is_staff);
        assert!(!staff.grants_staff);

        let second = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Officer".into(),
                priority: 50,
                discord_role_id: Some("123456789012345679".into()),
                is_default: false,
                is_staff: true,
                grants_staff: true,
            },
        )
        .await
        .expect("move staff flag");
        let staff = second
            .roles
            .iter()
            .find(|role| role.role_name == "Staff")
            .expect("previous staff");
        let officer = second
            .roles
            .iter()
            .find(|role| role.role_name == "Officer")
            .expect("officer");
        assert!(!staff.is_staff);
        assert!(officer.is_staff);
        assert!(officer.grants_staff);
    }

    #[tokio::test]
    async fn staff_flags_require_a_discord_link() {
        let db = seed_db().await;
        let err = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Staff".into(),
                priority: 40,
                discord_role_id: None,
                is_default: false,
                is_staff: true,
                grants_staff: false,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(msg) if msg.contains("staff")));

        let err = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Officer".into(),
                priority: 50,
                discord_role_id: None,
                is_default: false,
                is_staff: false,
                grants_staff: true,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(msg) if msg.contains("staff-eligible")));
    }

    #[tokio::test]
    async fn staff_role_cannot_also_be_default() {
        let db = seed_db().await;
        let err = AdminService::create_role(
            &db,
            1,
            &CreateRoleRequest {
                name: "Staff".into(),
                priority: 40,
                discord_role_id: Some("123456789012345678".into()),
                is_default: true,
                is_staff: true,
                grants_staff: false,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(msg) if msg.contains("default")));
    }

    #[test]
    fn brand_colour_accepts_both_hex_shapes_and_canonicalises_them() {
        assert_eq!(
            normalize_hex_color("#DC2626", "primary").unwrap(),
            Some("#dc2626".to_owned())
        );
        assert_eq!(
            normalize_hex_color("  abc ", "primary").unwrap(),
            Some("#aabbcc".to_owned())
        );
        assert_eq!(normalize_hex_color("", "primary").unwrap(), None);
    }

    /// The stored value is interpolated into a CSS custom property in every
    /// member's browser, so nothing but a hex triplet may ever be persisted.
    #[test]
    fn brand_colour_rejects_anything_that_is_not_a_hex_triplet() {
        for value in [
            "red",
            "var(--color-error)",
            "#dc2626; background: url(https://evil)",
            "rgb(1,2,3)",
            "#12345",
        ] {
            assert!(
                normalize_hex_color(value, "primary").is_err(),
                "{value} should have been rejected"
            );
        }
    }

    fn guild_member(
        id: &str,
        username: &str,
        nick: Option<&str>,
        bot: bool,
    ) -> DiscordGuildMemberPayload {
        DiscordGuildMemberPayload {
            user: Some(DiscordUserPayload {
                id: id.to_owned(),
                username: username.to_owned(),
                global_name: None,
                avatar: None,
                bot,
            }),
            nick: nick.map(str::to_owned),
            roles: vec![],
        }
    }

    #[test]
    fn unregistered_members_skip_bots_and_existing_users() {
        let registered = HashSet::from(["111".to_string()]);
        let members = vec![
            guild_member("111", "already", None, false),
            guild_member("222", "botty", None, true),
            guild_member("333", "nelly", Some("Nelly"), false),
            guild_member("444", "kay", None, false),
        ];
        let views = unregistered_discord_members(members, &registered, Some("nel"));
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].id, "333");
        assert_eq!(views[0].display_name, "Nelly");
    }
}
