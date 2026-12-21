//! Sea-ORM entity for the `guild_settings` singleton table.

use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

/// Singleton table holding the guild's Discord integration settings (admin-editable).
///
/// Every column is nullable: a deployment may not want, say, transaction-spam posting at all, and
/// leaving a channel unset is how that's expressed — the code paths that consume these already
/// treat an absent channel as "skip this notification", the same as the env vars they replace did.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq, Serialize, Deserialize)]
#[sea_orm(table_name = "guild_settings")]
pub struct Model {
    /// Always `1` (singleton guard).
    #[sea_orm(primary_key)]
    pub id: i64,
    /// Channel where the bot/poller announces new events.
    pub discord_events_channel_id: Option<String>,
    /// Channel where the bot/poller announces new battles.
    pub discord_battles_channel_id: Option<String>,
    /// Channel where call-to-arms events get their urgent announcement.
    pub discord_battles_cta_channel_id: Option<String>,
    /// Channel where the bot announces flash masses (binary, no comp).
    pub discord_flash_mass_channel_id: Option<String>,
    /// Forum where events with delivery `forum` are posted.
    pub discord_events_forum_channel_id: Option<String>,
    /// How events are published: `calendar`, `message`, or `forum`.
    pub discord_event_delivery: String,
    /// Forum tag for a scheduled event post.
    pub discord_event_scheduled_tag_id: Option<String>,
    /// Forum tag for a live event post.
    pub discord_event_live_tag_id: Option<String>,
    /// Forum tag added when the event is a Call to Arms.
    pub discord_event_cta_tag_id: Option<String>,
    /// Forum tag added when the event is a flash mass.
    pub discord_event_flash_tag_id: Option<String>,
    /// IANA timezone used to interpret guild wall-clock event times.
    pub discord_event_timezone: String,
    /// Channel that receives a copy of every audit log entry.
    pub discord_audit_log_channel_id: Option<String>,
    /// Channel that receives transaction (bank ledger) activity.
    pub discord_transaction_spam_channel_id: Option<String>,
    /// Role pinged by event announcements, reminders, and start notices.
    pub discord_event_role_id: Option<String>,
    /// Role assigned automatically to human members joining the Discord guild.
    pub discord_auto_role_id: Option<String>,
    /// Role given to alliance members on this Discord (guild or alliance tenant).
    pub discord_alliance_role_id: Option<String>,
    /// Forum Channel where the bot creates one thread per loot split.
    pub discord_splits_forum_channel_id: Option<String>,
    /// Forum tag applied to pending split posts.
    pub discord_split_pending_tag_id: Option<String>,
    /// Forum tag applied to completed split posts.
    pub discord_split_completed_tag_id: Option<String>,
    /// Forum tag applied to not-completed split posts.
    pub discord_split_not_completed_tag_id: Option<String>,
    /// Forum tag applied to lost split posts.
    pub discord_split_lost_tag_id: Option<String>,
    /// Category where the bot creates live event voice channels.
    pub discord_event_voice_category_id: Option<String>,
    /// Role that makes an event a Community event when it is pinged.
    pub discord_community_role_id: Option<String>,
    /// Channel where Community events and Community flash masses are announced.
    pub discord_community_events_channel_id: Option<String>,
    /// Category where the bot creates Community event voice channels.
    pub discord_community_voice_category_id: Option<String>,
    /// Temporary voice channel hubs: a JSON array of
    /// `{ trigger_channel_id, category_id, name_template }`. `None` means no hubs.
    pub discord_voice_hubs: Option<Json>,
    /// Channel where the application panel is published.
    pub discord_applications_channel_id: Option<String>,
    /// Category where active application channels are created.
    pub discord_applications_category_id: Option<String>,
    /// Optional archive category for resolved applications.
    pub discord_applications_archive_category_id: Option<String>,
    /// Role allowed to manage applications.
    pub discord_applications_manage_role_id: Option<String>,
    /// Optional role assigned when an application is accepted.
    pub discord_applications_accepted_role_id: Option<String>,
    /// Discord role assigned alongside the standard role when an application is accepted as a Trial.
    pub trial_role_id: Option<String>,
    /// How many days a trial lasts by default; per-trial `ends_at` can still be moved by a manager.
    pub trial_duration_days: Option<i32>,
    /// Channel where the bot posts "this trial is over" with the member's stats.
    pub discord_trials_channel_id: Option<String>,
    /// Channel where application open/closed announcements are published.
    pub discord_applications_status_channel_id: Option<String>,
    /// Role pinged by the application open/closed announcement; `None` pings `@everyone`.
    pub discord_applications_status_role_id: Option<String>,
    /// Language of public Discord messages: `it`, `en`, or `auto` (the server's preferred locale).
    pub discord_locale: String,
    /// Whether new applications are currently accepted.
    pub discord_applications_open: bool,
    /// Application panel title.
    pub discord_applications_panel_title: String,
    /// Application panel message.
    pub discord_applications_panel_message: String,
    /// Title shown when a manager opens the application actions.
    pub discord_applications_manage_title: String,
    /// Message shown when a manager opens the application actions.
    pub discord_applications_manage_message: String,
    /// Message shown when applications are closed.
    pub discord_applications_closed_message: String,
    pub discord_applications_closed_title: String,
    pub discord_applications_close_title: String,
    pub discord_applications_close_message: String,
    pub discord_applications_accept_title: String,
    pub discord_applications_decline_title: String,
    pub discord_applications_no_permission_title: String,
    pub discord_applications_already_open_title: String,
    pub discord_applications_final_title: String,
    /// Message shown when the actor lacks application permissions.
    pub discord_applications_no_permission_message: String,
    /// Message shown when the applicant already has an open application.
    pub discord_applications_already_open_message: String,
    /// Message shown after accepting an application.
    pub discord_applications_accept_message: String,
    /// Message shown after declining an application.
    pub discord_applications_decline_message: String,
    /// Message shown when application processing fails.
    pub discord_applications_error_message: String,
    /// Message shown after an application action completes.
    pub discord_applications_result_message: String,
    /// Application welcome title.
    pub discord_applications_welcome_title: String,
    /// Application welcome message.
    pub discord_applications_welcome_message: String,
    /// Announcement sent when applications open.
    pub discord_applications_status_open_message: String,
    /// Announcement sent when applications close.
    pub discord_applications_status_closed_message: String,
    /// Message ID of the published application panel, when available.
    pub discord_applications_panel_message_id: Option<String>,
    pub discord_tickets_archive_channel_id: Option<String>,
    pub discord_tickets_welcome_title: String,
    pub discord_tickets_welcome_message: String,
    pub discord_tickets_closed_title: String,
    pub discord_tickets_closed_message: String,
    /// Channel where the bot announces guild giveaways.
    pub discord_giveaways_channel_id: Option<String>,
    /// Optional role pinged on a new giveaway announcement.
    pub discord_giveaways_role_id: Option<String>,
    /// Brand colour driving actions, active states and focus, as `#rrggbb`.
    ///
    /// `None` on all three means this guild never picked colours and keeps the
    /// product defaults; clearing one is how a guild goes back to them.
    pub brand_primary_color: Option<String>,
    /// Supporting brand colour, second stop of the accent gradients.
    pub brand_secondary_color: Option<String>,
    /// Third brand colour, final stop of the accent gradients.
    pub brand_tertiary_color: Option<String>,
    /// Default fee percentage applied to new loot splits when no fee is provided.
    pub default_split_fee: Decimal,
    /// Albion market tax (percent) the seller account pays on loot sold on the market. New splits
    /// copy it; it applies only to the loot value, never to repairs or bags.
    pub market_tax_percent: Decimal,
    /// Guild fee (percent) for a split whose loot sits in a tab on a city island.
    pub city_split_fee: Decimal,
    /// Guild fee (percent) for a split whose loot sits in a tab in a hideout.
    pub hideout_split_fee: Decimal,
    /// Channel where the backend reminds staff to import the Albion bank log.
    pub discord_bank_log_channel_id: Option<String>,
    /// Comma-separated in-game names of the shared seller accounts (e.g. `WeaklingsGM`).
    pub bank_log_seller_accounts: String,
    /// UTC day (`YYYY-MM-DD`) of the last import reminder, so at most one is sent per day.
    pub bank_log_reminded_on: Option<String>,
    /// Why the last reminder could not be sent, cleared by the next successful one.
    pub bank_log_reminder_error: Option<String>,
    /// Last admin edit.
    pub updated_at: DateTimeWithTimeZone,
    /// Last admin editor.
    pub updated_by_user_id: Option<i64>,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
