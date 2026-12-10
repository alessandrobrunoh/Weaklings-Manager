/**
 * Shared page pieces of the platform console, in the admin design language (nsGmS, RmQh0, RJK74,
 * A6r4H5): borderless surface panels on the page background, stat cards, link tiles, pill filter
 * chips, module cards with a switch. Colours, radii and type sizes come from the semantic tokens so
 * the console follows the global theme.
 */
export const PLATFORM_STYLES = `
  :host {
    display: block;
    min-width: 0;
  }

  :host :where(form, section, article, fieldset) {
    min-width: 0;
  }

  .pf-stack {
    display: grid;
    gap: 2rem;
    min-width: 0;
  }

  /* ---------- stat cards (nsGmS "Stats") ---------- */
  .pf-stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12.5rem, 1fr));
    gap: 0.875rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .pf-stat {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    min-width: 0;
    padding: 1.375rem;
    border-radius: var(--radius-panels);
    background: var(--color-surface);
  }
  .pf-stat__label {
    font-size: var(--ui-text-md);
    font-weight: 600;
    color: var(--color-text-secondary);
  }
  .pf-stat__value {
    font-size: 1.75rem;
    font-weight: 800;
    line-height: 1.15;
    color: var(--color-text);
    font-variant-numeric: tabular-nums;
  }
  .pf-stat__value--warning {
    color: var(--color-warning);
  }
  .pf-stat__value--success {
    color: var(--color-success);
  }
  .pf-stat__hint {
    font-size: var(--ui-text-sm);
    font-weight: 500;
    color: var(--color-text-muted);
  }

  /* ---------- groups of link tiles (nsGmS "Card Row") ---------- */
  .pf-group {
    display: grid;
    gap: 0.875rem;
    min-width: 0;
  }
  .pf-group__title {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 700;
    color: var(--color-text);
  }
  .pf-group__hint {
    margin: 0.125rem 0 0;
    font-size: var(--ui-text-md);
    font-weight: 500;
    color: var(--color-text-secondary);
  }
  .pf-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: 0.875rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .pf-tile {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    height: 100%;
    padding: 1.375rem;
    border-radius: var(--radius-panels);
    background: var(--color-surface);
    color: var(--color-text);
    text-decoration: none;
    transition: background-color var(--motion-fast);
  }
  .pf-tile:hover {
    background: var(--color-surface-2);
  }
  .pf-tile:focus-visible {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  .pf-tile__title {
    font-size: var(--ui-text-lg);
    font-weight: 700;
  }
  .pf-tile__hint {
    font-size: var(--ui-text-sm);
    font-weight: 500;
    color: var(--color-text-secondary);
  }

  .pf-icon-box {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: var(--radius-lg);
    background: var(--color-surface-2);
    color: var(--color-text);
  }
  .pf-icon-box--lg {
    width: 2.75rem;
    height: 2.75rem;
  }

  /* ---------- panels ---------- */
  .pf-panel {
    display: grid;
    gap: 1rem;
    min-width: 0;
    padding: 1.375rem;
    border-radius: var(--radius-panels);
    background: var(--color-surface);
  }
  .pf-panel__title {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 700;
    color: var(--color-text);
  }
  .pf-panel__hint {
    margin: 0;
    font-size: var(--ui-text-md);
    font-weight: 500;
    color: var(--color-text-secondary);
  }
  .pf-panel__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem 0.75rem;
  }
  .pf-panel__actions .hint {
    margin-inline-end: auto;
  }

  /* ---------- filter row: search + pill chips (RmQh0 "Filters") ---------- */
  .pf-filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.625rem;
    min-width: 0;
  }
  .pf-search {
    display: flex;
    flex: 0 1 20rem;
    align-items: center;
    gap: 0.625rem;
    min-width: min(100%, 14rem);
    padding: 0 1rem;
    border: 1px solid transparent;
    border-radius: var(--radius-lg);
    background: var(--color-surface);
    color: var(--color-text-muted);
  }
  .pf-search:focus-within {
    border-color: var(--color-border-strong);
  }
  .pf-search input {
    flex: 1;
    min-width: 0;
    height: 2.75rem;
    border: 0;
    background: transparent;
    color: var(--color-text);
    font: inherit;
    font-size: 0.9375rem;
    font-weight: 500;
    outline: none;
  }
  .pf-search input::placeholder {
    color: var(--color-text-muted);
  }
  .pf-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .pf-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 2.25rem;
    padding: 0 1rem;
    border: 0;
    border-radius: var(--radius-pills);
    background: var(--color-surface);
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--ui-text-md);
    font-weight: 600;
    cursor: pointer;
    transition: background-color var(--motion-fast), color var(--motion-fast);
  }
  .pf-chip:hover {
    background: var(--color-surface-2);
    color: var(--color-text);
  }
  .pf-chip:focus-visible {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  .pf-chip[aria-pressed='true'] {
    background: var(--color-text);
    color: var(--color-bg);
  }
  .pf-chip__count {
    font-variant-numeric: tabular-nums;
  }

  /* ---------- table cells ---------- */
  .pf-cell-title {
    display: block;
    font-size: var(--ui-text-md);
    font-weight: 600;
    color: var(--color-text);
  }
  a.pf-cell-title {
    text-decoration: none;
  }
  a.pf-cell-title:hover {
    text-decoration: underline;
  }
  .pf-cell-sub {
    display: block;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--ui-text-xs);
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .pf-cell-muted {
    font-size: var(--ui-text-md);
    font-weight: 500;
    color: var(--color-text-secondary);
  }
  .pf-tag {
    display: inline-flex;
    align-items: center;
    padding: 0.3125rem 0.625rem;
    border-radius: var(--radius-md);
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
    font-size: var(--ui-text-xs);
    font-weight: 700;
    white-space: nowrap;
  }
  .pf-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
  }

  /* ---------- module cards with a switch (RJK74 "Module Row") ---------- */
  .pf-modules {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr));
    gap: 1rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .pf-module {
    display: flex;
    align-items: center;
    gap: 1rem;
    min-width: 0;
    height: 100%;
    padding: 1.375rem;
    border-radius: var(--radius-panels);
    background: var(--color-surface);
  }
  .pf-module--off .pf-icon-box,
  .pf-module--off .pf-module__text {
    opacity: 0.6;
  }
  .pf-module__text {
    display: grid;
    flex: 1;
    gap: 0.1875rem;
    min-width: 0;
  }
  .pf-module__name {
    font-size: var(--ui-text-lg);
    font-weight: 700;
    color: var(--color-text);
  }
  .pf-module__desc {
    font-size: var(--ui-text-sm);
    font-weight: 500;
    color: var(--color-text-secondary);
  }
  .pf-module__meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    margin-top: 0.375rem;
  }

  @media (max-width: 40rem) {
    .pf-search {
      flex-basis: 100%;
    }
    .pf-stat,
    .pf-tile,
    .pf-module,
    .pf-panel {
      padding: 1rem;
    }
  }
`;
