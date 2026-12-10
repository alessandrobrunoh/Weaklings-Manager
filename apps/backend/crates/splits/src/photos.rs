//! Photos posted in a split's Discord forum post.
//!
//! The bot reports each image attachment posted in a split's forum post; the backend keeps only
//! the Discord references and the last signed CDN URL. Discord signs attachment URLs with an
//! expiry (`ex`), so the gallery endpoint refreshes the URLs that are about to expire through
//! Discord's `attachments/refresh-urls` before answering.

use std::collections::{HashMap, HashSet};

use axum::{
    Extension, Json, Router,
    extract::Path,
    routing::{delete, get, post},
};
use chrono::{DateTime, Duration, FixedOffset, TimeZone, Utc};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, Set,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use backend_core::config::Config;
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_entities::splits::{
    split::Entity as SplitEntity,
    split_discord_sync::{Column as SyncColumn, Entity as SyncEntity},
    split_photo::{
        ActiveModel as PhotoActiveModel, Column as PhotoColumn, Entity as PhotoEntity,
        Model as PhotoModel,
    },
};
use backend_entities::users::{Column as UserColumn, Entity as UserEntity};
use backend_identity::auth::{BotSecret, Permission, Permissions, UserContext};

/// Discord allows at most 10 attachments per message.
const MAX_ATTACHMENTS: usize = 10;
/// Discord refreshes at most 50 URLs per call.
const REFRESH_BATCH: usize = 50;
/// URLs closer than this to their expiry are refreshed before they are handed out.
const REFRESH_MARGIN_MINUTES: i64 = 30;
/// Hosts Discord serves attachments from.
const DISCORD_CDN_HOSTS: [&str; 2] = ["cdn.discordapp.com", "media.discordapp.net"];

/// One image attachment of a Discord message, as the bot reports it.
#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct SplitPhotoAttachment {
    /// Discord attachment id.
    pub id: String,
    /// Signed CDN URL of the attachment.
    pub url: String,
    /// Original file name.
    pub filename: String,
    /// MIME type reported by Discord.
    pub content_type: Option<String>,
    /// Pixel width.
    pub width: Option<i32>,
    /// Pixel height.
    pub height: Option<i32>,
    /// Size in bytes.
    pub size: Option<i64>,
}

/// The attachments of one message posted in a split's forum post.
#[derive(Debug, Deserialize, Serialize, ToSchema)]
pub struct RecordSplitPhotosRequest {
    /// The forum post (thread) the message was posted in.
    pub thread_id: String,
    /// The message id.
    pub message_id: String,
    /// Discord id of the author.
    pub author_discord_id: Option<String>,
    /// When the message was posted (RFC 3339).
    pub posted_at: String,
    /// The message's attachments; non-images are ignored.
    pub attachments: Vec<SplitPhotoAttachment>,
}

/// What the backend recorded for a message.
#[derive(Debug, Serialize, ToSchema)]
pub struct RecordSplitPhotosResult {
    /// The split whose forum post holds the thread, or `None` when the thread is not a split post.
    pub split_id: Option<i64>,
    /// How many images are now stored for the message.
    pub recorded: usize,
}

/// A photo of a split, for the gallery.
#[derive(Debug, Serialize, ToSchema)]
pub struct SplitPhoto {
    /// Photo id.
    pub id: i64,
    /// Signed CDN URL, refreshed when it was about to expire.
    pub url: String,
    /// Original file name.
    pub filename: String,
    /// Pixel width.
    pub width: Option<i32>,
    /// Pixel height.
    pub height: Option<i32>,
    /// Discord id of the member who posted it.
    pub author_discord_id: Option<String>,
    /// Username of the member who posted it, when their Discord account is linked.
    pub author_username: Option<String>,
    /// When it was posted (RFC 3339).
    pub posted_at: String,
    /// Discord message the photo belongs to.
    pub message_id: String,
    /// Discord forum post (thread) of the split.
    pub thread_id: String,
}

/// `OpenAPI` wrapper for the gallery.
#[derive(Debug, Serialize, ToSchema)]
pub struct ApiResponseSplitPhotoList {
    /// Always "success".
    #[schema(example = "success")]
    pub status: String,
    /// The photos, oldest first.
    pub data: Vec<SplitPhoto>,
}

/// `OpenAPI` wrapper for the record result.
#[derive(Debug, Serialize, ToSchema)]
pub struct ApiResponseRecordSplitPhotosResult {
    /// Always "success".
    #[schema(example = "success")]
    pub status: String,
    /// What was recorded.
    pub data: RecordSplitPhotosResult,
}

