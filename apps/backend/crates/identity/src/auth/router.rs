//! Auth routing module.
//!
//! Exposes HTTP endpoints for `OAuth2` login flows, session query, and logout.

use super::permission_cache::Permissions;
use super::service::{
    AuthService, DiscordGuild, DiscordUserProfile, OauthPending, RegisterableGuild, TenantChoice,
    login_roles, matching_tenants,
};
use super::session_store::{SESSION_COOKIE, SessionCookie, SessionStore, require_session};
use crate::admin::models::BrandColorsView;
use crate::admin::service::AdminService;
use crate::auth::schemas::ApiResponseDiscordUserProfile;
use crate::platform::service::PlatformService;
use crate::tenant::{ControlDb, TenantRegistry};
use axum::{
    Extension, Json, Router,
    extract::Query,
    http::{
        HeaderMap,
        header::{CACHE_CONTROL, HeaderValue},
    },
    response::Redirect,
    routing::{get, post},
};
use axum_extra::extract::cookie::{Cookie, CookieJar, Key, PrivateCookieJar, SameSite};
use backend_core::config::Config;
use backend_core::errors::{AppError, ProblemDetails};
use backend_core::platform_admins::PlatformAdmins;
use backend_core::responses::ApiResponse;
use rand::distributions::{Alphanumeric, DistString};
use sea_orm::EntityTrait;
use serde::Deserialize;

/// Query parameters returned by Discord to the callback URI.
#[derive(Debug, Deserialize)]
pub struct CallbackQuery {
    /// The authorization code to exchange for an access token.
    pub code: String,
    /// The state string passed in the login redirect.
    pub state: String,
}

/// Creates the router for the authentication module.
pub fn router() -> Router {
    Router::new()
        .route("/discord/login", get(discord_login))
        .route("/discord/callback", get(discord_callback))
        .route("/pending-tenants", get(pending_tenants))
        .route("/select-tenant", post(select_tenant))
        .route("/tenants", get(list_session_tenants))
        .route("/registerable-guilds", get(list_registerable_guilds))
        .route("/bot-invite", get(bot_invite))
        .route("/switch-tenant", post(switch_tenant))
        .route("/me", get(get_me))
        .route("/logout", post(logout))
        .route("/logout-all", post(logout_all))
}

/// Optional `next` path after Discord OAuth (must be a relative path).
#[derive(Debug, Deserialize)]
pub struct LoginQuery {
    /// Relative frontend path to return to, e.g. `/register-tenant?guild=…`.
    pub next: Option<String>,
}

/// Redirects to Discord's `OAuth2` authorization page.
///
/// Generates a unique state parameter for CSRF mitigation and stores it in an HTTP-only cookie.
#[utoipa::path(
    get,
    path = "/api/auth/discord/login",
    tag = "auth",
    summary = "Step 1: start the login flow",
    description = "Navigate the browser here (a full page redirect, not a fetch/XHR call — e.g. \
        `window.location.href = \"/api/auth/discord/login\"`) to begin login. Generates a CSRF \
        state token, stores it in a short-lived `oauth_state` cookie, and 307-redirects the browser \
        to Discord's own authorization page. Discord will redirect back to \
        `GET /api/auth/discord/callback` once the user approves. No request body, no auth required.",
    responses(
        (status = 307, description = "Redirects the browser to Discord's OAuth2 authorization page")
    )
)]
pub async fn discord_login(
    Extension(cfg): Extension<Config>,
    Extension(key): Extension<Key>,
    headers: HeaderMap,
    Query(query): Query<LoginQuery>,
) -> (PrivateCookieJar, Redirect) {
    // Generate a secure CSRF state token
    let state = Alphanumeric.sample_string(&mut rand::thread_rng(), 32);

    // Encrypted and authenticated, not just signed-readable: a plain cookie
    // lets anyone who can set a cookie for this domain (a compromised sibling
    // subdomain, most plausibly) plant their own `oauth_state`/`oauth_next`
    // and steer a victim's login redirect. `PrivateCookieJar` makes that
    // forgeable value tamper-evident the same way `session_user` already is.
    let jar = PrivateCookieJar::from_headers(&headers, key);

    // Save the state in a secure cookie
    let state_cookie = Cookie::build(("oauth_state", state.clone()))
        .path("/api/auth")
        .http_only(true)
        .secure(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::minutes(10));

    let mut jar = jar.add(state_cookie);
    if let Some(next) = safe_next_path(query.next.as_deref()) {
        jar = jar.add(
            Cookie::build(("oauth_next", next))
                .path("/api/auth")
                .http_only(true)
                .secure(true)
                .same_site(SameSite::Lax)
                .max_age(time::Duration::minutes(10)),
        );
    }

    // Build Discord authorize URL
    // Scope: identify and email
    let auth_url = format!(
        "https://discord.com/api/oauth2/authorize?client_id={}&redirect_uri={}&response_type=code&scope=identify%20email%20guilds&state={}",
        cfg.discord_client_id,
        urlencoding::encode(&cfg.discord_redirect_uri),
        state
    );

    (jar, Redirect::temporary(&auth_url))
}

/// Removal templates for `oauth_state`/`oauth_next`, sharing
/// [`pending_cookie_tombstone`]'s path so the browser actually matches and
/// clears them — a removal cookie with no `path` at all does not reliably
/// match one originally set with `path=/api/auth`.
fn remove_oauth_cookies(jar: PrivateCookieJar) -> PrivateCookieJar {
    jar.remove(Cookie::build(("oauth_state", "")).path("/api/auth"))
        .remove(Cookie::build(("oauth_next", "")).path("/api/auth"))
}

