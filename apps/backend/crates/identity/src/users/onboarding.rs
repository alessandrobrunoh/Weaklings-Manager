//! The first-login tutorial flag. The shell shows the tutorial while
//! `users.onboarding_completed_at` is empty (`DiscordUserProfile::onboarding_pending`); the member
//! closes it, finished or skipped, through `POST /api/users/me/onboarding`.

use axum::{Extension, Json};
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::responses::ApiResponse;
use backend_entities::users::{Column, Entity};
use chrono::{DateTime, FixedOffset, Utc};
use sea_orm::sea_query::Expr;
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::Serialize;
use utoipa::ToSchema;

use crate::auth::UserContext;

/// Where the caller stands with the first-login tutorial.
#[derive(Debug, Serialize, ToSchema)]
pub struct OnboardingStatus {
    /// When the member finished or skipped the tutorial.
    pub completed_at: DateTime<FixedOffset>,
}

/// Marks the tutorial as done for `user_id`, keeping the first completion time when it was
/// already set.
///
/// # Errors
///
/// `NotFound` when the user row is missing; `Database` when it cannot be written.
pub async fn complete(db: &DatabaseConnection, user_id: i64) -> Result<OnboardingStatus, AppError> {
    Entity::update_many()
        .col_expr(
            Column::OnboardingCompletedAt,
            Expr::value(Utc::now().fixed_offset()),
        )
        .filter(Column::Id.eq(user_id))
        .filter(Column::OnboardingCompletedAt.is_null())
        .exec(db)
        .await?;
    let row = Entity::find_by_id(user_id)
        .one(db)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("user {user_id} not found")))?;
    let completed_at = row
        .onboarding_completed_at
        .ok_or_else(|| AppError::Internal("onboarding flag was not stored".to_owned()))?;
    Ok(OnboardingStatus { completed_at })
}

/// Close the first-login tutorial, finished or skipped.
///
/// # Errors
///
/// Returns `401` without a session and `404` when the caller has no member row.
#[utoipa::path(
    post,
    path = "/api/users/me/onboarding",
    tag = "users",
    summary = "Mark the first-login tutorial as done",
    description = "Stores when the caller finished or skipped the first-login tutorial, so \
        `GET /api/auth/me` reports `onboarding_pending: false` from then on. Calling it again \
        keeps the first time.",
    security(("session_cookie" = [])),
    responses(
        (status = 200, description = "Tutorial closed", body = ApiResponse<OnboardingStatus>),
        (status = 401, description = "Unauthorized - no active session", body = ProblemDetails),
        (status = 404, description = "No member row for the caller", body = ProblemDetails)
    )
)]
pub async fn complete_onboarding(
    user: UserContext,
    Extension(db): Extension<DatabaseConnection>,
) -> Result<Json<ApiResponse<OnboardingStatus>>, AppError> {
    Ok(Json(ApiResponse::new(complete(&db, user.user_id).await?)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use backend_entities::users::ActiveModel;
    use sea_orm::{ActiveModelTrait, Set};

    async fn insert_user(db: &DatabaseConnection) -> i64 {
        ActiveModel {
            username: Set("newcomer".to_owned()),
            email: Set("newcomer@example.com".to_owned()),
            role: Set("User".to_owned()),
            active: Set(true),
            discord_role_ids: Set("[]".to_owned()),
            provisioned_via: Set("web".to_owned()),
            created_at: Set(Utc::now().fixed_offset()),
            ..Default::default()
        }
        .insert(db)
        .await
        .expect("user")
        .id
    }

    #[tokio::test]
    async fn completing_twice_keeps_the_first_time() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        let id = insert_user(&db).await;
        let fresh = Entity::find_by_id(id).one(&db).await.unwrap().unwrap();
        assert!(
            fresh.onboarding_completed_at.is_none(),
            "a new member starts pending"
        );

        let first = complete(&db, id).await.expect("complete");
        let again = complete(&db, id).await.expect("complete again");
        assert_eq!(first.completed_at, again.completed_at);
    }

    #[tokio::test]
    async fn completing_for_a_missing_user_is_not_found() {
        let db = backend_migration::testkit::migrated_sqlite().await;
        assert!(matches!(
            complete(&db, 999).await,
            Err(AppError::NotFound(_))
        ));
    }
}
