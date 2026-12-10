/**
 * Page vocabulary of the guild setup screens (General, Modules, Discord, Alliance) and the other
 * settings pages that follow them (Albion account).
 *
 * The design draws each settings group as a borderless surface card with a title, then rows that
 * put the label and its hint on the left and a fixed-width control on the right, separated by
 * hairlines. Below 640px a row stacks the control under its label (switch rows keep the switch on
 * the right). Colours, radii and type come from the semantic tokens of `styles.css`.
 *
 * Classes:
 * - `.set-card` section surface, `.set-head` / `.set-head__title` / `.set-head__hint` its heading.
 * - `.set-row` one setting, with `.set-row__text`, `.set-row__label`, `.set-row__hint` and
 *   `.set-row__control` (`--wide` for 320px, `--auto` to size to content). `.set-row--switch`
 *   keeps the row horizontal on phones.
 * - `.switch` a native checkbox drawn as the kit's 44x24 toggle; give it `role="switch"`.
 * - `.banner` a tinted status strip (`--success`, `--warning`, `--info`, `--neutral`) with
 *   `.banner__icon`, `.banner__body`, `.banner__title`, `.banner__text`.
 * - `.icon-box` the 44px rounded square that holds a card's icon.
 */
export const ADMIN_SETTINGS_STYLES = `
  :host {
    display: block;
    min-width: 0;
  }

  .set-card {
    min-width: 0;
    padding: 0.5rem 1.5rem;
    border-radius: var(--radius-panels);
    background: var(--color-surface);
  }

  .set-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    padding: 1rem 0 0.75rem;
  }

  .set-head__title {
    margin: 0;
    color: var(--color-text);
    font-size: 1.125rem;
    font-weight: 700;
    line-height: 1.3;
  }

  .set-head__hint {
    margin: 0.25rem 0 0;
    max-width: 44rem;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
  }

  .set-row {
    display: flex;
    align-items: center;
    gap: 1.25rem;
    min-width: 0;
    padding: 1rem 0;
    border-top: 1px solid var(--color-border);
  }

  .set-head + .set-row,
  .set-row--first {
    border-top: 0;
  }

  .set-row__text {
    display: grid;
    flex: 1 1 0;
    gap: 0.1875rem;
    min-width: 0;
  }

  .set-row__label {
    color: var(--color-text);
    font-size: 0.9375rem;
    font-weight: 600;
  }

  .set-row__hint {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
  }

  .set-row__control {
    flex: 0 0 auto;
    width: min(100%, 16.25rem);
    min-width: 0;
  }

  .set-row__control--wide {
    width: min(100%, 20rem);
  }

  .set-row__control--auto {
    width: auto;
    max-width: 100%;
  }

  .set-row__value {
    color: var(--color-text);
    font-size: 0.875rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .set-error {
    margin: 0;
    color: var(--color-error);
    font-size: 0.8125rem;
    font-weight: 500;
  }

  @media (max-width: 640px) {
    .set-card {
      padding: 0.25rem 1rem;
    }

    .set-row:not(.set-row--switch) {
      flex-direction: column;
      align-items: stretch;
      gap: 0.625rem;
    }

    .set-row:not(.set-row--switch) .set-row__control {
      width: 100%;
    }
  }

  .switch {
    position: relative;
    flex-shrink: 0;
    inline-size: 2.75rem;
    block-size: 1.5rem;
    margin: 0;
    border-radius: var(--radius-pills);
    background: var(--color-surface-2);
    cursor: pointer;
    appearance: none;
    transition: background-color 150ms ease;
  }

  .switch::before {
    content: '';
    position: absolute;
    inset-block-start: 0.1875rem;
    inset-inline-start: 0.1875rem;
    inline-size: 1.125rem;
    block-size: 1.125rem;
    border-radius: 50%;
    background: var(--color-text-muted);
    transition: transform 150ms ease, background-color 150ms ease;
  }

  .switch:checked {
    background: var(--color-primary);
  }

  .switch:checked::before {
    background: var(--color-on-primary);
    transform: translateX(1.25rem);
  }

  .switch:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .switch:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  @media (prefers-reduced-motion: reduce) {
    .switch,
    .switch::before {
      transition: none;
    }
  }

  .banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1rem;
    padding: 1.125rem 1.5rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-cards);
    background: var(--color-surface);
  }

  .banner--success {
    border-color: color-mix(in srgb, var(--color-success) 27%, transparent);
    background: color-mix(in srgb, var(--color-success) 6%, transparent);
  }

  .banner--warning {
    border-color: color-mix(in srgb, var(--color-warning) 30%, transparent);
    background: color-mix(in srgb, var(--color-warning) 7%, transparent);
  }

  .banner--info {
    border-color: color-mix(in srgb, var(--color-info) 27%, transparent);
    background: color-mix(in srgb, var(--color-info) 6%, transparent);
  }

  .banner__icon {
    flex-shrink: 0;
    color: var(--color-text-secondary);
  }

  .banner--success .banner__icon {
    color: var(--color-success);
  }

  .banner--warning .banner__icon {
    color: var(--color-warning);
  }

  .banner--info .banner__icon {
    color: var(--color-info);
  }

  .banner__body {
    display: grid;
    flex: 1 1 14rem;
    gap: 0.125rem;
    min-width: 0;
  }

  .banner__title {
    margin: 0;
    color: var(--color-text);
    font-size: 1rem;
    font-weight: 700;
  }

  .banner__text {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
  }

  .icon-box {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    border-radius: var(--radius-inputs);
    background: var(--color-surface-2);
    color: var(--color-text);
  }

  .save-state {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 500;
  }
`;
