use super::discord::{
    AuditFacts, Person, TransactionFacts, WithdrawReview, audit_line, details_amount,
    transaction_line, withdraw_review_card,
};
use crate::admin::service::AdminService;
use crate::discord_ui::{PostContext, decimal_from_json};
use backend_core::config::Config;
use backend_core::errors::AppError;
use backend_core::pagination::{PaginatedData, PaginationParams, SortOrder, resolve_sort_key};
use backend_entities::audit::{self as entities, ActiveModel};
use reqwest::Client;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait,
    PaginatorTrait, QueryFilter, QueryOrder, Set,
};

pub struct AuditService;

/// A configured channel id, `None` when unset or blank.
fn channel(id: Option<&String>) -> Option<String> {
    id.map(|id| id.trim().to_owned()).filter(|id| !id.is_empty())
}

/// The member a site user id names, for a message. Unknown ids still read as `#id`.
async fn load_person(db: &DatabaseConnection, user_id: i64) -> Person {
    match backend_entities::users::Entity::find_by_id(user_id).one(db).await {
        Ok(Some(user)) => Person {
            discord_id: user.discord_id,
            username: user.username,
        },
        _ => Person {
            discord_id: None,
            username: format!("#{user_id}"),
        },
    }
}

/// The member an audited action is about: the explicit target in the details, the giveaway
/// winner, the recipient of a transaction, or the user row itself.
fn target_user_id(
    entity_type: Option<&str>,
    entity_id: Option<i64>,
    details: Option<&serde_json::Value>,
    transaction: Option<&backend_entities::bank::Model>,
) -> Option<i64> {
    let from_details = |key: &str| {
        details
            .and_then(|details| details.get(key))
            .and_then(serde_json::Value::as_i64)
    };
    from_details("target_user_id")
        .or_else(|| from_details("winner_user_id"))
        .or_else(|| transaction.map(|transaction| transaction.to_user_id))
        .or_else(|| from_details("to_user_id"))
        .or_else(|| (entity_type == Some("USER")).then_some(entity_id).flatten())
}

/// Title of the event behind a split, best-effort.
async fn split_event_title(db: &DatabaseConnection, split_id: i64) -> Option<String> {
    let split = backend_entities::splits::split::Entity::find_by_id(split_id)
        .one(db)
        .await
        .ok()??;
    let event = backend_entities::events::event::Entity::find_by_id(split.event_id?)
        .one(db)
        .await
        .ok()??;
    Some(event.title).filter(|title| !title.trim().is_empty())
}

/// Filters for `GET /api/audit`.
#[derive(Debug, Clone, Default)]
pub struct AuditListFilters {
    pub action: Option<String>,
    pub entity_type: Option<String>,
    pub entity_id: Option<i64>,
    pub user_id: Option<i64>,
    pub search: Option<String>,
    pub sort: Option<String>,
    pub order: Option<String>,
}

