# Weaklings Manager design system

Dark, calm, confident UI for an Albion guild: one red accent, Inter everywhere, generous rounded surfaces, and a top-nav shell. Colour shows the action or the state and is never decoration. Every state also carries text or an icon. The baseline is WCAG 2.2 AA, with no horizontal page scroll on a 390px phone.

- Tokens and kit classes live in `apps/frontend/src/styles.css`.
- `styles.spec.ts` enforces token resolution, radii (no literal radii, always `var(--radius-*)`) and AA contrast for every text token on every surface.
- The design source is `docs/WeaklingsDesign/` (kit pages and screen mockups).

## The rules

1. **One primary action per screen.** It is the single red (`btn--primary`) button.
2. **Soft for secondary.** Any other affirmative action is `btn--soft`.
3. **Ghost for cancel.** Use `btn--ghost` for Cancel, Back and other dismissals.
4. **Danger only for destructive.** Use `btn--danger` only for delete, remove, revoke or kick, always confirmed in an `app-dialog` with `tone="danger"`.
5. **Discord** (`btn--discord`) is only for Discord sign-in and Discord-side actions.
6. **Red means action or alarm.**
   - The primary colour is for the primary button, focus, selection, the active admin-row bar, count badges and the active bottom-nav tab.
   - Success, warning, error and info appear only as state, always with text or an icon.
7. **Use shared components and kit classes.** A page that hand-rolls a button, chip, tab bar, table, dialog or menu is a bug, not a pattern to copy.
8. **Every string comes from i18n, in all five locales** (`en it es fr uk`); parity is type-enforced. Shared component strings live under `ui.*`.

## Foundations

### Colour (dark is the default; `html.light` mirrors every token)

| Role | Token | Dark |
|---|---|---|
| Page and chrome | `--color-bg`, `--color-chrome` | `#141416` |
| Card | `--color-surface` | `#1C1C1F` |
| Raised, active pill | `--color-surface-2` | `#232327` |
| Hover on raised | `--color-surface-3` | `#2C2C31` |
| Menu and toast | `--color-popover` / `-hover` / `--color-border-popover` | `#26262B` / `#33333A` / `#3A3A40` |
| Hairline | `--color-border` / `--color-border-strong` | `#2A2A2E` / `#3A3A40` |
| Text | `--color-text` / `-secondary` / `-tertiary` | `#F4F4F5` / `#A1A1AA` / `#8E8E96` |
| Disabled text | `--color-text-disabled` | `#71717A` |
| Accent | `--color-primary` = `var(--brand-primary, #EF4444)` | tenant override kept |
| State | `--color-success` / `-warning` / `-error` / `-info` / `-special` | `#4ADE80` / `#FBBF24` / `#F87171` / `#60A5FA` / `#A78BFA` |
| Roles | `--role-{tank,healer,support,dps,bm,brawler}` | blue / green / orange / red / amber / violet |

Text 3 in the mockups is `#71717A`, which fails AA on `#232327`. It ships as `#8E8E96`; `#71717A` is used only for disabled text.

### Type (Inter; Geist Mono only for codes and IDs)

| Class | Size / weight | Use |
|---|---|---|
| `.display` | 56 / 800 | marketing / login hero only |
| `.page-title` | 28 → 40 / 800 | one per page (`h1`) |
| `.section-title` | 22 / 700 | page sections |
| `.card-title` | 18 / 700 | card heads |
| `.body` / `.body-sm` | 16 / 14 | copy |
| `.caption`, `.hint` | 13 / 500 | metadata, help |
| `.eyebrow` | 13 / 700 uppercase, red | above a page title |
| `.section-label` (`.eyebrow--muted`) | 11 / 700 uppercase, grey | group labels, table heads |
| `.stat-value` | 28 / 800 tabular | KPI figures |
| `.num` | tabular numerals | every amount; amounts right-aligned |

Never use text below 11px, and keep uppercase to the eyebrow and label styles.

### Shape, spacing, elevation

- Radii:
  - Buttons: 12px (L), 10px (M) or 8px (S).
  - Inputs: 12px.
  - Cards: 16–20px.
  - Stat cards: 18px.
  - Dialogs: 22px.
  - Menus: 14px; menu items 9px.
  - Chips and pills: full; table chips 8px.
- Spacing:
  - Base unit 4px.
  - Page sections are 40px apart (`--page-gap`).
  - Card padding 22–28px.
- Shadows: only floating layers (`--shadow-menu`, `--shadow-dialog`). Cards are flat fills with no border.
- Gradients: none. Every fill, bar, skeleton and chart area is a flat token colour (tint with `color-mix`, not a fade). The seasonal Christmas overlay is the only exception.
- Focus: buttons and inputs use a 2px red ring offset 3px (`--focus-ring`). Top-nav links use a 2px blue ring (`--focus-ring-nav`).
- Motion: 120–180ms colour and opacity changes. Drawers slide in 240ms. Everything stops under `prefers-reduced-motion`.

## Kit vocabulary

- **Buttons:** `.btn` (M) with size `--lg` / `--sm`.
  - Variants: `--primary`, `--soft`, `--ghost`, `--danger`, `--discord`, `--quiet` (text-only), `--success`, and `--icon` for square icon buttons.
  - Loading: `.btn--loading` or `aria-busy="true"`. Disabled: `disabled`, which renders at 40% opacity.
  - Legacy aliases still work: `--tonal` / `--secondary` / `--nav` → soft, `--outline` → ghost, `--error` → danger.
  - Header actions render at L automatically.
