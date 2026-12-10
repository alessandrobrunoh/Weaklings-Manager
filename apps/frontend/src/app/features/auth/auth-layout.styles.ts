/**
 * Shared layout for the public auth pages (login, server choice, no-server list, blocked,
 * registration), after the "Member · Login" design (KWlZM).
 *
 * Desktop: a split screen. The left art panel (`.auth-art`, ~57%) sits on the darkest ground
 * and shows the full guild logo with a letter-spaced tagline; it stays put while the right
 * panel scrolls. The right panel (`.auth-panel`) holds one column of content, max 520px,
 * left-aligned and vertically centred: big 800-weight title, an 18px lede, the content, then
 * small notes. One primary action per page.
 *
 * Below 64rem the art collapses into a short band above the content, and the content gets a
 * 16px side gutter, so every page works at 390px without horizontal scroll.
 *
 * The art panel keeps the dark brand ground in both themes (the logo is drawn for it).
 */
export const AUTH_LAYOUT_STYLES = `
  :host {
    display: block;
    min-width: 0;
  }

  :host .auth-page {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    box-sizing: border-box;
    min-height: 100dvh;
    background: var(--color-bg);
    color: var(--color-text);
  }

  /* The art panel (app-auth-art) draws itself; the page only places it. */

  /* Content panel ------------------------------------------------------------------------ */

  :host .auth-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    min-width: 0;
    padding: 1.5rem 1rem 2.5rem;
  }

  :host .auth-bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-bottom: 1rem;
  }

  :host .auth-content {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 1.25rem;
    width: 100%;
    max-width: 32.5rem;
    min-width: 0;
  }

  :host .auth-eyebrow {
    margin: 0;
    font-size: var(--ui-text-xs);
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--color-primary-text, var(--color-primary));
  }

  :host .auth-head {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  :host .auth-title {
    margin: 0;
    font-size: clamp(2rem, 1.4rem + 2.2vw, 2.75rem);
    font-weight: 800;
    line-height: 1.1;
    letter-spacing: -0.01em;
    color: var(--color-text-heading, var(--color-text));
    overflow-wrap: anywhere;
  }

  :host .auth-hint {
    margin: 0;
    font-size: 1.0625rem;
    font-weight: 500;
    line-height: 1.55;
    color: var(--color-text-secondary);
  }

  :host .auth-meta {
    margin: 0;
    font-size: var(--ui-text-md);
    font-weight: 500;
    color: var(--color-text-secondary);
    overflow-wrap: anywhere;
  }

  :host .auth-stack {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    min-width: 0;
  }

  /* Big Discord / primary call to action (440px, 18x24 padding, 14px radius in the design). */
  :host .auth-cta {
    box-sizing: border-box;
    width: 100%;
    max-width: 27.5rem;
    min-height: 3.5rem;
    padding: 1rem 1.5rem;
    gap: 0.75rem;
    border-radius: 0.875rem;
    font-size: 1.0625rem;
    font-weight: 700;
  }

  :host .auth-note {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    margin: 0;
    font-size: var(--ui-text-md);
    font-weight: 500;
    line-height: 1.4;
    color: var(--color-text-tertiary);
  }

  :host .auth-note app-icon {
    flex: none;
    margin-top: 0.0625rem;
  }

  :host .auth-alt {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem;
    margin: 0;
    padding-top: 0.75rem;
    font-size: 0.9375rem;
    font-weight: 500;
    color: var(--color-text-secondary);
  }

  :host .auth-link {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-weight: 700;
    color: var(--color-primary-text, var(--color-primary));
    text-decoration: none;
    cursor: pointer;
  }

  :host .auth-link:hover {
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }

  :host .auth-link:focus-visible {
    outline: var(--focus-ring);
    outline-offset: 2px;
    border-radius: var(--radius-xs, 4px);
  }

  /* Inline banners (kit Feedback): tinted ground, icon, text. ----------------------------- */

  :host .auth-banner {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    margin: 0;
    padding: 0.875rem 1rem;
    border: 1px solid color-mix(in oklab, var(--color-error) 35%, transparent);
    border-radius: var(--radius-cards);
    background: var(--color-error-container);
    color: var(--color-text);
    font-size: var(--ui-text-md);
    font-weight: 500;
    line-height: 1.45;
  }

  :host .auth-banner > app-icon {
    flex: none;
    margin-top: 0.0625rem;
    color: var(--color-error);
  }

  :host .auth-banner__body {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    min-width: 0;
  }

  :host .auth-banner--warning {
    border-color: color-mix(in oklab, var(--color-warning) 35%, transparent);
    background: var(--color-warning-container);
  }

  :host .auth-banner--warning > app-icon {
    color: var(--color-warning);
  }

  :host .auth-banner--info {
    border-color: color-mix(in oklab, var(--color-info) 35%, transparent);
    background: var(--color-info-container);
  }

  :host .auth-banner--info > app-icon {
    color: var(--color-info);
  }

  :host .auth-alert {
    margin: 0;
    font-size: var(--ui-text-md);
    line-height: 1.5;
    color: var(--color-error);
  }

  :host .auth-alert--neutral {
    color: var(--color-text-secondary);
  }

  /* Forms -------------------------------------------------------------------------------- */

  :host .auth-field {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    min-width: 0;
  }

  :host .auth-required {
    color: var(--color-error);
  }

  :host .auth-choices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  :host .auth-choices legend {
    margin-bottom: 0.5rem;
    padding: 0;
  }

  /* Choice tiles (kit "Choice tiles"): a native radio, visually hidden, inside a card. */
  :host .auth-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
    gap: 0.625rem;
  }

  :host .auth-tile {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    min-width: 0;
    padding: 0.875rem 1rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-cards);
    background: var(--color-surface);
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  :host .auth-tile:hover {
    border-color: var(--color-border-strong, var(--color-border));
    background: var(--color-surface-2);
  }

  :host .auth-tile input {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  :host .auth-tile:has(input:checked) {
    border-color: var(--color-primary);
    background: color-mix(in oklab, var(--color-primary) 8%, var(--color-surface));
  }

  :host .auth-tile:has(input:focus-visible) {
    outline: var(--focus-ring);
    outline-offset: 2px;
  }

  :host .auth-tile__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  :host .auth-tile__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: var(--radius-md, 10px);
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
  }

  :host .auth-tile:has(input:checked) .auth-tile__icon {
    color: var(--color-primary-text, var(--color-primary));
  }

  :host .auth-tile__check {
    color: var(--color-primary-text, var(--color-primary));
    visibility: hidden;
  }

  :host .auth-tile:has(input:checked) .auth-tile__check {
    visibility: visible;
  }

  :host .auth-tile__title {
    font-size: 1rem;
    font-weight: 700;
    color: var(--color-text);
  }

  :host .auth-tile__hint {
    font-size: var(--ui-text-sm);
    font-weight: 500;
    line-height: 1.4;
    color: var(--color-text-secondary);
  }

  /* Region chips: a compact row of radio pills. */
  :host .auth-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  :host .auth-pill {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-height: 2.375rem;
    padding: 0 1rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-pills, 999px);
    background: var(--color-surface);
    font-size: var(--ui-text-md);
    font-weight: 600;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  :host .auth-pill input {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    border: 0;
  }

  :host .auth-pill:hover {
    background: var(--color-surface-2);
    color: var(--color-text);
  }

  :host .auth-pill:has(input:checked) {
    border-color: var(--color-text);
    background: var(--color-text);
    color: var(--color-bg);
  }

  :host .auth-pill:has(input:focus-visible) {
    outline: var(--focus-ring);
    outline-offset: 2px;
  }

  /* Rows (kit "Cards & rows"): one rounded surface per choice. -------------------------- */

  :host .auth-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  :host .auth-list--scroll {
    max-height: 18rem;
    overflow-y: auto;
    padding-right: 0.125rem;
  }

  :host .auth-row {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    box-sizing: border-box;
    width: 100%;
    min-height: 3.75rem;
    padding: 0.75rem 1rem;
    border: 1px solid transparent;
    border-radius: var(--radius-cards);
    background: var(--color-surface);
    color: var(--color-text);
    font: inherit;
    font-size: 1rem;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease;
  }

  :host .auth-row:hover:not(:disabled) {
    background: var(--color-surface-2);
  }

  :host .auth-row:disabled {
    cursor: default;
    opacity: 0.6;
  }

  :host .auth-row[aria-pressed='true'] {
    border-color: var(--color-primary);
    background: color-mix(in oklab, var(--color-primary) 8%, var(--color-surface));
  }

  :host .auth-row:focus-visible {
    outline: var(--focus-ring);
    outline-offset: 2px;
  }

  :host .auth-row__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :host .auth-row__meta {
    flex: none;
    font-size: var(--ui-text-xs);
    font-weight: 500;
    color: var(--color-text-tertiary);
  }

  :host .auth-row__icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 2.5rem;
    height: 2.5rem;
    overflow: hidden;
    border-radius: var(--radius-md, 10px);
    background: var(--color-surface-2);
    font-size: 1rem;
    font-weight: 700;
    color: var(--color-text-secondary);
  }

  :host .auth-row__icon img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  :host .auth-row__chevron {
    display: inline-flex;
    flex: none;
    color: var(--color-text-tertiary);
  }

  :host .auth-row[aria-pressed='true'] .auth-row__chevron {
    color: var(--color-primary-text, var(--color-primary));
  }

  /* Wizard progress ---------------------------------------------------------------------- */

  :host .auth-steps {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
  }

  :host .auth-steps__bar {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.375rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  :host .auth-steps__segment {
    height: 0.25rem;
    border-radius: var(--radius-full, 999px);
    background: var(--color-surface-3, var(--color-border));
  }

  :host .auth-steps__segment--reached {
    background: var(--color-primary);
  }

  :host .auth-review {
    display: grid;
    gap: 0;
    margin: 0;
    overflow: hidden;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-cards);
    background: var(--color-surface);
  }

  :host .auth-review > div {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.875rem 1rem;
  }

  :host .auth-review > div + div {
    border-top: 1px solid var(--color-border);
  }

  :host .auth-review dt {
    font-size: var(--ui-text-xs);
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--color-text-tertiary);
  }

  :host .auth-review dd {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  /* Footer actions ----------------------------------------------------------------------- */

  :host .auth-foot {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding-top: 1.25rem;
    border-top: 1px solid var(--color-border);
  }

  :host .auth-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding-top: 0.5rem;
  }

  /* Wizard footers: back on the left, the primary step action on the right. */
  :host .auth-actions--split > .btn--primary {
    margin-left: auto;
  }

  :host .auth-actions > .btn {
    min-width: 6.5rem;
  }

  /* Status badge (blocked page). */
  :host .auth-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 3.5rem;
    height: 3.5rem;
    border-radius: var(--radius-panels, 16px);
    background: var(--color-error-container);
    color: var(--color-error);
  }

  /* Desktop split ------------------------------------------------------------------------ */

  @media (min-width: 64rem) {
    :host .auth-page {
      grid-template-columns: minmax(0, 1100fr) minmax(0, 820fr);
    }

    :host .auth-art {
      position: sticky;
      top: 0;
      height: 100dvh;
    }

    :host .auth-panel {
      justify-content: center;
      min-height: 100dvh;
      padding: 4rem clamp(2rem, 6.25vw, 7.5rem);
    }

    :host .auth-bar {
      position: absolute;
      top: 1.5rem;
      right: 1.5rem;
      margin: 0;
    }

    :host .auth-content {
      gap: 1.75rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    :host .auth-row,
    :host .auth-tile {
      transition: none;
    }
  }
`;