impl AuditService {
    /// Lists audit rows with pagination, exact filters, optional action search, and sort.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Validation` for an unknown `sort` column or `AppError::Database` if the
    /// query fails.
    pub async fn list(
        db: &DatabaseConnection,
        pagination: &PaginationParams,
        filters: &AuditListFilters,
    ) -> Result<PaginatedData<entities::Model>, AppError> {
        let mut query = entities::Entity::find();

        if let Some(action) = filters
            .action
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            query = query.filter(entities::Column::Action.eq(action));
        }
        if let Some(entity_type) = filters
            .entity_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            query = query.filter(entities::Column::EntityType.eq(entity_type));
        }
        if let Some(entity_id) = filters.entity_id {
            query = query.filter(entities::Column::EntityId.eq(entity_id));
        }
        if let Some(user_id) = filters.user_id {
            query = query.filter(entities::Column::UserId.eq(user_id));
        }
        if let Some(search) = filters
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pattern = format!("%{}%", search.to_lowercase());
            query = query.filter(
                sea_orm::sea_query::Expr::expr(sea_orm::sea_query::Func::lower(
                    sea_orm::sea_query::Expr::col(entities::Column::Action),
                ))
                .like(pattern),
            );
        }

        let sort_column = resolve_sort_key(
            filters.sort.as_deref(),
            &[
                ("created_at", entities::Column::CreatedAt),
                ("action", entities::Column::Action),
                ("entity_type", entities::Column::EntityType),
                ("user_id", entities::Column::UserId),
            ],
            entities::Column::CreatedAt,
        )?;
        let order = SortOrder::from_query(filters.order.as_deref());
        query = match order {
            SortOrder::Asc => query
                .order_by_asc(sort_column)
                .order_by_asc(entities::Column::Id),
            SortOrder::Desc => query
                .order_by_desc(sort_column)
                .order_by_desc(entities::Column::Id),
        };

        let limit = pagination.limit();
        let page = pagination.offset_page();
        let paginator = query.paginate(db, limit);
        let total_items = paginator.num_items().await?;
        let total_pages = paginator.num_pages().await?;
        let items = paginator.fetch_page(page).await?;
        Ok(PaginatedData::new(
            items,
            total_items,
            total_pages,
            page + 1,
            limit,
        ))
    }

    /// Writes one audit row on `db`: a connection, or an open transaction so the row is rolled
    /// back together with the change it records. Never echoes to Discord; see [`Self::announce`].
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` when the insert fails.
    pub async fn record_in<C: ConnectionTrait>(
        db: &C,
        action: &str,
        entity_type: Option<&str>,
        entity_id: Option<i64>,
        user_id: Option<i64>,
        details: Option<serde_json::Value>,
    ) -> Result<entities::Model, backend_core::errors::AppError> {
        let model = ActiveModel {
            action: Set(action.to_string()),
            entity_type: Set(entity_type.map(String::from)),
            entity_id: Set(entity_id),
            split_id: Set(details
                .as_ref()
                .and_then(|value| value.get("split_id"))
                .and_then(serde_json::Value::as_i64)
                .or_else(|| {
                    (entity_type == Some("SPLIT"))
                        .then_some(entity_id)
                        .flatten()
                })),
            user_id: Set(user_id),
            details: Set(details.clone()),
            ..Default::default()
        };
        model
            .insert(db)
            .await
            .map_err(backend_core::errors::AppError::Database)
    }

    /// Records an audit row and, best-effort, echoes it to the configured Discord channels.
    ///
    /// # Errors
    ///
    /// Returns `AppError::Database` when the insert fails; a failed echo is only logged.
    pub async fn log(
        db: &DatabaseConnection,
        action: &str,
        entity_type: Option<&str>,
        entity_id: Option<i64>,
        user_id: Option<i64>,
        details: Option<serde_json::Value>,
    ) -> Result<entities::Model, backend_core::errors::AppError> {
        let inserted =
            Self::record_in(db, action, entity_type, entity_id, user_id, details.clone()).await?;
        Self::announce(
            db,
            &inserted,
            action,
            entity_type,
            entity_id,
            user_id,
            details,
        )
        .await;
        Ok(inserted)
    }

    /// Best-effort Discord echo of an audit row that was already written. Call it after the
    /// surrounding transaction committed, so a Discord failure never affects the change.
    ///
    /// The audit-log channel gets a readable line ([`super::discord::audit_line`]); for a
    /// `TRANSACTION` row the transaction channel gets the movement line, or the review card with
    /// the bot's Approve and Reject buttons for a new withdrawal request.
    #[allow(clippy::too_many_lines)]
    pub async fn announce(
        db: &DatabaseConnection,
        inserted: &entities::Model,
        action: &str,
        entity_type: Option<&str>,
        entity_id: Option<i64>,
        user_id: Option<i64>,
        details: Option<serde_json::Value>,
    ) {
        // Discord notifications are best-effort: a missing/misconfigured environment (e.g. unit
        // tests) must never abort the audit row write or the surrounding request. The bot token
        // itself is still a deployment secret (an env var, not something an admin edits), but the
        // channel IDs now live in `guild_settings` — moved off env vars so they are editable from
        // the admin UI without a redeploy.
        let cfg = match Config::try_from_env() {
            Ok(cfg) => cfg,
            Err(e) => {
                tracing::warn!("Skipping Discord notifications, config unavailable: {e}");
                return;
            }
        };
        let Some(token) = cfg
            .discord_bot_token
            .clone()
            .filter(|token| !token.trim().is_empty())
        else {
            return;
        };
        let Ok(settings) = AdminService::get_guild_settings(db).await else {
            return;
        };
        let audit_channel = channel(settings.discord_audit_log_channel_id.as_ref());
        let transaction_channel = channel(settings.discord_transaction_spam_channel_id.as_ref())
            .filter(|_| entity_type == Some("TRANSACTION"));
        if audit_channel.is_none() && transaction_channel.is_none() {
            return;
        }

        let post = PostContext::resolve(db, &cfg, &settings.discord_locale).await;
        let at = inserted.created_at.with_timezone(&chrono::Utc);
        let details = details.as_ref();
        let transaction = match (entity_type, entity_id) {
            (Some("TRANSACTION"), Some(id)) => backend_entities::bank::Entity::find_by_id(id)
                .one(db)
                .await
                .ok()
                .flatten(),
            _ => None,
        };
        let actor = match user_id {
            Some(id) => Some(load_person(db, id).await),
            None => None,
        };
        let target = match target_user_id(entity_type, entity_id, details, transaction.as_ref()) {
            Some(id) => Some(load_person(db, id).await),
            None => None,
        };
        // The ledger row holds the current amount; a deleted row only survives in the details.
        let amount = transaction
            .as_ref()
            .map(|transaction| transaction.amount)
            .or_else(|| details_amount(details));

        if let Some(channel_id) = audit_channel {
            let facts = AuditFacts {
                action,
                entity_type,
                entity_id,
                actor: actor.clone(),
                target: target.clone(),
                amount,
                details,
                at,
            };
            Self::send_discord_payload(&channel_id, &token, audit_line(&facts, post.locale)).await;
        }

        let (Some(channel_id), Some(transaction_id)) = (transaction_channel, entity_id) else {
            return;
        };
        let payload = if action == "WITHDRAW_REQUESTED" {
            let review = WithdrawReview {
                transaction_id,
                member: target,
                member_user_id: transaction.as_ref().map(|transaction| transaction.to_user_id),
                amount,
                balance: details
                    .and_then(|details| details.get("balance"))
                    .and_then(decimal_from_json),
            };
            withdraw_review_card(&review, &post)
        } else {
            let split_id = transaction
                .as_ref()
                .and_then(|transaction| transaction.split_id)
                .or_else(|| {
                    details
                        .and_then(|details| details.get("split_id"))
                        .and_then(serde_json::Value::as_i64)
                });
            let event_title = match split_id {
                Some(split_id) => split_event_title(db, split_id).await,
                None => None,
            };
            let kind = transaction
                .as_ref()
                .map(|transaction| transaction.r#type.clone())
                .or_else(|| {
                    details
                        .and_then(|details| details.get("type"))
                        .and_then(serde_json::Value::as_str)
                        .map(ToOwned::to_owned)
                });
            let facts = TransactionFacts {
                transaction_id,
                action,
                amount,
                member: target,
                actor,
                kind: kind.as_deref(),
                split_id,
                event_title,
                at,
            };
            transaction_line(&facts, post.locale)
        };
        Self::send_discord_payload(&channel_id, &token, payload).await;
    }

    /// Sends a payload to a Discord channel via the bot REST API, retrying on rate limits.
    ///
    /// Best-effort: failures are logged, never propagated, so audit trails and event
    /// announcements never fail because Discord is unreachable.
    pub async fn send_discord_payload(
        channel_id: &str,
        token: &str,
        payload: serde_json::Value,
    ) -> Option<serde_json::Value> {
        let client = Client::new();
        let url = format!("https://discord.com/api/v10/channels/{channel_id}/messages");

        let current_payload = payload.clone();
        for _attempt in 1..=3 {
            let resp = client
                .post(&url)
                .header("Authorization", format!("Bot {token}"))
                .json(&current_payload)
                .send()
                .await;

            match resp {
                Ok(res) if res.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => {
                    if let Ok(json) = res.json::<serde_json::Value>().await
                        && let Some(retry_after) =
                            json.get("retry_after").and_then(sea_orm::JsonValue::as_f64)
                    {
                        tracing::warn!(
                            "Discord rate limited. Retrying after {} seconds...",
                            retry_after
                        );
                        tokio::time::sleep(std::time::Duration::from_secs_f64(retry_after)).await;
                        continue;
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
                Ok(res) if !res.status().is_success() => {
                    let status = res.status();
                    let text = res.text().await.unwrap_or_default();
                    tracing::warn!(
                        "Failed to send Discord message. Status: {}, Body: {}",
                        status,
                        text
                    );
                    return None;
                }
                Err(e) => {
                    tracing::warn!("Error sending Discord message: {}", e);
                    return None;
                }
                Ok(res) => match res.json::<serde_json::Value>().await {
                    Ok(json) => return Some(json),
                    Err(e) => {
                        tracing::warn!("Discord message sent but response parsing failed: {}", e);
                        return None;
                    }
                },
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn seed_db() -> DatabaseConnection {
        backend_migration::testkit::migrated_sqlite().await
    }

    #[test]
    fn the_target_comes_from_the_details_then_the_ledger_then_the_user_row() {
        let details = serde_json::json!({ "target_user_id": 7, "to_user_id": 9 });
        assert_eq!(
            target_user_id(Some("TRANSACTION"), Some(1), Some(&details), None),
            Some(7)
        );
        let winner = serde_json::json!({ "winner_user_id": 4 });
        assert_eq!(target_user_id(Some("GIVEAWAY"), Some(1), Some(&winner), None), Some(4));
        assert_eq!(target_user_id(Some("USER"), Some(12), None, None), Some(12));
        assert_eq!(target_user_id(Some("EVENT"), Some(12), None, None), None);
    }

    #[tokio::test]
    async fn log_stores_long_multibyte_details_intact() {
        let db = seed_db().await;
        let reason = format!("{}\u{1F525}", "\u{e8}".repeat(600));
        let details = serde_json::json!({ "reason": reason });
        let stored = AuditService::log(&db, "WARN_ISSUE", None, None, None, Some(details.clone()))
            .await
            .expect("log must not panic or fail on multibyte details");
        assert_eq!(stored.details, Some(details));
    }

    async fn insert_log(db: &DatabaseConnection, action: &str, entity_type: Option<&str>) {
        ActiveModel {
            action: Set(action.to_string()),
            entity_type: Set(entity_type.map(str::to_string)),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("insert audit log");
    }

    #[tokio::test]
    async fn list_sorts_by_created_at_and_filters_action() {
        let db = seed_db().await;
        insert_log(&db, "WARN_ISSUE", Some("USER_WARN")).await;
        insert_log(&db, "WARN_REVOKE", Some("USER_WARN")).await;
        insert_log(&db, "EVENT_CREATED", Some("EVENT")).await;

        let filtered = AuditService::list(
            &db,
            &PaginationParams {
                page: Some(1),
                limit: Some(20),
            },
            &AuditListFilters {
                action: Some("WARN_ISSUE".into()),
                ..AuditListFilters::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(filtered.total_items, 1);
        assert_eq!(filtered.items[0].action, "WARN_ISSUE");

        let newest_first = AuditService::list(
            &db,
            &PaginationParams {
                page: Some(1),
                limit: Some(20),
            },
            &AuditListFilters {
                sort: Some("created_at".into()),
                order: Some("desc".into()),
                ..AuditListFilters::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(newest_first.items[0].action, "EVENT_CREATED");

        let oldest_first = AuditService::list(
            &db,
            &PaginationParams {
                page: Some(1),
                limit: Some(20),
            },
            &AuditListFilters {
                sort: Some("created_at".into()),
                order: Some("asc".into()),
                ..AuditListFilters::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(oldest_first.items[0].action, "WARN_ISSUE");
    }

    #[tokio::test]
    async fn list_rejects_unknown_sort_column() {
        let db = seed_db().await;
        let error = AuditService::list(
            &db,
            &PaginationParams {
                page: Some(1),
                limit: Some(20),
            },
            &AuditListFilters {
                sort: Some("fame".into()),
                ..AuditListFilters::default()
            },
        )
        .await
        .unwrap_err();
        match error {
            AppError::Validation(message) => assert!(message.contains("fame")),
            other => panic!("expected validation, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn an_audit_row_written_in_a_transaction_rolls_back_with_it() {
        use sea_orm::TransactionTrait;
        let db = seed_db().await;
        let count = |db: DatabaseConnection| async move {
            entities::Entity::find().all(&db).await.expect("list").len()
        };

        let txn = db.begin().await.expect("begin");
        AuditService::record_in(
            &txn,
            "SPLIT_ARCHIVED",
            Some("SPLIT"),
            Some(1),
            Some(1),
            None,
        )
        .await
        .expect("record");
        txn.rollback().await.expect("rollback");
        assert_eq!(count(db.clone()).await, 0);

        let txn = db.begin().await.expect("begin");
        AuditService::record_in(
            &txn,
            "SPLIT_ARCHIVED",
            Some("SPLIT"),
            Some(1),
            Some(1),
            None,
        )
        .await
        .expect("record");
        txn.commit().await.expect("commit");
        assert_eq!(count(db.clone()).await, 1);
    }
}