/// `OpenAPI` wrapper for the delete result.
#[derive(Debug, Serialize, ToSchema)]
pub struct ApiResponseDeletedSplitPhotos {
    /// Always "success".
    #[schema(example = "success")]
    pub status: String,
    /// How many photos were removed.
    pub data: u64,
}

pub fn router() -> Router {
    Router::new()
        .route("/discord-photos", post(record_photos))
        .route(
            "/discord-photos/messages/{message_id}",
            delete(delete_message_photos),
        )
        .route("/{id}/photos", get(list_photos))
}

/// Records the images of a message posted in a split's forum post.
#[utoipa::path(
    post,
    path = "/api/splits/discord-photos",
    tag = "splits",
    summary = "Record the photos of a split forum message (bot only)",
    description = "The bot reports the image attachments of a message posted in a split's \
        Forum post. Only Discord references are stored. A thread that is not a split post \
        answers `split_id: null`. Requires `X-Bot-Secret`.",
    request_body(content = RecordSplitPhotosRequest, description = "The message and its attachments."),
    responses(
        (status = 200, description = "Photos recorded", body = ApiResponseRecordSplitPhotosResult),
        (status = 400, description = "Invalid timestamp or attachment URL", body = ProblemDetails),
        (status = 401, description = "Missing or invalid bot secret", body = ProblemDetails)
    ),
    security(("bot_secret" = []))
)]
pub async fn record_photos(
    _bot: BotSecret,
    Extension(db): Extension<DatabaseConnection>,
    Json(body): Json<RecordSplitPhotosRequest>,
) -> Result<Json<ApiResponse<RecordSplitPhotosResult>>, AppError> {
    Ok(Json(ApiResponse::new(record(&db, body).await?)))
}

/// Removes the photos of a deleted message.
#[utoipa::path(
    delete,
    path = "/api/splits/discord-photos/messages/{message_id}",
    tag = "splits",
    summary = "Forget the photos of a deleted Discord message (bot only)",
    description = "Called when a message in a split's Forum post is deleted. Requires `X-Bot-Secret`.",
    params(("message_id" = String, Path, description = "Discord message id")),
    responses(
        (status = 200, description = "Number of photos removed", body = ApiResponseDeletedSplitPhotos),
        (status = 401, description = "Missing or invalid bot secret", body = ProblemDetails)
    ),
    security(("bot_secret" = []))
)]
pub async fn delete_message_photos(
    _bot: BotSecret,
    Extension(db): Extension<DatabaseConnection>,
    Path(message_id): Path<String>,
) -> Result<Json<ApiResponse<u64>>, AppError> {
    Ok(Json(ApiResponse::new(
        forget_message(&db, &message_id).await?,
    )))
}

/// Removes the photos of a message. Returns how many were removed.
///
/// # Errors
///
/// `500` when the database fails.
pub async fn forget_message(db: &DatabaseConnection, message_id: &str) -> Result<u64, AppError> {
    let result = PhotoEntity::delete_many()
        .filter(PhotoColumn::MessageId.eq(message_id))
        .exec(db)
        .await?;
    Ok(result.rows_affected)
}

