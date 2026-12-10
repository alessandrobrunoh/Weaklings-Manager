import type { BuildRole } from '../../core/models/api.models';
import type { IconName } from '../../shared/components/icon/icon';

/**
 * Pills shared by the composition pages: a category ("style") pill in its tone, a neutral count
 * pill ("40 players") and the state pills of the editor header. Tones follow the semantic tokens
 * so the pills track the theme.
 *
 * Usage: `<span class="cp-pill" data-tone="info">Kite</span>`.
 */
export const COMP_PILL_STYLES = `
  .cp-pill {
    --cp-tone: var(--color-text-secondary);
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 0.375rem;
    padding: 0.375rem 0.75rem;
    border-radius: var(--radius-pills, 999px);
    background: color-mix(in oklab, var(--cp-tone) 12%, transparent);
    color: var(--cp-tone);
    font-size: 0.8125rem;
    font-weight: 700;
    line-height: 1.1;
    white-space: nowrap;
  }
  .cp-pill[data-tone='info'] {
    --cp-tone: var(--color-info);
  }
  .cp-pill[data-tone='danger'] {
    --cp-tone: var(--color-error);
  }
  .cp-pill[data-tone='warning'] {
    --cp-tone: var(--color-warning);
  }
  .cp-pill[data-tone='success'] {
    --cp-tone: var(--color-success);
  }
  .cp-pill[data-tone='special'] {
    --cp-tone: var(--color-special, var(--color-iris-violet));
  }
`;

/** CSS custom property holding a role's colour (`--role-*` tokens). */
export function roleColorVar(role: BuildRole): string {
  return role === 'battle_mount' ? 'var(--role-bm)' : `var(--role-${role})`;
}

const ROLE_ICONS: Readonly<Record<BuildRole, IconName>> = {
  tank: 'shield',
  healer: 'activity',
  support: 'sparkles',
  brawler: 'hammer',
  dps: 'swords',
  battle_mount: 'zap',
};

/** The icon next to a role name in role legends and section labels. */
export function roleIcon(role: BuildRole): IconName {
  return ROLE_ICONS[role] ?? 'shield';
}
