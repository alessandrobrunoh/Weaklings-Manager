/**
 * Page pieces shared by the admin activity pages (Season XP, achievements, buffs, giveaways,
 * islands), drawn after the redesign's "Cards & rows" kit:
 *
 * - `.act-panel` a 20px-radius surface with a head (`.act-panel__head`, `__title`, `__hint`) and
 *   hairline-separated `.act-row`s (title and hint on the left, a control on the right).
 * - `.act-field` the compact surface-2 number/text field of a row (`.act-field--wide` for selects).
 * - `.act-unit` the muted unit after a field ("XP", "%").
 * - `.act-tile` the 20px-radius catalog card (achievements, locations) with an `.act-badge` icon.
 * - `.act-tone-*` sets `--act-tone` for badges and bars (warning, success, info, special, error).
 *
 * Colours come only from semantic tokens so the pages follow the global theme.
 */
export const ADMIN_ACTIVITY_STYLES = `
  .act-stack {
    display: grid;
    gap: 2rem;
    min-width: 0;
  }

  .act-section {
    display: grid;
    gap: 1rem;
    min-width: 0;
  }

  .act-section__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
  }

  .act-panel {
    min-width: 0;
    padding: 0.5rem 1.5rem;
    border-radius: var(--radius-panels, var(--radius-2xl));
    background: var(--color-surface);
  }

  .act-panel__head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem 1rem;
    padding: 1rem 0 0.75rem;
  }

  .act-panel__title {
    margin: 0;
    color: var(--color-text-heading);
    font-size: 1.125rem;
    font-weight: 700;
    line-height: 1.5rem;
  }

  .act-panel__hint {
    margin: 0.25rem 0 0;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
    line-height: 1.125rem;
  }

  .act-panel__body {
    padding: 0 0 1rem;
    min-width: 0;
  }

  .act-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1.25rem;
    min-width: 0;
    padding: 1rem 0;
    border-top: 1px solid var(--color-border);
  }

  .act-panel__head + .act-row,
  .act-row--first {
    border-top: 0;
  }

  .act-row__text {
    display: grid;
    gap: 0.1875rem;
    min-width: 0;
    flex: 1 1 12rem;
  }

  .act-row__title {
    margin: 0;
    color: var(--color-text);
    font-size: 0.9375rem;
    font-weight: 600;
    line-height: 1.25rem;
    overflow-wrap: anywhere;
  }

  .act-row__hint {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
    line-height: 1.125rem;
  }

  .act-row__control {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem 0.75rem;
    flex-shrink: 0;
    max-width: 100%;
  }

  .act-row__icon {
    color: var(--color-text-tertiary);
  }

  .act-field {
    width: 5.625rem;
    min-height: 2.5rem;
    padding: 0.625rem 0.875rem;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: var(--color-surface-2);
    color: var(--color-text);
    font: inherit;
    font-size: 0.875rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .act-field:hover {
    border-color: var(--color-border-strong, var(--color-border));
  }

  .act-field:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .act-field[aria-invalid='true'] {
    border-color: var(--color-error);
  }

  .act-field--wide {
    width: 12.5rem;
    max-width: 100%;
  }

  .act-unit {
    min-width: 1.25rem;
    color: var(--color-text-tertiary);
    font-size: 0.8125rem;
    font-weight: 500;
  }

  .act-required {
    color: var(--color-error);
  }

  .act-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
    gap: 1rem;
  }

  .act-tile {
    display: flex;
    align-items: flex-start;
    gap: 1rem;
    min-width: 0;
    padding: 1.5rem 1.25rem;
    border-radius: var(--radius-panels, var(--radius-2xl));
    background: var(--color-surface);
  }

  .act-tile__body {
    display: grid;
    gap: 0.25rem;
    min-width: 0;
    flex: 1;
  }

  .act-tile__title {
    margin: 0;
    color: var(--color-text);
    font-size: 1rem;
    font-weight: 700;
    line-height: 1.375rem;
    overflow-wrap: anywhere;
  }

  .act-tile__sub {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
  }

  .act-tile__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem 0.5rem;
    margin-top: 0.25rem;
    color: var(--color-text-tertiary);
    font-size: 0.75rem;
    font-weight: 500;
  }

  .act-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 3.5rem;
    height: 3.5rem;
    border-radius: var(--radius-full);
    background: color-mix(in oklab, var(--act-tone, var(--color-text-secondary)) 16%, transparent);
    color: var(--act-tone, var(--color-text-secondary));
  }

  .act-badge--square {
    width: 3rem;
    height: 3rem;
    border-radius: var(--radius-lg);
  }

  .act-tag {
    display: inline-flex;
    align-items: center;
    min-height: 1.5rem;
    padding: 0.125rem 0.625rem;
    border-radius: var(--radius-badges, var(--radius-md));
    background: color-mix(in oklab, var(--act-tone, var(--color-text-secondary)) 16%, transparent);
    color: var(--act-tone, var(--color-text-secondary));
    font-size: 0.75rem;
    font-weight: 700;
    line-height: 1rem;
    white-space: nowrap;
  }

  .act-tone-warning { --act-tone: var(--color-warning); }
  .act-tone-success { --act-tone: var(--color-success); }
  .act-tone-info { --act-tone: var(--color-info); }
  .act-tone-special { --act-tone: var(--color-special, var(--color-info)); }
  .act-tone-error { --act-tone: var(--color-error); }
  .act-tone-primary { --act-tone: var(--color-primary); }
  .act-tone-neutral { --act-tone: var(--color-text-secondary); }

  @media (max-width: 640px) {
    .act-panel {
      padding: 0.25rem 1rem;
    }

    .act-tile {
      padding: 1.25rem 1rem;
    }

    .act-row__control {
      justify-content: flex-start;
    }
  }
`;
