import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { TranslationKey } from '../../i18n/en';
import type { StatTone } from '../../shared/components/summary-band/summary-band';

/** The kill counts every enemy dossier (guild or player) carries. */
interface DossierCounts {
  readonly battles_fought: number;
  readonly our_kills: number;
  readonly their_kills: number;
}

/**
 * The four stat cards of an enemy dossier: battles, kills each way and the K/D between us.
 * The kill cards are toned by side; their labels say which side, so colour is never alone.
 */
export function dossierStats(
  t: (key: TranslationKey) => string,
  dossier: DossierCounts,
  kd: string,
): readonly IntelStatItem[] {
  return [
    { label: t('intel.opponents.battlesFought'), value: dossier.battles_fought },
    { label: t('intel.opponents.ourKills'), value: dossier.our_kills, tone: 'success' },
    { label: t('intel.opponents.theirKills'), value: dossier.their_kills, tone: 'danger' },
    {
      label: t('intel.kd'),
      value: kd,
      tone: dossier.our_kills >= dossier.their_kills ? 'success' : 'danger',
    },
  ];
}

/** One stat card of {@link IntelStats}. */
export interface IntelStatItem {
  readonly label: string;
  readonly value: string | number | null;
  /** Small line under the value: a unit, the sample, or the state in words. */
  readonly hint?: string;
  readonly tone?: StatTone;
  /** Change against the previous period ("+12 pts"); shown with an arrow. */
  readonly delta?: string;
  /** `up`/`down` colour the delta as good or bad news; `neutral` leaves it grey. */
  readonly direction?: 'up' | 'down' | 'neutral';
  /** Which way the number moved, for the arrow; defaults to `direction`. */
  readonly moved?: 'up' | 'down' | 'flat';
}

/**
 * A row of stat cards in the Finance / Splits style: quiet 14px label, 28px figure, 13px hint.
 *
 * Colour is only ever a second signal: a toned value always has its state in the hint, and a delta
 * carries an arrow plus a screen-reader word. The grid wraps from four across to two on a phone.
 *
 * Local to Intel because `app-summary-band` is a compact hairline strip, while the designed
 * officer pages show separate cards.
 */
@Component({
  selector: 'app-intel-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr));
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    @media (min-width: 48rem) {
      .stats {
        grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
        gap: 1rem;
      }
    }
    .stat {
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
      min-width: 0;
      padding: 1.125rem 1.25rem;
      border: 1px solid var(--color-card-border, var(--color-border));
      border-radius: var(--radius-stat, var(--radius-cards));
      background: var(--color-surface);
    }
    @media (min-width: 48rem) {
      .stat {
        padding: 1.375rem;
      }
    }
    .stat__label {
      overflow: hidden;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-md, 0.875rem);
      font-weight: 600;
      line-height: 1.25rem;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .stat__value {
      color: var(--color-text-heading);
      font-size: var(--ui-text-stat, 1.75rem);
      font-variant-numeric: tabular-nums;
      font-weight: 800;
      letter-spacing: -0.01em;
      line-height: 1.15;
      overflow-wrap: anywhere;
    }
    .stat[data-tone='success'] .stat__value { color: var(--color-success); }
    .stat[data-tone='warning'] .stat__value { color: var(--color-warning); }
    .stat[data-tone='danger'] .stat__value { color: var(--color-error); }
    .stat[data-tone='primary'] .stat__value { color: var(--color-primary-text, var(--color-primary)); }
    .stat__hint {
      color: var(--color-text-tertiary);
      font-size: var(--ui-text-sm, 0.8125rem);
      font-weight: 500;
      line-height: 1.125rem;
    }
    .stat__delta {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 0.8125rem);
      font-variant-numeric: tabular-nums;
      font-weight: 700;
      line-height: 1.125rem;
    }
    .stat__delta[data-direction='up'] { color: var(--color-success); }
    .stat__delta[data-direction='down'] { color: var(--color-error); }
  `,
  template: `
    <ul class="stats" role="list" [attr.aria-label]="ariaLabel() || null">
      @for (item of items(); track item.label) {
        <li class="stat" [attr.data-tone]="item.tone ?? 'default'">
          <span class="stat__label">{{ item.label }}</span>
          <span class="stat__value">{{ item.value !== null && item.value !== undefined && item.value !== '' ? item.value : '—' }}</span>
          @if (item.delta) {
            <span class="stat__delta" [attr.data-direction]="item.direction ?? 'neutral'">
              <span aria-hidden="true">{{ arrow(item) }}</span>
              {{ item.delta }}
              @if (deltaLabel()) {
                <span class="sr-only">{{ deltaLabel() }}</span>
              }
            </span>
          }
          @if (item.hint) {
            <span class="stat__hint">{{ item.hint }}</span>
          }
        </li>
      }
    </ul>
  `,
})
export class IntelStats {
  readonly items = input.required<readonly IntelStatItem[]>();
  /** Accessible name of the list ("Key figures"). */
  readonly ariaLabel = input('');
  /** Words read after a delta ("vs previous period"), so the figure is not context-free. */
  readonly deltaLabel = input('');

  protected arrow(item: IntelStatItem): string {
    const moved = item.moved ?? (item.direction === 'neutral' ? undefined : item.direction);
    return moved === 'up' ? '▲' : moved === 'down' ? '▼' : '';
  }
}