/// Callback URI invoked by Discord after authorization.
///
/// Validates the CSRF state cookie, exchanges the code for a token, retrieves the Discord profile,
/// serializes it into a secure `session_user` cookie, and redirects the browser back to `/dashboard`.
///
/// # Errors
///
/// * Returns `AppError::Forbidden` if the CSRF state token does not match.
/// * Returns `AppError::Unauthorized` if Discord token exchange or profile fetch fails.
#[utoipa::path(
    get,
    path = "/api/auth/discord/callback",
    tag = "auth",
    summary = "Step 2: Discord redirects here automatically — never called directly by the frontend",
    description = "The frontend should never link to or fetch this endpoint itself; it exists purely \
        because it's the `redirect_uri` registered with Discord and passed to step 1. Verifies the \
        `state` param against the `oauth_state` cookie (CSRF), exchanges `code` for a Discord access \
        token, fetches the Discord profile, resolves the user's guild roles into `User`/`Officer`/ \
        `Admin`/`SuperAdmin`, upserts the local `users` row, sets the httponly `session_user` cookie \
        (7-day expiry), and 307-redirects the browser to `{FRONTEND_URL}/dashboard`. After this \
        redirect lands, call `GET /api/auth/me` to read the now-active session.",
    params(
        ("code" = String, Query, description = "OAuth2 authorization code from Discord"),
        ("state" = String, Query, description = "CSRF state token sent in the login redirect")
    ),
    responses(
        (status = 307, description = "Login succeeded; redirects the browser to the frontend's /dashboard with the session cookie set"),
        (status = 403, description = "Forbidden - CSRF verification failed (state mismatch or expired cookie); restart at step 1", body = ProblemDetails),
        (status = 401, description = "Unauthorized - Discord rejected the code, or the Discord profile fetch failed", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn discord_callback(
    Extension(cfg): Extension<Config>,
    Extension(admins): Extension<PlatformAdmins>,
    Extension(control): Extension<ControlDb>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
    headers: HeaderMap,
    Query(query): Query<CallbackQuery>,
) -> Result<(PrivateCookieJar, Redirect), AppError> {
    // Retrieve the state cookie. A cookie that fails to decrypt/authenticate
    // (tampered, forged, or from a stale key) reads as absent, the same as
    // no cookie at all — either way `cookie_state` ends up `None` and the
    // state check below rejects the callback.
    let pending_jar = PrivateCookieJar::from_headers(&headers, key.clone());
    let cookie_state = pending_jar
        .get("oauth_state")
        .map(|c| c.value().to_string());
    let next_path = pending_jar
        .get("oauth_next")
        .map(|c| c.value().to_string())
        .and_then(|value| safe_next_path(Some(&value)));

    // Verify CSRF state token to prevent session fixation and CSRF attacks
    if cookie_state.is_none() || cookie_state.as_ref() != Some(&query.state) {
        return Err(AppError::Forbidden(
            "CSRF token verification failed: state mismatch or cookie expired".to_string(),
        ));
    }

    let service = AuthService::new();

    // Exchange code for Access Token
    let token_resp = service
        .exchange_code(
            &cfg.discord_client_id,
            &cfg.discord_client_secret,
            &query.code,
            &cfg.discord_redirect_uri,
        )
        .await?;

    let profile = service.fetch_profile(&token_resp.access_token).await?;
    let user_guilds = service.fetch_user_guilds(&token_resp.access_token).await?;
    let matches = matching_tenants(&user_guilds, &registered_tenants(&control.0).await?);

    if next_path
        .as_deref()
        .is_some_and(|path| path.starts_with("/register-tenant"))
    {
        let sid = start_session(&sessions, &headers, &key, &profile.id).await?;
        let private_jar = remove_oauth_cookies(with_registerable_guilds(
            PrivateCookieJar::from_headers(&headers, key)
                .add(session_cookie(&profile, &sid)?)
                .remove(pending_cookie_tombstone()),
            &user_guilds,
        )?);
        let dest = format!("{}{}", cfg.frontend_url, next_path.unwrap());
        return Ok((private_jar, Redirect::temporary(&dest)));
    }

    let after_login = |path: &str| format!("{}{path}", cfg.frontend_url);

    let automatic_tenant = matches
        .iter()
        .find(|tenant| tenant.is_default)
        .or_else(|| matches.first().filter(|_| matches.len() == 1));

    if let Some(tenant) = automatic_tenant {
        let profile = match finalize_session(
            &cfg,
            &registry,
            &admins,
            &control.0,
            &token_resp.access_token,
            profile,
            tenant,
        )
        .await
        {
            Ok(profile) => profile,
            // No session for a blocked member: send them to the explanation instead of a bare
            // JSON error in the browser.
            Err(AppError::AccountBlocked) => {
                let jar = remove_oauth_cookies(
                    PrivateCookieJar::from_headers(&headers, key.clone())
                        .remove(pending_cookie_tombstone()),
                );
                return Ok((jar, Redirect::temporary(&after_login("/blocked"))));
            }
            Err(error) => return Err(error),
        };
        let sid = start_session(&sessions, &headers, &key, &profile.id).await?;
        let private_jar = remove_oauth_cookies(with_registerable_guilds(
            PrivateCookieJar::from_headers(&headers, key)
                .add(session_cookie(&profile, &sid)?)
                .remove(pending_cookie_tombstone()),
            &user_guilds,
        )?);
        return Ok((
            private_jar,
            Redirect::temporary(&after_login(next_path.as_deref().unwrap_or("/dashboard"))),
        ));
    }

    if matches.is_empty() {
        let sid = start_session(&sessions, &headers, &key, &profile.id).await?;
        let private_jar = remove_oauth_cookies(with_registerable_guilds(
            PrivateCookieJar::from_headers(&headers, key)
                .add(session_cookie(&profile, &sid)?)
                .remove(pending_cookie_tombstone()),
            &user_guilds,
        )?);
        return Ok((
            private_jar,
            Redirect::temporary(&format!("{}/needs-tenant", cfg.frontend_url)),
        ));
    }

    let pending = OauthPending {
        access_token: token_resp.access_token,
        profile,
        tenants: matches,
    };
    let pending_json = serde_json::to_string(&pending)
        .map_err(|e| AppError::Internal(format!("failed to serialize pending oauth: {e}")))?;
    let private_jar = remove_oauth_cookies(with_registerable_guilds(
        PrivateCookieJar::from_headers(&headers, key).add(pending_cookie(pending_json)),
        &user_guilds,
    )?);
    Ok((
        private_jar,
        Redirect::temporary(&format!("{}/choose-server", cfg.frontend_url)),
    ))
}

/// Tenants shown on the choose-server page (from the pending OAuth cookie).
#[utoipa::path(
    get,
    path = "/api/auth/pending-tenants",
    tag = "auth",
    summary = "List Discord servers the user can enter after OAuth",
    responses(
        (status = 200, description = "Pending tenant choices", body = ApiResponse<Vec<TenantChoice>>),
        (status = 401, description = "No pending OAuth pick", body = ApiResponse<Vec<TenantChoice>>)
    )
)]
pub async fn pending_tenants(
    headers: HeaderMap,
    Extension(key): Extension<Key>,
) -> Result<Json<ApiResponse<Vec<TenantChoice>>>, AppError> {
    let pending = read_pending(&headers, key)?;
    Ok(Json(ApiResponse::new(pending.tenants)))
}

/// Body for finishing a multi-match OAuth login.
#[derive(Debug, Deserialize)]
pub struct SelectTenantBody {
    /// Discord guild / tenant id chosen by the user.
    pub tenant_id: String,
}

