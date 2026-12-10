import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { BuildRole } from '../../../core/models/api.models';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';

/** Every build role, in the order a composition lists them (front line first). */
export const BUILD_ROLES: readonly BuildRole[] = [
  'tank',
  'healer',
  'support',
  'brawler',
  'dps',
  'battle_mount',
];

/**
 * A role observed in a battle: a build role, or `unknown` when the backend role table has no
 * entry for the weapon (or the weapon was never seen). Unknown is never guessed into DPS.
 */
export type ObservedRole = BuildRole | 'unknown';

/** Observed roles in composition order, `unknown` last. */
export const OBSERVED_ROLES: readonly ObservedRole[] = [...BUILD_ROLES, 'unknown'];

const ROLE_LABEL_KEYS: Readonly<Record<ObservedRole, TranslationKey>> = {
  tank: 'role.tank',
  healer: 'role.healer',
  support: 'role.support',
  brawler: 'role.brawler',
  dps: 'role.dps',
  battle_mount: 'role.battle_mount',
  unknown: 'role.unknown',
};

const ROLE_GLYPHS: Readonly<Record<ObservedRole, string>> = {
  tank: 'T',
  healer: 'H',
  support: 'S',
  brawler: 'B',
  dps: 'D',
  battle_mount: 'BM',
  unknown: '?',
};

/** Narrows a backend role string; anything outside the known set is `unknown`. */
export function toObservedRole(role: string | null | undefined): ObservedRole {
  return role && role in ROLE_LABEL_KEYS ? (role as ObservedRole) : 'unknown';
}

/** Translation key of a role's player-facing name, for text outside the tag (menus, summaries). */
export function roleLabelKey(role: ObservedRole): TranslationKey {
  return ROLE_LABEL_KEYS[role] ?? 'role.unknown';
}

/** The one- or two-letter mark shown inside a {@link RoleTag}. */
export function roleGlyph(role: ObservedRole): string {
  return ROLE_GLYPHS[role] ?? '?';
}

/**
 * The one way to show a build role.
 *
 * Neutral on purpose: role is identity, not state, so it never borrows the success/warning/error
 * hues that mean win, caution and loss elsewhere. The glyph plus the localized label carry the
 * meaning, in both themes, at one size (12px) so lists stay aligned.
 *
 * @example
 * ```html
 * <app-role-tag [role]="build.role" />
 * ```
 */
@Component({
  selector: 'app-role-tag',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: inline-flex;
      vertical-align: middle;
    }
    .role-tag {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-height: 1.375rem;
      padding: 0 0.5rem 0 0.1875rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-sm);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      font-weight: 500;
      line-height: 1rem;
      white-space: nowrap;
    }
    .role-tag__glyph {
      display: inline-grid;
      place-items: center;
      min-width: 1.125rem;
      height: 1.125rem;
      padding: 0 0.125rem;
      border-radius: var(--radius-sm);
      background: var(--color-surface-3);
      color: var(--color-text);
      font-family: var(--font-mono);
      font-size: 0.75rem;
      font-weight: 600;
      line-height: 1;
    }
  `,
  template: `
    <span class="role-tag">
      <span class="role-tag__glyph" aria-hidden="true">{{ glyph() }}</span>
      <span>{{ label() }}</span>
    </span>
  `,
})
export class RoleTag {
  private readonly translate = inject(TranslateService);

  /** The build role to show, or `unknown` for a weapon the role table does not know. */
  readonly role = input.required<ObservedRole>();

  protected readonly glyph = computed(() => roleGlyph(this.role()));
  protected readonly label = computed(() => this.translate.t(roleLabelKey(this.role())));
}
