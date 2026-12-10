# Authentication pages

## Overview

This directory contains the public login page, post-OAuth server selection, the no-server guild list, the blocked-access screen and the first-time tenant registration wizard.

All five pages share one layout (`auth-layout.styles.ts`), after the "Member · Login" design (KWlZM):

- Desktop (64rem and up): a split screen. The left ~57% is the brand art panel (`AuthArt`, `auth-art.ts`): the full guild logo (`/brand/logo-hero.webp`) and a letter-spaced tagline on the darkest ground. It stays fixed while the right panel scrolls, and keeps its dark ground in both themes. The right panel holds one column of content (max 520px), left-aligned and vertically centred: an 800-weight title, an 18px lede, the content, then small notes.
- Phone: the art collapses into a short band above the content (smaller on every page but login, via `[compact]`), and the content has a 16px gutter. The layout works at 390px without horizontal page scroll.
- Shared pieces: `.auth-cta` (the large Discord/primary button, 440px), `.auth-note` (small icon + muted line), `.auth-banner` (inline feedback banner, error by default, `--warning` and `--info` variants), `.auth-row` (rounded server/search rows), `.auth-tile` (choice tiles, `role="radio"` buttons), `.auth-pill` (radio pills for the region, `role="radio"` buttons), `.auth-steps` (wizard progress), `.auth-review` (review list) and `.auth-actions` (`--split` puts the primary on the right). One primary action per page.

## Interface

- `Login` shows "Welcome back", the lede, "Continue with Discord" (`btn--discord`), a note that sign-in goes through Discord, and a "Leading a guild? Add your Discord server" link that signs in with `next=/add-server`. Theme and language controls sit in the panel's top-right corner. A `no_tenant` error shows a warning banner; `session_unreachable` shows an error banner with a retry.
- `ChooseServer` lists the pending tenants as one row each, with the Discord server icon or its initial. Choosing a row calls `selectTenant` and opens `/dashboard`. With no pending tenants it shows an empty state and the Discord sign-in.
- `NeedsTenant` lists the Discord servers the user can register, one row each. Below, the bot invite: soft while servers are listed, the primary action when there are none. A failed load shows an error with retry, never the empty copy. Sign out is a ghost button.
- `Blocked` (public route `/blocked`) tells a member an officer blocked their access, with "Check again" (primary) and "Sign out" (ghost). The officer's reason is never shown. It is reached from the OAuth callback redirect, from `authGuard` / `tenantGuard` (when `AuthService.accessBlocked()` is set) and from `accessBlockedInterceptor` (a `403` with problem code `account_blocked` on a live session).
- `RegisterTenant` presents a three-step wizard (name and kind, Albion guild or alliance, review) with a "Step n of 3" eyebrow and a segmented bar. The kind is two choice tiles (guild, alliance) and the region is a row of pills. Alliance registration picks an Albion alliance and then the member guilds.

## Invariants

- Login accepts `next` only when it begins with `/`; otherwise routing depends on whether the profile has a tenant.
- Tenant kind is `guild` or `alliance`; region is `europe`, `americas`, or `asia`. The region label is shown on the review step, not the raw id.
- Server selection calls `selectTenant` and navigates to `/dashboard` on success.
- Registration failures show `register.submitFailed`; the API error text is never shown.
- Picked search results are exposed with `aria-pressed`; the chosen region drops any picked guild or alliance.
- Tiles and pills are custom radio groups (`role="radiogroup"` of `role="radio"` buttons with `aria-checked`, one Tab stop on the chosen option, arrow keys move and choose). No native radio inputs; kind and region always have a default, so the groups can never be empty.

## Side Effects

The pages call authentication and API services, navigate between login/onboarding routes, and show toasts. The login action starts OAuth; logout uses a full-page navigation to `/login`.

## Verification

Run `npm test --prefix apps/frontend` from the repository root. The specs cover the no-server page's error and retry path, the chooser rows and selection, the blocked page's still-blocked and unblocked paths, and the registration wizard steps. The registration submit-failure path and the login page are not covered by a spec.