/// Completes login after the user picks a server.
#[utoipa::path(
    post,
    path = "/api/auth/select-tenant",
    tag = "auth",
    summary = "Finish login with the chosen Discord server",
    responses(
        (status = 200, description = "Session established", body = ApiResponseDiscordUserProfile),
        (status = 401, description = "No pending OAuth pick", body = ProblemDetails),
        (status = 403, description = "Chosen tenant is not in the pending set, or the member is blocked there (problem code `account_blocked`)", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn select_tenant(
    headers: HeaderMap,
    Extension(cfg): Extension<Config>,
    Extension(admins): Extension<PlatformAdmins>,
    Extension(control): Extension<ControlDb>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
    Json(body): Json<SelectTenantBody>,
) -> Result<(PrivateCookieJar, Json<ApiResponse<DiscordUserProfile>>), AppError> {
    let pending = read_pending(&headers, key.clone())?;
    let tenant = pending
        .tenants
        .iter()
        .find(|tenant| tenant.id == body.tenant_id)
        .cloned()
        .ok_or_else(|| {
            AppError::Forbidden("chosen server is not in your Discord guilds".to_owned())
        })?;
    let profile = finalize_session(
        &cfg,
        &registry,
        &admins,
        &control.0,
        &pending.access_token,
        pending.profile,
        &tenant,
    )
    .await?;
    let sid = start_session(&sessions, &headers, &key, &profile.id).await?;
    let jar = PrivateCookieJar::from_headers(&headers, key)
        .add(session_cookie(&profile, &sid)?)
        .remove(pending_cookie_tombstone());
    Ok((jar, Json(ApiResponse::new(profile))))
}

/// Tenants the current session may switch into.
#[utoipa::path(
    get,
    path = "/api/auth/tenants",
    tag = "auth",
    responses((status = 200, description = "Accessible tenants", body = ApiResponse<Vec<TenantChoice>>))
)]
pub async fn list_session_tenants(
    headers: HeaderMap,
    Extension(control): Extension<ControlDb>,
    Extension(admins): Extension<PlatformAdmins>,
    Extension(cfg): Extension<Config>,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
) -> Result<Json<ApiResponse<Vec<TenantChoice>>>, AppError> {
    let profile = require_session(&headers, &key, &sessions).await?.profile;
    let all = admins.contains(&profile.id);
    let mut tenants =
        crate::platform::service::PlatformService::list_memberships(&control.0, &profile.id, all)
            .await?;
    // A platform admin lists every tenant; don't fan out a Discord call per guild.
    if !all {
        for tenant in &mut tenants {
            let Some(icon) = crate::platform::public::fetch_discord_guild_icon(
                cfg.discord_bot_token.as_deref(),
                &tenant.id,
            )
            .await
            else {
                continue;
            };
            if tenant.icon_hash.as_deref() == Some(icon.as_str()) {
                continue;
            }
            crate::platform::service::PlatformService::set_discord_icon_hash(
                &control.0, &tenant.id, &icon,
            )
            .await?;
            tenant.icon_hash = Some(icon);
        }
    }
    Ok(Json(ApiResponse::new(tenants)))
}

/// Switch the session to another tenant the user already belongs to.
#[utoipa::path(
    post,
    path = "/api/auth/switch-tenant",
    tag = "auth",
    responses(
        (status = 200, description = "Session re-scoped"),
        (status = 403, description = "Not a member of that tenant, or Discord confirms the user left its server (the membership is then dropped)", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn switch_tenant(
    headers: HeaderMap,
    Extension(cfg): Extension<Config>,
    Extension(admins): Extension<PlatformAdmins>,
    Extension(control): Extension<ControlDb>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
    Json(body): Json<SelectTenantBody>,
) -> Result<(PrivateCookieJar, Json<ApiResponse<DiscordUserProfile>>), AppError> {
    let session = require_session(&headers, &key, &sessions).await?;
    let profile = session.profile;
    let allowed = admins.contains(&profile.id)
        || crate::platform::service::PlatformService::is_member(
            &control.0,
            &profile.id,
            &body.tenant_id,
        )
        .await?;
    if !allowed {
        return Err(AppError::Forbidden(
            "you are not a member of that tenant".to_owned(),
        ));
    }
    let tenants = crate::platform::service::PlatformService::list_memberships(
        &control.0,
        &profile.id,
        admins.contains(&profile.id),
    )
    .await?;
    let tenant = tenants
        .into_iter()
        .find(|tenant| tenant.id == body.tenant_id)
        .ok_or_else(|| AppError::NotFound(format!("tenant {} not found", body.tenant_id)))?;
    let profile =
        finalize_session(&cfg, &registry, &admins, &control.0, "", profile, &tenant).await?;
    // Same server-side session: switching server re-scopes it, it is not a new login.
    let jar =
        PrivateCookieJar::from_headers(&headers, key).add(session_cookie(&profile, &session.sid)?);
    Ok((jar, Json(ApiResponse::new(profile))))
}

/// Discord servers the caller belongs to that are not yet tenants.
#[utoipa::path(
    get,
    path = "/api/auth/registerable-guilds",
    tag = "auth",
    responses((status = 200, description = "Guilds available to register", body = ApiResponse<Vec<RegisterableGuild>>))
)]
pub async fn list_registerable_guilds(
    headers: HeaderMap,
    Extension(control): Extension<ControlDb>,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
) -> Result<Json<ApiResponse<Vec<RegisterableGuild>>>, AppError> {
    require_session(&headers, &key, &sessions).await?;
    let jar = PrivateCookieJar::from_headers(&headers, key);
    let stored = jar
        .get("registerable_guilds")
        .and_then(|cookie| serde_json::from_str::<Vec<RegisterableGuild>>(cookie.value()).ok())
        .unwrap_or_default();
    let registered: std::collections::HashSet<String> = registered_tenants(&control.0)
        .await?
        .into_iter()
        .map(|tenant| tenant.id)
        .collect();
    Ok(Json(ApiResponse::new(
        stored
            .into_iter()
            .filter(|guild| !registered.contains(&guild.id))
            .collect(),
    )))
}

/// Discord permission bitfield the bot is invited with.
///
/// View Channels, Send Messages, Manage Messages, Embed Links, Attach Files,
/// Read Message History, Mention Everyone, Add Reactions and Manage Roles —
/// the set the guild automations (autorole, event pings, tickets) rely on.
const BOT_INVITE_PERMISSIONS: u64 = 268_692_544;

/// OAuth URL that adds the Weaklings Manager bot to a Discord server.
#[derive(Debug, Clone, serde::Serialize, utoipa::ToSchema)]
pub struct BotInvite {
    /// Ready-to-open `discord.com` authorize URL.
    pub url: String,
    /// Discord application id the invite points at.
    pub client_id: String,
}

/// Returns the bot invite link for the onboarding guide.
///
/// Public on purpose: the "add your server" page has to render before the
/// visitor has a tenant, and the URL only exposes the public application id.
#[utoipa::path(
    get,
    path = "/api/auth/bot-invite",
    tag = "auth",
    summary = "Invite URL used by the add-a-server onboarding guide",
    responses((status = 200, description = "Bot invite URL"))
)]
pub async fn bot_invite(Extension(cfg): Extension<Config>) -> Json<ApiResponse<BotInvite>> {
    let url = format!(
        "https://discord.com/oauth2/authorize?client_id={}&scope=bot%20applications.commands&permissions={BOT_INVITE_PERMISSIONS}",
        cfg.discord_client_id
    );
    Json(ApiResponse::new(BotInvite {
        url,
        client_id: cfg.discord_client_id,
    }))
}

/// The tenant's brand colours, or `None` when it has not picked any.
///
/// Never fails the caller: theming is decoration, and a session must still be
/// established when the colours cannot be read.
async fn tenant_brand(db: &sea_orm::DatabaseConnection) -> Option<BrandColorsView> {
    match AdminService::get_brand_colors(db).await {
        Ok(brand) if !brand.is_empty() => Some(brand),
        Ok(_) => None,
        Err(err) => {
            tracing::warn!(error = %err, "could not read the tenant's brand colours");
            None
        }
    }
}

/// True when the session carries no tenant to scope requests to.
fn session_needs_a_tenant(profile: &DiscordUserProfile) -> bool {
    profile
        .tenant_id
        .as_deref()
        .is_none_or(|id| id.trim().is_empty())
}