/// The photos posted in a split's forum post.
#[utoipa::path(
    get,
    path = "/api/splits/{id}/photos",
    tag = "splits",
    summary = "Photos posted in the split's Discord post",
    description = "Images members posted in the split's Discord Forum post, oldest first. \
        URLs about to expire are refreshed through Discord first; when Discord cannot be \
        reached the stored URLs are returned.",
    security(("session_cookie" = ["splits.view"])),
    params(("id" = i64, Path, description = "The split id")),
    responses(
        (status = 200, description = "The split's photos", body = ApiResponseSplitPhotoList),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 403, description = "Missing splits.view", body = ProblemDetails),
        (status = 404, description = "Split not found", body = ProblemDetails)
    )
)]
pub async fn list_photos(
    user: UserContext,
    Extension(perms): Extension<Permissions>,
    Extension(db): Extension<DatabaseConnection>,
    Extension(cfg): Extension<Config>,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<Vec<SplitPhoto>>>, AppError> {
    user.require(&perms, Permission::SplitsView).await?;
    let photos = list(&db, id, cfg.discord_bot_token.as_deref()).await?;
    Ok(Json(ApiResponse::new(photos)))
}

/// Stores the image attachments of a message, replacing the URL of the ones already known.
///
/// # Errors
///
/// `400` for an unreadable timestamp or a URL that is not on Discord's CDN.
pub async fn record(
    db: &DatabaseConnection,
    body: RecordSplitPhotosRequest,
) -> Result<RecordSplitPhotosResult, AppError> {
    let posted_at = DateTime::parse_from_rfc3339(&body.posted_at)
        .map_err(|_| AppError::Validation("posted_at must be RFC3339".into()))?;
    let Some(sync) = SyncEntity::find()
        .filter(SyncColumn::ThreadId.eq(body.thread_id.clone()))
        .one(db)
        .await?
    else {
        return Ok(RecordSplitPhotosResult {
            split_id: None,
            recorded: 0,
        });
    };
    let split_id = sync.split_id;
    if SplitEntity::find_by_id(split_id).one(db).await?.is_none() {
        return Ok(RecordSplitPhotosResult {
            split_id: None,
            recorded: 0,
        });
    }

    let images: Vec<SplitPhotoAttachment> = body
        .attachments
        .into_iter()
        .filter(is_image)
        .take(MAX_ATTACHMENTS)
        .collect();
    for image in &images {
        if !is_discord_cdn(&image.url) {
            return Err(AppError::Validation(
                "attachment URLs must point to Discord's CDN".into(),
            ));
        }
    }

    for image in &images {
        let expires_at = url_expiry(&image.url);
        let existing = PhotoEntity::find()
            .filter(PhotoColumn::AttachmentId.eq(image.id.clone()))
            .one(db)
            .await?;
        if let Some(existing) = existing {
            let mut active: PhotoActiveModel = existing.into();
            active.url = Set(image.url.clone());
            active.url_expires_at = Set(expires_at);
            active.update(db).await?;
            continue;
        }
        PhotoActiveModel {
            split_id: Set(split_id),
            thread_id: Set(body.thread_id.clone()),
            message_id: Set(body.message_id.clone()),
            attachment_id: Set(image.id.clone()),
            author_discord_id: Set(body.author_discord_id.clone()),
            filename: Set(truncate(&image.filename, 255)),
            content_type: Set(image.content_type.as_deref().map(|c| truncate(c, 100))),
            width: Set(image.width),
            height: Set(image.height),
            size: Set(image.size),
            url: Set(image.url.clone()),
            url_expires_at: Set(expires_at),
            posted_at: Set(posted_at),
            created_at: Set(Utc::now().into()),
            ..Default::default()
        }
        .insert(db)
        .await?;
    }

    Ok(RecordSplitPhotosResult {
        split_id: Some(split_id),
        recorded: images.len(),
    })
}

/// The split's photos, oldest first, with expiring URLs refreshed when a bot token is set.
///
/// # Errors
///
/// `404` when the split does not exist.
pub async fn list(
    db: &DatabaseConnection,
    split_id: i64,
    bot_token: Option<&str>,
) -> Result<Vec<SplitPhoto>, AppError> {
    if SplitEntity::find_by_id(split_id).one(db).await?.is_none() {
        return Err(AppError::NotFound(format!("Split {split_id} not found")));
    }
    let mut rows = PhotoEntity::find()
        .filter(PhotoColumn::SplitId.eq(split_id))
        .order_by_asc(PhotoColumn::PostedAt)
        .order_by_asc(PhotoColumn::Id)
        .all(db)
        .await?;

    if let Some(token) = usable_token(bot_token) {
        let now = Utc::now();
        let stale: Vec<String> = rows
            .iter()
            .filter(|row| needs_refresh(row, now))
            .map(|row| row.url.clone())
            .collect();
        if !stale.is_empty() {
            match refresh_urls(token, &stale).await {
                Ok(refreshed) => apply_refreshed(db, &mut rows, &refreshed).await?,
                Err(error) => {
                    tracing::warn!(split_id, %error, "could not refresh split photo URLs");
                }
            }
        }
    }

    let authors: HashSet<String> = rows
        .iter()
        .filter_map(|row| row.author_discord_id.clone())
        .collect();
    let usernames: HashMap<String, String> = if authors.is_empty() {
        HashMap::new()
    } else {
        UserEntity::find()
            .filter(UserColumn::DiscordId.is_in(authors))
            .all(db)
            .await?
            .into_iter()
            .filter_map(|user| user.discord_id.map(|id| (id, user.username)))
            .collect()
    };

    Ok(rows
        .into_iter()
        .map(|row| SplitPhoto {
            author_username: row
                .author_discord_id
                .as_ref()
                .and_then(|id| usernames.get(id).cloned()),
            id: row.id,
            url: row.url,
            filename: row.filename,
            width: row.width,
            height: row.height,
            author_discord_id: row.author_discord_id,
            posted_at: row.posted_at.to_rfc3339(),
            message_id: row.message_id,
            thread_id: row.thread_id,
        })
        .collect())
}

fn is_image(attachment: &SplitPhotoAttachment) -> bool {
    attachment
        .content_type
        .as_deref()
        .is_some_and(|kind| kind.starts_with("image/"))
}

fn is_discord_cdn(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    DISCORD_CDN_HOSTS.contains(&host)
}

fn truncate(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn usable_token(token: Option<&str>) -> Option<&str> {
    token
        .map(str::trim)
        .filter(|token| !token.is_empty() && *token != "your_discord_bot_token")
}

/// The expiry Discord signs into an attachment URL: `ex` is a hex Unix timestamp.
pub fn url_expiry(url: &str) -> Option<DateTime<FixedOffset>> {
    let query = url.split_once('?')?.1;
    let hex = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("ex="))?
        .split('#')
        .next()?;
    let seconds = i64::from_str_radix(hex, 16).ok()?;
    Utc.timestamp_opt(seconds, 0)
        .single()
        .map(|time| time.fixed_offset())
}

/// A URL with no known expiry or one expiring within the margin is refreshed.
fn needs_refresh(row: &PhotoModel, now: DateTime<Utc>) -> bool {
    row.url_expires_at.is_none_or(|expires| {
        expires.with_timezone(&Utc) <= now + Duration::minutes(REFRESH_MARGIN_MINUTES)
    })
}

#[derive(Debug, Deserialize)]
struct RefreshResponse {
    refreshed_urls: Vec<RefreshedUrl>,
}

#[derive(Debug, Deserialize)]
struct RefreshedUrl {
    original: String,
    refreshed: String,
}

/// Asks Discord for fresh signed URLs, 50 at a time. Maps each original URL to its new one.
async fn refresh_urls(token: &str, urls: &[String]) -> Result<HashMap<String, String>, String> {
    let mut out = HashMap::new();
    for chunk in urls.chunks(REFRESH_BATCH) {
        let response = backend_core::http_client::shared()
            .post("https://discord.com/api/v10/attachments/refresh-urls")
            .header("Authorization", format!("Bot {token}"))
            .header("User-Agent", "WeaklingsBackend (0.0.3)")
            .json(&serde_json::json!({ "attachment_urls": chunk }))
            .send()
            .await
            .map_err(|err| err.to_string())?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!("Discord answered {status}"));
        }
        let body: RefreshResponse = response.json().await.map_err(|err| err.to_string())?;
        out.extend(
            body.refreshed_urls
                .into_iter()
                .map(|url| (url.original, url.refreshed)),
        );
    }
    Ok(out)
}

