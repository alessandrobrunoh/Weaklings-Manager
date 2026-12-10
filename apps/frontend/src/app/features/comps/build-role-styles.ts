/**
 * Role colour and pill styles shared by the builds pages.
 *
 * Put `br-tone--{role}` on an element to set `--br-role` to that role's token, then use
 * `.br-role-line` (coloured icon and label, as on the build cards) or `.br-pill` (tinted pill, as in
 * the build headers). The label text always accompanies the colour, so colour is never the only
 * signal.
 */
export const BUILD_ROLE_STYLES = `
  .br-tone--tank { --br-role: var(--role-tank); }
  .br-tone--healer { --br-role: var(--role-healer); }
  .br-tone--support { --br-role: var(--role-support); }
  .br-tone--dps { --br-role: var(--role-dps); }
  .br-tone--brawler { --br-role: var(--role-brawler); }
  .br-tone--battle_mount { --br-role: var(--role-bm); }

  .br-role-line {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    color: var(--br-role, var(--color-text-secondary));
    font-size: 0.875rem;
    font-weight: 600;
    white-space: nowrap;
  }

  .br-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 1.75rem;
    padding: 0.25rem 0.75rem;
    border-radius: var(--radius-pills, 999px);
    background: color-mix(in oklab, var(--br-role, var(--color-text-secondary)) 12%, transparent);
    color: var(--br-role, var(--color-text-secondary));
    font-size: 0.8125rem;
    font-weight: 700;
    line-height: 1rem;
    white-space: nowrap;
  }
  .br-pill--neutral {
    --br-role: var(--color-text-secondary);
  }
  .br-pill--warning {
    --br-role: var(--color-warning);
  }

  .br-back {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--color-text-secondary);
    font-size: 0.875rem;
    font-weight: 600;
    text-decoration: none;
    border-radius: var(--radius-sm);
  }
  .br-back:hover {
    color: var(--color-text);
  }
  .br-back:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .br-section-title {
    margin: 0;
    color: var(--color-text-heading, var(--color-text));
    font-size: 1.375rem;
    font-weight: 700;
    line-height: 1.75rem;
  }
`;