/// Re-scopes a tenant-less session onto the one registered tenant it matches.
///
/// A session opened before the user's Discord server was registered carries no
/// tenant, and nothing ever revisits that: the tenant is pinned into the cookie
/// at login and only read back. Without this the user sits on the "this server
/// is not registered" screen even after someone registers it, until they log
/// out and back in by hand.
///
/// Runs the same guild match the OAuth callback does and adopts the tenant only
/// when exactly one matches — an ambiguous set is the callback's
/// `/choose-server` case, and picking one for the user would be a guess.
///
/// Best-effort by design: a tenant that fails to open leaves the session as it
/// was rather than turning the session probe into a `500`.
async fn adopt_matching_tenant(
    jar: &PrivateCookieJar,
    cfg: &Config,
    registry: &TenantRegistry,
    admins: &PlatformAdmins,
    control: &sea_orm::DatabaseConnection,
    profile: &mut DiscordUserProfile,
) -> Result<(), AppError> {
    let candidates = adoptable_tenants(jar, control).await?;
    let [tenant] = candidates.as_slice() else {
        return Ok(());
    };
    match finalize_session(cfg, registry, admins, control, "", profile.clone(), tenant).await {
        Ok(adopted) => *profile = adopted,
        Err(err) => tracing::warn!(
            tenant_id = %tenant.id,
            error = %err,
            "could not adopt the session's matching tenant"
        ),
    }
    Ok(())
}

/// Registered tenants the session's own Discord guilds match.
///
/// Reads the guild list cached in the `registerable_guilds` cookie at login,
/// so re-resolving a tenant-less session costs one control-plane query and no
/// Discord round-trip. An unreadable or absent cookie simply yields nothing:
/// the caller then leaves the session as it was.
async fn adoptable_tenants(
    jar: &PrivateCookieJar,
    control: &sea_orm::DatabaseConnection,
) -> Result<Vec<TenantChoice>, AppError> {
    let Some(cookie) = jar.get("registerable_guilds") else {
        return Ok(Vec::new());
    };
    let Ok(cached) = serde_json::from_str::<Vec<RegisterableGuild>>(cookie.value()) else {
        return Ok(Vec::new());
    };
    if cached.is_empty() {
        return Ok(Vec::new());
    }
    let guilds: Vec<DiscordGuild> = cached
        .into_iter()
        .map(|guild| DiscordGuild {
            id: guild.id,
            name: guild.name,
            icon: guild.icon_hash,
            // `matching_tenants` below only reads `id`/`name`/`icon`; these
            // never mattered for the login-adoption path and are already
            // collapsed once into `RegisterableGuild::can_manage`.
            owner: false,
            permissions: String::new(),
        })
        .collect();
    Ok(matching_tenants(
        &guilds,
        &registered_tenants(control).await?,
    ))
}

fn with_registerable_guilds(
    jar: PrivateCookieJar,
    guilds: &[DiscordGuild],
) -> Result<PrivateCookieJar, AppError> {
    let payload: Vec<RegisterableGuild> = guilds
        .iter()
        .take(40)
        .map(|guild| RegisterableGuild {
            id: guild.id.clone(),
            name: guild.name.clone(),
            icon_hash: guild.icon.clone(),
            can_manage: guild.can_manage(),
        })
        .collect();
    let json = serde_json::to_string(&payload)
        .map_err(|err| AppError::Internal(format!("failed to serialize guild list: {err}")))?;
    Ok(jar.add(
        Cookie::build(("registerable_guilds", json))
            .path("/api/auth")
            .http_only(true)
            .secure(true)
            .same_site(SameSite::Lax)
            .max_age(time::Duration::days(7)),
    ))
}

/// Opens a server-side session for a completed login and returns its id.
///
/// A browser that logs in while still holding a session cookie gives that old session up, so
/// the previous login cannot outlive the new one on a shared machine.
async fn start_session(
    sessions: &SessionStore,
    headers: &HeaderMap,
    key: &Key,
    discord_id: &str,
) -> Result<String, AppError> {
    if let Some(previous) = SessionCookie::from_headers(headers, key) {
        sessions.revoke(&previous.sid).await?;
    }
    sessions.create(discord_id).await
}

fn safe_next_path(raw: Option<&str>) -> Option<String> {
    let next = raw?.trim();
    if next.starts_with('/') && !next.starts_with("//") && !next.contains('\\') {
        Some(next.to_owned())
    } else {
        None
    }
}

fn read_pending(headers: &HeaderMap, key: Key) -> Result<OauthPending, AppError> {
    let jar = PrivateCookieJar::from_headers(headers, key);
    let cookie = jar
        .get("oauth_pending")
        .ok_or_else(|| AppError::Unauthorized("no pending server choice".to_owned()))?;
    serde_json::from_str(cookie.value())
        .map_err(|e| AppError::Unauthorized(format!("invalid pending oauth cookie: {e}")))
}

async fn registered_tenants(
    control_db: &sea_orm::DatabaseConnection,
) -> Result<Vec<TenantChoice>, AppError> {
    let active = PlatformService::list_tenants(control_db)
        .await?
        .into_iter()
        .filter(|tenant| tenant.status == "active")
        .collect::<Vec<_>>();
    Ok(active
        .into_iter()
        .map(|tenant| TenantChoice {
            id: tenant.id,
            name: tenant.name,
            slug: tenant.slug,
            icon_hash: None,
            is_default: tenant.is_default,
        })
        .collect())
}

