//! Per-tenant worker that copies the guild members' lifetime statistics once a day.
//!
//! The rules live in [`backend_identity::albion::member_stats`]; this loop wakes up every hour
//! and fetches only when the stored copy is older than
//! [`member_stats::REFRESH_EVERY`](backend_identity::albion::member_stats::REFRESH_EVERY), so a
//! restart does not refetch and a failed day is retried within the hour.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sea_orm::DatabaseConnection;
use tokio::time::interval;

use backend_identity::albion::client::{AlbionApiClient, AlbionRegion};
use backend_identity::albion::member_stats;

const TICK_INTERVAL: Duration = Duration::from_hours(1);

/// Spawns the member-stats loop for one tenant. Returns immediately.
pub fn spawn(
    db: DatabaseConnection,
    tenant_id: String,
    control: DatabaseConnection,
    stop: Arc<AtomicBool>,
) {
    tokio::spawn(async move {
        let mut ticker = interval(TICK_INTERVAL);
        loop {
            ticker.tick().await;
            if stop.load(Ordering::Relaxed) {
                tracing::info!(tenant_id, "member-stats worker stopped");
                break;
            }
            if let Err(error) = run_once(&db, &control, &tenant_id).await {
                tracing::warn!(tenant_id, error = %error, "member-stats refresh failed");
            }
        }
    });
}

async fn run_once(
    db: &DatabaseConnection,
    control: &DatabaseConnection,
    tenant_id: &str,
) -> Result<(), backend_core::errors::AppError> {
    let now = chrono::Utc::now();
    if !member_stats::is_due(member_stats::last_fetched(db).await?, now) {
        return Ok(());
    }
    // Same gate as battle sync: active guild tenants with a guild and region configured.
    let Some(scope) = crate::battle_sync::prepare_cycle(control, tenant_id).await? else {
        return Ok(());
    };
    let client = AlbionApiClient::new(AlbionRegion::from_env_str(&scope.region));
    let stored = member_stats::refresh(db, &client, &scope.guild_id, now).await?;
    tracing::info!(tenant_id, stored, "member lifetime statistics refreshed");
    Ok(())
}
