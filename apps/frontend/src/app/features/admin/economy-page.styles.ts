/**
 * Page pieces shared by the admin economy pages (finance, transactions, bank log, withdrawals,
 * regear settings). Each page adds this next to `COMPACT_FEATURE_STYLES`; everything here is
 * layout and tinting on top of the global tokens, so the pages follow the theme.
 *
 * - `.eco-card`: a section card (padding only; pair it with the global `.card`).
 * - `.eco-card__head`, `.eco-card__title`, `.eco-card__hint`: the card's own heading.
 * - `.eco-row`: a settings row, text on the left and its control on the right, with a hairline
 *   between rows. It stacks under 640px.
 * - `.eco-heading`: a section heading outside a card, with an optional count and a hint.
 * - `.eco-toolbar`, `.eco-field`, `.eco-field__icon`: the filter row above a table; a field is
 *   a text `input` with a leading icon, an `app-select` (its own `icon` input) or an
 *   `app-date-input`. Native selects and date inputs are not used.
 * - `.eco-tag` (+ `--success`, `--danger`, `--info`, `--special`, `--warning`, `--neutral`): a
 *   tinted label chip, always with text so colour is never the only signal.
 * - `.eco-in` / `.eco-out`: signed silver amounts.
 * - `.eco-kpis`, `.eco-kpi`: the figure cards of a page.
 */
export const ECONOMY_PAGE_STYLES = `
  .eco-card {
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
    padding: 0.5rem 1.5rem;
  }
  .eco-card__head {
    display: grid;
    gap: 0.25rem;
    padding: 1rem 0 0.75rem;
  }
  .eco-card__title {
    margin: 0;
    color: var(--color-text);
    font-size: var(--ui-text-lg);
    font-weight: 700;
  }
  .eco-card__hint {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--ui-text-sm);
    font-weight: 500;
  }

  .eco-row {
    display: flex;
    align-items: center;
    gap: 0.75rem 1.25rem;
    padding: 1rem 0;
    min-inline-size: 0;
  }
  .eco-row + .eco-row {
    border-top: 1px solid var(--color-border);
  }
  .eco-row__text {
    display: grid;
    flex: 1 1 0;
    gap: 0.1875rem;
    min-inline-size: 0;
  }
  .eco-row__label {
    color: var(--color-text);
    font-size: var(--ui-text-md);
    font-weight: 600;
  }
  .eco-row__hint {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--ui-text-sm);
    font-weight: 500;
  }
  .eco-row__control {
    flex: 0 0 auto;
    inline-size: 11.25rem;
    max-inline-size: 100%;
  }
  .eco-row__control--wide {
    inline-size: 17.5rem;
  }

  .eco-heading {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 1rem;
    margin: 0;
  }
  .eco-heading__title {
    margin: 0;
    color: var(--color-text);
    font-size: var(--ui-text-xl);
    font-weight: 700;
  }
  .eco-heading__hint {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--ui-text-sm);
    font-weight: 500;
  }

  .eco-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.625rem;
    min-inline-size: 0;
  }
  .eco-field {
    position: relative;
    display: flex;
    align-items: center;
    flex: 0 1 12rem;
    min-inline-size: 0;
  }
  .eco-field--search {
    flex: 1 1 18rem;
    max-inline-size: 20rem;
  }
  .eco-field--date {
    flex: 0 1 10rem;
  }
  .eco-field__icon {
    position: absolute;
    inset-inline-start: 0.875rem;
    color: var(--color-text-muted);
    pointer-events: none;
  }
  .eco-field > .input,
  .eco-field > .select {
    inline-size: 100%;
    font-weight: 600;
  }
  .eco-field__icon + .input,
  .eco-field__icon + .select {
    padding-inline-start: 2.375rem;
  }
  /* Custom controls carry their own leading icon (app-select [icon], the pickers' calendar). */
  .eco-field > app-select,
  .eco-field > app-date-input {
    inline-size: 100%;
    font-weight: 600;
  }

  .eco-tag {
    --eco-tag: var(--color-text-secondary);
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem 0.625rem;
    border-radius: var(--radius-md);
    background: color-mix(in oklab, var(--eco-tag) 14%, transparent);
    color: var(--eco-tag);
    font-size: var(--ui-text-xs);
    font-weight: 700;
    line-height: 1.1;
    white-space: nowrap;
  }
  .eco-tag--success { --eco-tag: var(--color-success); }
  .eco-tag--danger { --eco-tag: var(--color-error); }
  .eco-tag--info { --eco-tag: var(--color-info); }
  .eco-tag--warning { --eco-tag: var(--color-warning); }
  .eco-tag--special { --eco-tag: var(--color-special, var(--color-secondary)); }
  .eco-tag--neutral { --eco-tag: var(--color-text-secondary); }

  .eco-in,
  .eco-out {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .eco-in { color: var(--color-success); }
  .eco-out { color: var(--color-error); }

  .eco-kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
    gap: 1rem;
    margin: 0;
  }
  .eco-kpi {
    display: grid;
    align-content: start;
    gap: 0.375rem;
    min-inline-size: 0;
    padding: 1.375rem;
  }
  .eco-kpi__label {
    color: var(--color-text-secondary);
    font-size: var(--ui-text-md);
    font-weight: 600;
  }
  .eco-kpi__value {
    margin: 0;
    color: var(--color-text);
    font-size: 1.75rem;
    font-weight: 800;
    line-height: 1.15;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .eco-kpi__detail {
    margin: 0;
    color: var(--color-text-muted);
    font-size: var(--ui-text-sm);
    font-weight: 500;
  }

  @media (max-width: 640px) {
    .eco-card {
      padding-inline: 1rem;
    }
    .eco-row {
      flex-wrap: wrap;
    }
    .eco-row__control,
    .eco-row__control--wide {
      inline-size: 100%;
    }
    .eco-field,
    .eco-field--search,
    .eco-field--date {
      flex: 1 1 100%;
      max-inline-size: none;
    }
  }
`;