/// Roles for a member entering `tenant_id`, or a refusal when Discord confirmed they left.
///
/// Web access follows Discord presence on guild tenants: a confirmed-absent member cannot
/// enter, and the stale membership row that would offer them the switch is dropped so it stops
/// appearing in their tenant list. An outage (including Unknown Guild, the bot was removed)
/// never refuses anyone.
///
/// Other tenant kinds (the alliance hub) are exempt: their membership rows are also written by
/// the Albion link fan-out for users who never joined that Discord server, so absence there
/// is normal. Such a member keeps the default role and the row, as before this refusal existed.
async fn admit_member(
    control: &sea_orm::DatabaseConnection,
    discord_id: &str,
    tenant_id: &str,
    tenant_kind: &str,
    lookup: &super::service::GuildMemberLookup,
    db_roles: &[backend_entities::auth::role::Model],
) -> Result<(Vec<String>, String), AppError> {
    use super::service::GuildMemberLookup;
    let lookup = match lookup {
        GuildMemberLookup::Absent if tenant_kind != "guild" => &GuildMemberLookup::Unavailable,
        other => other,
    };
    match login_roles(lookup, db_roles) {
        Some(roles) => Ok(roles),
        None => {
            PlatformService::forget_membership(control, discord_id, tenant_id).await?;
            Err(AppError::Forbidden(
                "you are no longer a member of that Discord server".to_owned(),
            ))
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn finalize_session(
    cfg: &Config,
    registry: &TenantRegistry,
    admins: &PlatformAdmins,
    control: &sea_orm::DatabaseConnection,
    access_token: &str,
    mut profile: DiscordUserProfile,
    tenant: &TenantChoice,
) -> Result<DiscordUserProfile, AppError> {
    let ctx = registry.get_or_load(&tenant.id).await?;
    profile.tenant_id = Some(tenant.id.clone());
    profile.tenant_name = Some(tenant.name.clone());
    profile.tenant_kind = Some(ctx.kind.clone());
    profile.is_superadmin = admins.contains(&profile.id);
    profile.is_platform_admin = profile.is_superadmin;
    profile.is_tenant_owner =
        PlatformService::is_tenant_owner(control, &tenant.id, &profile.id).await?;
    // A blocked member gets no session scoped to this server. Platform admins and the owner can
    // never be blocked out of it.
    if !profile.is_superadmin
        && !profile.is_tenant_owner
        && let Some(row) = crate::users::identity::find_by_discord_id(&ctx.db, &profile.id).await?
    {
        crate::users::block::ensure_not_blocked(&row)?;
    }
    if profile.is_superadmin {
        profile.roles = vec!["SuperAdmin".to_string()];
        profile.highest_role = "SuperAdmin".to_string();
    } else {
        let lookup = AuthService::new()
            .fetch_guild_member_role_ids(&profile.id, access_token, &tenant.id, cfg)
            .await;
        let db_roles = backend_entities::auth::role::Entity::find()
            .all(&ctx.db)
            .await?;
        let (roles, highest_role) = admit_member(
            control,
            &profile.id,
            &tenant.id,
            &ctx.kind,
            &lookup,
            &db_roles,
        )
        .await?;
        profile.roles = roles;
        profile.highest_role = highest_role;
    }
    profile.permissions = ctx
        .permissions
        .granted_permissions(
            profile.is_superadmin || profile.is_tenant_owner,
            &profile.roles,
        )
        .await;
    // Modules are per-tenant, so they must be re-resolved here rather than
    // inherited. `profile` is the *previous* session on a tenant switch, and
    // leaving its `features` in place hands the new tenant whatever the old one
    // had enabled — the session then keeps that until the next `/auth/me`.
    let mut feature_keys: Vec<_> = ctx.features.iter().cloned().collect();
    feature_keys.sort();
    profile.features = feature_keys;
    // Same reasoning for the brand colours: they belong to the tenant being
    // entered, so a switch must repaint rather than carry the old server's.
    profile.brand = tenant_brand(&ctx.db).await;
    // Discord's snowflake is the account. Only an email Discord verified (the profile drops any
    // other) may claim an unlinked row; an unverified or missing one gets a placeholder.
    // Web login proves the Discord account and `admit_member` just proved presence here, so the
    // row is active. `profile.email` is already reduced to a Discord-verified address (or None).
    let ensured = crate::users::identity::ensure_member(
        &ctx.db,
        crate::users::identity::MemberSeed {
            discord_id: &profile.id,
            username: Some(&profile.username),
            verified_email: profile.email.as_deref(),
            role_ids: None,
            presence: crate::users::identity::Presence::Present,
            via: crate::users::identity::Via::Web,
            event_at: chrono::Utc::now(),
        },
    )
    .await?;
    crate::users::identity::set_role(&ctx.db, ensured.user_id, &profile.highest_role).await?;
    profile.user_id = ensured.user_id;
    crate::platform::service::PlatformService::record_membership(control, &profile.id, &tenant.id)
        .await?;
    Ok(profile)
}

fn session_cookie(profile: &DiscordUserProfile, sid: &str) -> Result<Cookie<'static>, AppError> {
    let profile_json = serde_json::to_string(&SessionCookie {
        sid: sid.to_owned(),
        profile: profile.clone(),
    })
    .map_err(|e| AppError::Internal(format!("Failed to serialize session: {e}")))?;
    Ok(Cookie::build((SESSION_COOKIE, profile_json))
        .path("/")
        .http_only(true)
        .secure(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(7))
        .into())
}

fn pending_cookie(value: String) -> Cookie<'static> {
    Cookie::build(("oauth_pending", value))
        .path("/api/auth")
        .http_only(true)
        .secure(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::minutes(10))
        .into()
}

fn pending_cookie_tombstone() -> Cookie<'static> {
    Cookie::build(("oauth_pending", ""))
        .path("/api/auth")
        .http_only(true)
        .secure(true)
        .same_site(SameSite::Lax)
        .into()
}