/// Stores the refreshed URLs and updates the rows in place.
async fn apply_refreshed(
    db: &DatabaseConnection,
    rows: &mut [PhotoModel],
    refreshed: &HashMap<String, String>,
) -> Result<(), AppError> {
    for row in rows.iter_mut() {
        let Some(url) = refreshed.get(&row.url) else {
            continue;
        };
        if !is_discord_cdn(url) {
            continue;
        }
        let expires_at = url_expiry(url);
        let mut active: PhotoActiveModel = row.clone().into();
        active.url = Set(url.clone());
        active.url_expires_at = Set(expires_at);
        active.update(db).await?;
        row.url.clone_from(url);
        row.url_expires_at = expires_at;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use backend_entities::splits::{
        split::ActiveModel as SplitActiveModel, split_discord_sync::ActiveModel as SyncActiveModel,
    };
    use backend_entities::users::ActiveModel as UserActiveModel;
    use sea_orm::prelude::Decimal;

    use super::*;

    const URL: &str =
        "https://cdn.discordapp.com/attachments/1/2/loot.png?ex=6760f2a0&is=675fa120&hm=abc&";

    async fn seed() -> (DatabaseConnection, i64) {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let creator = UserActiveModel {
            username: Set("creator".to_string()),
            email: Set("creator@example.com".to_string()),
            role: Set("User".to_string()),
            discord_id: Set(Some("42".to_string())),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap()
        .id;
        let split = SplitActiveModel {
            created_by: Set(creator),
            status: Set("pending".to_string()),
            estimated_market_value: Set(Decimal::ONE_HUNDRED),
            fee: Set(Decimal::ZERO),
            repair_value: Set(Decimal::ZERO),
            bags_value: Set(Decimal::ZERO),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        SyncActiveModel {
            split_id: Set(split.id),
            thread_id: Set(Some("900".to_string())),
            last_audit_id: Set(0),
            last_transaction_id: Set(0),
            created_at: Set(Utc::now().into()),
            updated_at: Set(Utc::now().into()),
            ..Default::default()
        }
        .insert(&db)
        .await
        .unwrap();
        (db, split.id)
    }

    fn attachment(id: &str, content_type: &str, url: &str) -> SplitPhotoAttachment {
        SplitPhotoAttachment {
            id: id.to_string(),
            url: url.to_string(),
            filename: format!("{id}.png"),
            content_type: Some(content_type.to_string()),
            width: Some(800),
            height: Some(600),
            size: Some(1234),
        }
    }

    fn message(
        thread_id: &str,
        attachments: Vec<SplitPhotoAttachment>,
    ) -> RecordSplitPhotosRequest {
        RecordSplitPhotosRequest {
            thread_id: thread_id.to_string(),
            message_id: "700".to_string(),
            author_discord_id: Some("42".to_string()),
            posted_at: "2026-12-09T10:00:00Z".to_string(),
            attachments,
        }
    }

    #[test]
    fn reads_the_expiry_signed_into_the_url() {
        let expires = url_expiry(URL).expect("expiry");
        assert_eq!(expires.timestamp(), 0x6760_f2a0);
        assert_eq!(url_expiry("https://cdn.discordapp.com/a.png"), None);
    }

    #[test]
    fn only_discord_cdn_urls_are_accepted() {
        assert!(is_discord_cdn(URL));
        assert!(is_discord_cdn(
            "https://media.discordapp.net/attachments/1/2/a.png"
        ));
        assert!(!is_discord_cdn(
            "https://cdn.discordapp.com.evil.test/a.png"
        ));
        assert!(!is_discord_cdn("http://cdn.discordapp.com/a.png"));
    }

    #[tokio::test]
    async fn records_images_of_a_split_post_and_ignores_other_files() {
        let (db, split_id) = seed().await;
        let result = record(
            &db,
            message(
                "900",
                vec![
                    attachment("1", "image/png", URL),
                    attachment("2", "application/pdf", URL),
                ],
            ),
        )
        .await
        .unwrap();
        assert_eq!(result.split_id, Some(split_id));
        assert_eq!(result.recorded, 1);

        let photos = list(&db, split_id, None).await.unwrap();
        assert_eq!(photos.len(), 1);
        assert_eq!(photos[0].author_username.as_deref(), Some("creator"));
        assert_eq!(photos[0].url, URL);
    }

    #[tokio::test]
    async fn a_thread_that_is_not_a_split_post_records_nothing() {
        let (db, split_id) = seed().await;
        let result = record(&db, message("901", vec![attachment("1", "image/png", URL)]))
            .await
            .unwrap();
        assert_eq!(result.split_id, None);
        assert!(list(&db, split_id, None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn recording_the_same_attachment_again_only_updates_its_url() {
        let (db, split_id) = seed().await;
        record(&db, message("900", vec![attachment("1", "image/png", URL)]))
            .await
            .unwrap();
        let newer = "https://cdn.discordapp.com/attachments/1/2/loot.png?ex=6770f2a0&is=1&hm=def&";
        record(
            &db,
            message("900", vec![attachment("1", "image/png", newer)]),
        )
        .await
        .unwrap();
        let photos = list(&db, split_id, None).await.unwrap();
        assert_eq!(photos.len(), 1);
        assert_eq!(photos[0].url, newer);
    }

    #[tokio::test]
    async fn rejects_urls_outside_discord() {
        let (db, _) = seed().await;
        let error = record(
            &db,
            message(
                "900",
                vec![attachment("1", "image/png", "https://evil.test/a.png")],
            ),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
    }

    #[tokio::test]
    async fn deleting_a_message_forgets_its_photos() {
        let (db, split_id) = seed().await;
        record(&db, message("900", vec![attachment("1", "image/png", URL)]))
            .await
            .unwrap();
        assert_eq!(forget_message(&db, "700").await.unwrap(), 1);
        assert!(list(&db, split_id, None).await.unwrap().is_empty());
    }
}