- **Cards:** `.card` with `--padded`, `--interactive`, `--flat`, `--outlined`, `--accent`, `--warning`, `--success`, `--muted`, `--elevated`.
  - Related: `.panel`, `.kpi-card` / `.stat-card`, `.list-row`, `.icon-capsule`.
  - Banners: `.banner` (`--accent`, `--warning`, `--success`; parts `__icon`, `__title`, `__body`).
- **Chips:**
  - `.chip` (pill) with tone `--neutral`, `--muted`, `--primary`, `--info`, `--success`, `--warning`, `--error`, `--special`; `--sm` and `--square` for table chips.
  - `.role-pill--{tank,healer,support,dps,battle_mount,brawler}`.
  - `.count-badge` (red) with `--warning` and `--muted`.
- **Forms:**
  - Controls: `.input`, `.select`, `.textarea` (46px, 12px radius, red focus outline, `aria-invalid` turns them red). Toolbar versions: `.input--sm` / `.select--sm`.
  - Layout: `.field` holding `.label`, `.field__help` and `.field__error`.
  - Toggles: `.switch` (44×24); `.segmented` with `.segmented__option`; `.filter-chip`.
  - Rows: `.setting-row` (`__title`, `__hint`).
- **Tables:** `.table` inside `.table-card` / `.table-scroll`. Headers are 11px uppercase grey; rows are 14px with hairlines.
- **Navigation:**
  - `.nav-link` (`--active`), `.nav-pill` (`--active`).
  - Menus: `.menu-panel`, `.menu-label`, `.menu-item` (`--active`, `--danger`, `__count`, `__check`), `.menu-sep`.
  - Also `.pagination`, `.back-link`.
- **Overlays:** `app-dialog` (22px radius, 28px padding, tinted 44px icon box via `tone`); `.drawer-panel` (`--start`); toasts via `ToastService`, shown bottom-right, at most three.

## Component rules

1. **Page header vs entity header.**
   - `app-page-header` heads lists, hubs and forms; `app-entity-header` heads one record.
   - Exactly one `h1`, one primary action, and at most one soft secondary. Everything else goes in the overflow menu.
   - Sub-pages get `backLink` or `breadcrumbs`.
2. **Tabs.**
   - `app-tabs` is the only tab bar. Variants: `underline` (page sections), `pill` (sub-pages with their own URL, guild-style tabs) and `segmented` (small inline switches).
   - Never nest tab bars.
3. **Filter bar.** Lists with search or facets use `app-filter-bar`. Pages own the state and sync shareable filters to the URL.
4. **KPIs.** One `app-summary-band` of 3–6 `app-stat`, or a row of `.stat-card`s on dashboards. Each figure must be something an officer acts on.
5. **Tables over card grids** for data people compare.
   - Use `app-data-table` for paged or sortable data; `.table` for small static data.
   - Card grids are only for items with a picture or identity (builds, weapons).
6. **Status.** `app-status-chip` for states; `app-role-tag` for roles (coloured pill plus icon). Never colour plain text.
7. **Empty, error, loading.**
   - Use `app-empty-state` (one next step), `app-error-state` (with retry) and `app-loading` skeletons.
   - Show them in strict order: loading, then error, then empty, then data.
8. **Menus.** Secondary and destructive actions go in `app-menu`. Destructive items come last, after a separator, and confirm in a dialog.
9. **Dialogs.** Footer buttons are M size, with Cancel (ghost) before the primary or danger action. A destructive confirmation names the object.
10. **Forms.**
    - The label goes above the control, help text below, and the error under the field with `aria-describedby`.
    - Use `app-select`, or `app-searchable-select` above about 10 options.
    - Use `app-checkbox` (or `.switch`) for booleans.

## Shell

- **Top nav** (every page):
  - Brand: logo mark and tenant name.
  - Links: Home · Events · Builds · Compositions · Guild Pass · Wallet. The active link gets a filled pill; red count badges show pending work.
  - The **Guild ▾** pill menu (officer queues, guild tools, and the Organigram for every member) and the **Admin** pill (admins only).
  - The bell, with a red dot for unread.
  - The profile pill, whose menu holds:
    - Profile, What I play, Settings.
    - Servers, with switching, and Add server.
    - Platform console (platform admins only).
    - Theme and language.
    - Log out, in red.
- **Guild tabs** (pill) above Guild pages.
- **Console layout:**
  - Used for `/admin/*`, for `/users` and `/audit` when the user has console access, and for `/platform/*`.
  - The 260px grouped sidebar marks the active row with a filled background and a red bar, and shows red counts for queues that need action.
  - It becomes a drawer below 64rem.
- **Content column:** centred, max 1440px, 44px top and 72px bottom padding (console: 36px / 48px / 64px).
- **Mobile** (below 64rem):
  - The top bar shows the logo, the bell and the avatar.
  - A fixed bottom nav holds Home, Events, Builds, Wallet and Me.
  - The Guild and Admin groups move into the profile menu.

All nav targets live in `apps/frontend/src/app/layout/nav.ts`.