/// Retrieves the profile of the currently logged-in user.
///
/// Reads and deserializes the `session_user` cookie.
///
/// # Errors
///
/// * Returns `AppError::Unauthorized` if no valid `session_user` cookie is present.
#[utoipa::path(
    get,
    path = "/api/auth/me",
    tag = "auth",
    summary = "Check whether the caller is logged in, and get their profile/roles",
    description = "Call this on app load to bootstrap auth state: reads the `session_user` cookie, \
        re-resolves Discord guild roles against linked gestionale roles when a bot token is \
        configured (so an admin linking a Discord role takes effect without a fresh OAuth login), \
        and returns the profile with `roles`, `highest_role`, and `permissions`. A `401` means \
        \"not logged in\" — render the Discord login button linking to `GET /api/auth/discord/login`.",
    responses(
        (status = 200, description = "Active session found; data is the logged-in user's Discord profile", body = ApiResponseDiscordUserProfile),
        (status = 401, description = "Unauthorized - no active session or invalid/expired session cookie", body = ProblemDetails),
        (status = 403, description = "Forbidden - an officer blocked this member from the manager (problem code `account_blocked`); render the access-blocked screen", body = ProblemDetails)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn get_me(
    headers: HeaderMap,
    Extension(cfg): Extension<Config>,
    Extension(perms): Extension<Permissions>,
    db: Option<Extension<sea_orm::DatabaseConnection>>,
    Extension(admins): Extension<PlatformAdmins>,
    Extension(control): Extension<ControlDb>,
    Extension(registry): Extension<TenantRegistry>,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
) -> Result<
    (
        PrivateCookieJar,
        [(axum::http::header::HeaderName, HeaderValue); 1],
        Json<ApiResponse<DiscordUserProfile>>,
    ),
    AppError,
> {
    let session = require_session(&headers, &key, &sessions).await?;
    let jar = PrivateCookieJar::from_headers(&headers, key);
    // Sliding lifetime: an active user keeps their session, written at most once a day.
    sessions.renew(&session).await?;
    let sid = session.sid;
    let mut profile: DiscordUserProfile = session.profile;

    // The cookie caches the Discord username from login time; re-resolve here so a display
    // name change (e.g. linking an Albion Online character after logging in) shows up without
    // requiring a fresh login.
    profile.is_superadmin = admins.contains(&profile.id);
    profile.is_platform_admin = profile.is_superadmin;
    profile.is_tenant_owner = false;

    if session_needs_a_tenant(&profile) {
        adopt_matching_tenant(&jar, &cfg, &registry, &admins, &control.0, &mut profile).await?;
    }

    if let Some(tenant_id) = profile.tenant_id.as_deref().filter(|id| !id.is_empty()) {
        profile.is_tenant_owner =
            PlatformService::is_tenant_owner(&control.0, tenant_id, &profile.id).await?;
        if let Ok(ctx) = registry.get_or_load(tenant_id).await {
            profile.tenant_kind = Some(ctx.kind.clone());
            let mut keys: Vec<_> = ctx.features.iter().cloned().collect();
            keys.sort();
            profile.features = keys;
            // Re-read rather than trust the cookie, so an admin's colour
            // change reaches every other member on their next page load.
            profile.brand = tenant_brand(&ctx.db).await;
        } else {
            profile.tenant_id = None;
            profile.tenant_name = None;
            profile.tenant_kind = None;
            profile.is_tenant_owner = false;
            profile.permissions.clear();
            profile.features.clear();
            profile.brand = None;
        }
    }

    if let Some(Extension(db)) = db.as_ref() {
        // The cookie caches `user_id` from login. Re-resolve from the Discord snowflake so a
        // stale or email-collided cookie cannot show another member's name, splits, or bank.
        if let Some(row) = crate::users::identity::find_by_discord_id(db, &profile.id).await? {
            profile.user_id = row.id;
            profile.onboarding_pending = row.onboarding_completed_at.is_none();
            // A block takes effect on the next page load even on a live, cached session.
            if !profile.is_superadmin && !profile.is_tenant_owner {
                crate::users::block::ensure_not_blocked(&row)?;
            }
        }
        if profile.user_id > 0 {
            profile.username =
                crate::users::display_name::resolve_by_id(db, profile.user_id).await?;
        }
        // Roles are read from the tenant's own Discord server. Without a
        // selected tenant there is no server to ask, so the cookie's roles stand.
        if let Some(tenant_id) = profile.tenant_id.clone().filter(|id| !id.trim().is_empty()) {
            let service = AuthService::new();
            let lookup = service
                .fetch_guild_member_role_ids(&profile.id, "", &tenant_id, &cfg)
                .await;
            // Unavailable keeps the cookie. Absent and Present replace it, so a
            // removed member or a removed Discord role cannot keep the old names
            // until the 7-day cookie expires.
            if !matches!(lookup, crate::auth::service::GuildMemberLookup::Unavailable) {
                let db_roles = backend_entities::auth::role::Entity::find().all(db).await?;
                let (roles, highest) = crate::auth::service::roles_after_member_lookup(
                    &lookup,
                    &profile.roles,
                    &profile.highest_role,
                    &db_roles,
                    profile.is_superadmin,
                );
                profile.roles = roles;
                profile.highest_role = highest;
                persist_session_highest_role(db, profile.user_id, &profile.highest_role).await?;
            } else if profile.is_superadmin
                && !profile.roles.iter().any(|role| role == "SuperAdmin")
            {
                profile.roles.insert(0, "SuperAdmin".to_string());
                profile.highest_role = "SuperAdmin".to_string();
            }
        }
    } else if profile.is_superadmin && !profile.roles.iter().any(|role| role == "SuperAdmin") {
        profile.roles.insert(0, "SuperAdmin".to_string());
        profile.highest_role = "SuperAdmin".to_string();
    }

    profile.permissions = perms
        .granted_permissions(
            profile.is_superadmin || profile.is_tenant_owner,
            &profile.roles,
        )
        .await;

    let jar = jar.add(session_cookie(&profile, &sid)?);

    Ok((
        jar,
        [(CACHE_CONTROL, HeaderValue::from_static("private, no-store"))],
        Json(ApiResponse::new(profile)),
    ))
}

async fn persist_session_highest_role(
    db: &sea_orm::DatabaseConnection,
    user_id: i64,
    highest_role: &str,
) -> Result<(), AppError> {
    if user_id <= 0 {
        return Ok(());
    }
    use backend_entities::users::{ActiveModel as UserActive, Entity as UserEntity};
    use sea_orm::{ActiveModelTrait, EntityTrait};
    let Some(existing) = UserEntity::find_by_id(user_id).one(db).await? else {
        return Ok(());
    };
    if existing.role == highest_role {
        return Ok(());
    }
    let mut active: UserActive = existing.into();
    active.role = sea_orm::Set(highest_role.to_string());
    active.update(db).await?;
    Ok(())
}

/// Expires the session cookie and the auth helper cookies in the browser.
fn clear_auth_cookies(jar: CookieJar) -> CookieJar {
    // The removal cookie must match the attributes used when the session was created
    // (see `discord_callback`). Browsers only delete a cookie when path/domain/samesite
    // align — omitting path here would default to the request path (`/api/auth/logout`)
    // and leave the real cookie on `/` intact, so logout would silently no-op.
    let jar = jar.remove(
        Cookie::build((SESSION_COOKIE, ""))
            .path("/")
            .http_only(true)
            .secure(true)
            .same_site(SameSite::Lax)
            .max_age(time::Duration::ZERO),
    );
    let jar = jar.remove(pending_cookie_tombstone());
    jar.remove(
        Cookie::build(("registerable_guilds", ""))
            .path("/api/auth")
            .http_only(true)
            .secure(true)
            .same_site(SameSite::Lax),
    )
}

/// Logs out: revokes this browser's session server-side and deletes the cookies.
#[utoipa::path(
    post,
    path = "/api/auth/logout",
    tag = "auth",
    summary = "Log out",
    description = "Revokes the caller's session server-side (the cookie stops working immediately,         even if it was copied elsewhere) and clears the `session_user` cookie. No request body.         Succeeds when there was no active session. After calling this, redirect the user to the         landing/login page — `GET /api/auth/me` will now return `401`.",
    responses(
        (status = 200, description = "Logout succeeded (session revoked, cookie cleared); data is null")
    )
)]
pub async fn logout(
    headers: HeaderMap,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
    jar: CookieJar,
) -> Result<(CookieJar, Json<ApiResponse<()>>), AppError> {
    // Revoke on possession of a cookie that decrypts, even one whose record already
    // expired: revoking is idempotent and needs no further proof. If the revocation itself
    // fails the error is surfaced rather than reporting a logout that did not happen.
    if let Some(cookie) = SessionCookie::from_headers(&headers, &key) {
        sessions.revoke(&cookie.sid).await?;
    }
    Ok((clear_auth_cookies(jar), Json(ApiResponse::new(()))))
}

/// Logs out of every device: revokes all of the caller's sessions.
#[utoipa::path(
    post,
    path = "/api/auth/logout-all",
    tag = "auth",
    summary = "Log out everywhere",
    description = "Revokes every session belonging to the caller's Discord account (this browser         and all others) and clears the `session_user` cookie here. Other accounts are not         affected. Requires an active session.",
    responses(
        (status = 200, description = "All sessions revoked, cookie cleared; data is null"),
        (status = 401, description = "No active session", body = ProblemDetails)
    )
)]
pub async fn logout_all(
    headers: HeaderMap,
    Extension(key): Extension<Key>,
    Extension(sessions): Extension<SessionStore>,
    jar: CookieJar,
) -> Result<(CookieJar, Json<ApiResponse<()>>), AppError> {
    let session = require_session(&headers, &key, &sessions).await?;
    sessions.revoke_all(&session.profile.id).await?;
    Ok((clear_auth_cookies(jar), Json(ApiResponse::new(()))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;

    /// Every auth cookie this module issues must carry `Secure`. The stack was
    /// deployed with the backend's port published on every interface
    /// (`docker-compose.yml`, fixed alongside this), and without `Secure` a
    /// session cookie set over the app's real HTTPS origin would still be
    /// replayable over a plain-HTTP request straight to that port.
    fn assert_secure(cookie: &Cookie<'static>) {
        assert_eq!(
            cookie.secure(),
            Some(true),
            "cookie {:?} is missing Secure",
            cookie.name()
        );
    }

    fn stub_profile() -> DiscordUserProfile {
        serde_json::from_str(
            r#"{"id":"111","username":"bob","email":null,"avatar":null,
                "roles":[],"highest_role":"User","user_id":1}"#,
        )
        .expect("valid profile fixture")
    }

    fn stub_config() -> Config {
        Config {
            backend_port: 3000,
            database_url: "postgres://localhost/weaklings".to_owned(),
            control_database_url: None,
            discord_client_id: "id".to_owned(),
            discord_client_secret: "secret".to_owned(),
            discord_redirect_uri: "http://localhost/callback".to_owned(),
            bot_api_secret: None,
            discord_bot_token: None,
            super_admin_discord_id: "admin".to_owned(),
            session_secret: "x".repeat(64),
            frontend_url: "http://localhost".to_owned(),
            albion_api_region: "europe".to_owned(),
            albion_guild_id: "albion".to_owned(),
            albion_allied_guild_ids: String::new(),
            albion_allied_guild_names: String::new(),
            mistral_api_key: String::new(),
            albionbb_base_url: "http://localhost".to_owned(),
            albionbb_request_timeout_secs: 60,
            albiondata_request_timeout_secs: 30,
            discord_api_base: "http://127.0.0.1:1/api/v10".to_owned(),
            discord_api_timeout_secs: 10,
            module_kind_enforcement: "log".to_owned(),
        }
    }

    /// `Cookie` values through a `Private` jar are AEAD-encrypted; asserting
    /// this catches a regression back to a plain `CookieJar` far more
    /// directly than reading the extractor type in the signature. Checked
    /// alongside `Secure` since both cookies come out of the same call.
    #[tokio::test]
    async fn discord_login_issues_secure_encrypted_state_and_next_cookies() {
        let key = Key::generate();
        let (jar, _redirect) = discord_login(
            Extension(stub_config()),
            Extension(key),
            HeaderMap::new(),
            Query(LoginQuery {
                next: Some("/dashboard".to_owned()),
            }),
        )
        .await;
        assert_secure(&jar.get("oauth_state").expect("oauth_state set").clone());
        assert_secure(&jar.get("oauth_next").expect("oauth_next set").clone());

        let response = jar.into_response();
        for header in response.headers().get_all(axum::http::header::SET_COOKIE) {
            let raw = header.to_str().expect("ascii Set-Cookie");
            // A `Private` jar's on-the-wire value is base64 ciphertext, so
            // neither the 32-char alphanumeric CSRF token nor the plain
            // "/dashboard" path this cookie carries appears literally in it.
            assert!(
                !raw.contains("/dashboard"),
                "cookie value was not encrypted: {raw}"
            );
        }
    }

    #[tokio::test]
    async fn an_absent_member_is_refused_and_loses_the_membership_row() {
        use crate::auth::service::GuildMemberLookup;
        let control = sea_orm::Database::connect("sqlite::memory:")
            .await
            .expect("connect");
        sea_orm::ConnectionTrait::execute_unprepared(
            &control,
            "CREATE TABLE user_tenant_memberships (\
             discord_id TEXT NOT NULL, tenant_id TEXT NOT NULL, \
             PRIMARY KEY (discord_id, tenant_id))",
        )
        .await
        .expect("create table");
        for (user, tenant) in [("u1", "t1"), ("u1", "t2")] {
            PlatformService::record_membership(&control, user, tenant)
                .await
                .expect("record");
        }

        // Unknown Guild (10004) and every outage read as Unavailable: nobody is deactivated.
        let kept = admit_member(
            &control,
            "u1",
            "t1",
            "guild",
            &GuildMemberLookup::Unavailable,
            &[],
        )
        .await
        .expect("an outage still admits");
        assert_eq!(kept.1, "User");
        assert!(
            PlatformService::is_member(&control, "u1", "t1")
                .await
                .unwrap()
        );

        let refused = admit_member(
            &control,
            "u1",
            "t1",
            "guild",
            &GuildMemberLookup::Absent,
            &[],
        )
        .await
        .expect_err("absent members are refused");
        assert!(matches!(refused, AppError::Forbidden(_)), "{refused:?}");
        assert!(
            !PlatformService::is_member(&control, "u1", "t1")
                .await
                .unwrap()
        );
        // Only the tenant they left.
        assert!(
            PlatformService::is_member(&control, "u1", "t2")
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn an_absent_member_keeps_alliance_hub_access_and_the_fanout_row() {
        use crate::auth::service::GuildMemberLookup;
        let control = sea_orm::Database::connect("sqlite::memory:")
            .await
            .expect("connect");
        sea_orm::ConnectionTrait::execute_unprepared(
            &control,
            "CREATE TABLE user_tenant_memberships (\
             discord_id TEXT NOT NULL, tenant_id TEXT NOT NULL, \
             PRIMARY KEY (discord_id, tenant_id))",
        )
        .await
        .expect("create table");
        // The row a fan-out writes for a user who linked an Albion character; nothing says
        // they joined the hub's Discord server.
        PlatformService::record_membership(&control, "u1", "hub")
            .await
            .expect("record");

        let admitted = admit_member(
            &control,
            "u1",
            "hub",
            "alliance",
            &GuildMemberLookup::Absent,
            &[],
        )
        .await
        .expect("absence from the hub Discord does not refuse a fan-out member");
        assert_eq!(admitted.1, "User");
        assert!(
            PlatformService::is_member(&control, "u1", "hub")
                .await
                .unwrap()
        );
    }

    #[test]
    fn session_cookie_is_secure() {
        let cookie = session_cookie(&stub_profile(), "sid-1").expect("builds");
        assert_secure(&cookie);
    }

    #[test]
    fn pending_cookie_and_its_tombstone_are_secure() {
        assert_secure(&pending_cookie("payload".to_owned()));
        assert_secure(&pending_cookie_tombstone());
    }

    #[test]
    fn registerable_guilds_cookie_is_secure() {
        let key = Key::generate();
        let jar = with_registerable_guilds(PrivateCookieJar::new(key), &[]).expect("builds");
        assert_secure(&jar.get("registerable_guilds").expect("cookie set").clone());
    }

    #[tokio::test]
    async fn logout_removal_cookies_are_secure() {
        // `CookieJar::remove` only emits a removal `Set-Cookie` for a name the
        // jar already holds as an "original" — what a real request's incoming
        // `Cookie` header seeds — so the fixture has to look like a browser
        // that is actually logged in, built the same way axum does it.
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            "session_user=stub; registerable_guilds=stub"
                .parse()
                .expect("header value"),
        );
        let incoming = CookieJar::from_headers(&headers);

        let response = logout(
            headers,
            Extension(Key::generate()),
            Extension(crate::auth::session_store::test_store().await),
            incoming,
        )
        .await
        .expect("logout")
        .into_response();
        let set_cookie_headers: Vec<_> = response
            .headers()
            .get_all(axum::http::header::SET_COOKIE)
            .iter()
            .map(|value| value.to_str().expect("ascii header").to_owned())
            .collect();
        assert_eq!(
            set_cookie_headers.len(),
            2,
            "both cookies should have a removal Set-Cookie: {set_cookie_headers:?}"
        );
        // A removal cookie is still a `Cookie` with attributes on the wire; it
        // must match the creation cookie's `Secure`, or some browsers keep the
        // original around instead of overwriting it with the expired one.
        for header_value in set_cookie_headers {
            let cookie = Cookie::parse_encoded(header_value).expect("valid Set-Cookie");
            assert_eq!(
                cookie.secure(),
                Some(true),
                "cookie {:?} is missing Secure",
                cookie.name()
            );
        }
    }

    fn stub_profile_json(id: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id, "username": "bob", "email": null, "avatar": null,
            "roles": [], "highest_role": "User", "user_id": 1,
        })
    }

    /// Request headers for a browser holding `sid` as `discord_id`.
    fn browser(key: &Key, sid: &str, discord_id: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            crate::auth::session_store::test_cookie_header(
                key,
                sid,
                &stub_profile_json(discord_id),
            )
            .parse()
            .expect("header value"),
        );
        headers
    }

    async fn is_live(store: &SessionStore, key: &Key, sid: &str, discord_id: &str) -> bool {
        store
            .authenticate(&browser(key, sid, discord_id), key)
            .await
            .expect("db")
            .is_some()
    }

    #[test]
    fn session_cookie_round_trips_the_sid_next_to_the_profile() {
        let key = Key::generate();
        let cookie = session_cookie(&stub_profile(), "sid-1").expect("builds");
        let response = PrivateCookieJar::new(key.clone())
            .add(cookie)
            .into_response();
        let pair = response.headers()[axum::http::header::SET_COOKIE]
            .to_str()
            .expect("ascii")
            .split(';')
            .next()
            .expect("pair")
            .to_owned();
        let mut headers = HeaderMap::new();
        headers.insert(axum::http::header::COOKIE, pair.parse().expect("header"));
        let parsed = SessionCookie::from_headers(&headers, &key).expect("parses");
        assert_eq!(parsed.sid, "sid-1");
        assert_eq!(parsed.profile.id, "111");
    }

    #[tokio::test]
    async fn logout_revokes_the_session_server_side() {
        let (sessions, key) = (
            crate::auth::session_store::test_store().await,
            Key::generate(),
        );
        let mine = sessions.create("111").await.expect("mine");
        let other_device = sessions.create("111").await.expect("other device");
        assert!(is_live(&sessions, &key, &mine, "111").await);

        let headers = browser(&key, &mine, "111");
        let jar = CookieJar::from_headers(&headers);
        logout(
            headers,
            Extension(key.clone()),
            Extension(sessions.clone()),
            jar,
        )
        .await
        .expect("logout");

        // A copied cookie no longer works, but this user's other login is untouched.
        assert!(!is_live(&sessions, &key, &mine, "111").await);
        assert!(is_live(&sessions, &key, &other_device, "111").await);
    }

    #[tokio::test]
    async fn logout_without_a_session_still_succeeds() {
        let sessions = crate::auth::session_store::test_store().await;
        let result = logout(
            HeaderMap::new(),
            Extension(Key::generate()),
            Extension(sessions),
            CookieJar::new(),
        )
        .await;
        assert!(result.is_ok());
    }

    #[tokio::test]
    async fn logout_all_revokes_every_session_of_the_caller_and_nobody_elses() {
        let (sessions, key) = (
            crate::auth::session_store::test_store().await,
            Key::generate(),
        );
        let laptop = sessions.create("111").await.expect("laptop");
        let phone = sessions.create("111").await.expect("phone");
        let stranger = sessions.create("222").await.expect("stranger");

        let headers = browser(&key, &laptop, "111");
        let jar = CookieJar::from_headers(&headers);
        logout_all(
            headers,
            Extension(key.clone()),
            Extension(sessions.clone()),
            jar,
        )
        .await
        .expect("logout-all");

        assert!(!is_live(&sessions, &key, &laptop, "111").await);
        assert!(!is_live(&sessions, &key, &phone, "111").await);
        assert!(is_live(&sessions, &key, &stranger, "222").await);
    }

    #[tokio::test]
    async fn logout_all_requires_a_live_session() {
        let (sessions, key) = (
            crate::auth::session_store::test_store().await,
            Key::generate(),
        );
        let victim = sessions.create("111").await.expect("victim");
        for headers in [HeaderMap::new(), browser(&key, "never-issued", "111")] {
            let jar = CookieJar::from_headers(&headers);
            let err = logout_all(
                headers,
                Extension(key.clone()),
                Extension(sessions.clone()),
                jar,
            )
            .await
            .expect_err("no session");
            assert!(matches!(err, AppError::Unauthorized(_)));
        }
        assert!(is_live(&sessions, &key, &victim, "111").await);
    }

    #[tokio::test]
    async fn logging_in_again_gives_up_the_previous_session_of_that_browser() {
        let (sessions, key) = (
            crate::auth::session_store::test_store().await,
            Key::generate(),
        );
        let old = sessions.create("111").await.expect("old");
        let headers = browser(&key, &old, "111");
        let fresh = start_session(&sessions, &headers, &key, "111")
            .await
            .expect("new login");
        assert_ne!(old, fresh);
        assert!(!is_live(&sessions, &key, &old, "111").await);
        assert!(is_live(&sessions, &key, &fresh, "111").await);
    }

    /// A forged `oauth_state` — right cookie name, attacker-chosen value, no
    /// valid encryption tag — must read back as absent, the same as no
    /// cookie at all, not as a token that happens to equal something.
    #[test]
    fn a_forged_oauth_state_cookie_is_unreadable() {
        let key = Key::generate();
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            "oauth_state=attacker-chosen-value"
                .parse()
                .expect("header value"),
        );
        let jar = PrivateCookieJar::from_headers(&headers, key);
        assert!(jar.get("oauth_state").is_none());
    }

    /// A removal `Set-Cookie` only actually clears the cookie in a real
    /// browser if its `Path` matches the one the cookie was originally set
    /// with — a bare `remove(Cookie::from("oauth_state"))` (no `path`) does
    /// not reliably clear a cookie set with `path=/api/auth`, since the
    /// implicit default path RFC 6265 assigns to a response with no `path`
    /// attribute is derived from the *request* path, not `/api/auth`.
    #[tokio::test]
    async fn remove_oauth_cookies_emits_a_removal_matching_the_original_path() {
        let key = Key::generate();

        // Round-trip through a real Set-Cookie header, the way a browser
        // would: this is what makes the cookie "original" to the next jar
        // that reads it, which is what a removal delta needs to be emitted.
        let issued = PrivateCookieJar::from_headers(&HeaderMap::new(), key.clone())
            .add(Cookie::build(("oauth_state", "s")).path("/api/auth"))
            .add(Cookie::build(("oauth_next", "/x")).path("/api/auth"))
            .into_response();
        let mut incoming = HeaderMap::new();
        for header in issued.headers().get_all(axum::http::header::SET_COOKIE) {
            let cookie = Cookie::parse_encoded(header.to_str().expect("ascii").to_owned())
                .expect("valid Set-Cookie");
            incoming.append(
                axum::http::header::COOKIE,
                format!("{}={}", cookie.name(), cookie.value())
                    .parse()
                    .expect("header value"),
            );
        }

        let jar = remove_oauth_cookies(PrivateCookieJar::from_headers(&incoming, key));
        assert!(jar.get("oauth_state").is_none());
        assert!(jar.get("oauth_next").is_none());

        let removed = jar.into_response();
        let removal_headers: Vec<_> = removed
            .headers()
            .get_all(axum::http::header::SET_COOKIE)
            .iter()
            .map(|v| v.to_str().expect("ascii").to_owned())
            .collect();
        assert_eq!(removal_headers.len(), 2, "{removal_headers:?}");
        for header in removal_headers {
            let cookie = Cookie::parse_encoded(header.clone()).expect("valid Set-Cookie");
            assert_eq!(
                cookie.path(),
                Some("/api/auth"),
                "removal cookie {header:?} does not target the original path"
            );
        }
    }
}
