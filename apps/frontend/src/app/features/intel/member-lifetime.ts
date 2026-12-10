import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { IntelLifetimeMedians, IntelMemberLifetime } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Meter } from '../../shared/components/meter/meter';
import { IntelFormat } from './intel-format';

type HeadlineKey = 'pve' | 'gathering' | 'crafting' | 'fishing' | 'farming';

const HEADLINES: readonly { key: HeadlineKey; label: TranslationKey }[] = [
  { key: 'pve', label: 'intel.life.pve' },
  { key: 'gathering', label: 'intel.life.gathering' },
  { key: 'crafting', label: 'intel.life.crafting' },
  { key: 'fishing', label: 'intel.life.fishing' },
  { key: 'farming', label: 'intel.life.farming' },
];

const PVE_PARTS: readonly { key: keyof IntelMemberLifetime['pve']; label: TranslationKey }[] = [
  { key: 'outlands', label: 'intel.life.pve.outlands' },
  { key: 'royal', label: 'intel.life.pve.royal' },
  { key: 'avalon', label: 'intel.life.pve.avalon' },
  { key: 'corrupted_dungeon', label: 'intel.life.pve.corrupted' },
  { key: 'hellgate', label: 'intel.life.pve.hellgate' },
  { key: 'mists', label: 'intel.life.pve.mists' },
];

const GATHERING_PARTS: readonly { key: keyof IntelMemberLifetime['gathering']; label: TranslationKey }[] = [
  { key: 'fiber', label: 'intel.life.res.fiber' },
  { key: 'hide', label: 'intel.life.res.hide' },
  { key: 'ore', label: 'intel.life.res.ore' },
  { key: 'rock', label: 'intel.life.res.rock' },
  { key: 'wood', label: 'intel.life.res.wood' },
];

export interface LifetimeRow {
  key: HeadlineKey;
  label: TranslationKey;
  value: number;
  median: number | null;
  /** `value / median`, rounded to one decimal; null without a positive median. */
  times: number | null;
}

/** One row per headline figure, with the guild median beside it. */
export function lifetimeRows(life: IntelMemberLifetime, medians: IntelLifetimeMedians | null): LifetimeRow[] {
  return HEADLINES.map(({ key, label }) => {
    const value = key === 'pve' ? life.pve.total : key === 'gathering' ? life.gathering.total : life[key];
    const median = medians ? medians[key] : null;
    const times = median && median > 0 ? Math.round((value / median) * 10) / 10 : null;
    return { key, label, value, median, times };
  });
}

/** Non-zero parts, largest first. */
export function parts<T extends string>(
  values: Readonly<Record<T, number>>,
  defs: readonly { key: T; label: TranslationKey }[],
): { label: TranslationKey; value: number }[] {
  return defs
    .map(({ key, label }) => ({ label, value: values[key] }))
    .filter((part) => part.value > 0)
    .sort((a, b) => b.value - a.value);
}

/**
 * A member's lifetime fame outside PvP, from Albion's guild member list: the five headline
 * figures against the guild's median member, then where the PvE and gathering fame comes from.
 */
@Component({
  selector: 'app-member-lifetime',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Meter],
  styleUrls: ['./intel-ui.css'],
  template: `
    <section class="i-card" aria-labelledby="intel-life">
      <div class="i-card__head">
        <div>
          <h2 class="i-card__title" id="intel-life">{{ t('intel.life.title') }}</h2>
          <p class="i-card__hint">{{ hint() }}</p>
        </div>
      </div>
      @if (lifetime(); as life) {
        <div class="i-grid i-grid--3">
          <div class="i-table">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col"><span class="sr-only">{{ t('intel.patterns.factor') }}</span></th>
                  <th scope="col" class="i-num">{{ t('intel.life.member') }}</th>
                  <th scope="col" class="i-num">{{ t('intel.life.median') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (row of rows(); track row.key) {
                  <tr>
                    <th scope="row">{{ t(row.label) }}</th>
                    <td class="i-num font-semibold">{{ row.value > 0 ? fmt.compact(row.value) : '—' }}</td>
                    <td class="i-num i-muted">
                      {{ row.median === null ? '—' : fmt.compact(row.median) }}
                      @if (row.times !== null && row.value > 0) {
                        <span class="ml-1 text-xs">{{ t('intel.life.times', { n: fmt.dec(row.times, 1) }) }}</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>

          <div aria-labelledby="intel-life-pve" role="group">
            <h3 class="i-label" id="intel-life-pve">{{ t('intel.life.pveWhere') }}</h3>
            @if (pveParts().length === 0) {
              <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
            } @else {
              <div class="i-meters">
                @for (part of pveParts(); track part.label) {
                  <app-meter
                    [label]="t(part.label)"
                    [value]="part.value"
                    [max]="pveParts()[0].value"
                    [display]="share(part.value, life.pve.total)"
                    tone="primary"
                  />
                }
              </div>
            }
          </div>

          <div aria-labelledby="intel-life-gathering" role="group">
            <h3 class="i-label" id="intel-life-gathering">{{ t('intel.life.gatheringWhat') }}</h3>
            @if (gatheringParts().length === 0) {
              <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
            } @else {
              <div class="i-meters">
                @for (part of gatheringParts(); track part.label) {
                  <app-meter
                    [label]="t(part.label)"
                    [value]="part.value"
                    [max]="gatheringParts()[0].value"
                    [display]="fmt.compact(part.value)"
                    tone="primary"
                  />
                }
              </div>
            }
          </div>
        </div>
      } @else {
        <p class="i-empty">{{ t('intel.life.none') }}</p>
      }
    </section>
  `,
})
export class MemberLifetime {
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);

  readonly lifetime = input<IntelMemberLifetime | null | undefined>(null);
  readonly medians = input<IntelLifetimeMedians | null | undefined>(null);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  protected readonly rows = computed(() => {
    const life = this.lifetime();
    return life ? lifetimeRows(life, this.medians() ?? null) : [];
  });

  protected readonly pveParts = computed(() => {
    const life = this.lifetime();
    return life ? parts(life.pve, PVE_PARTS) : [];
  });

  protected readonly gatheringParts = computed(() => {
    const life = this.lifetime();
    return life ? parts(life.gathering, GATHERING_PARTS) : [];
  });

  protected readonly hint = computed(() => {
    const life = this.lifetime();
    const members = this.medians()?.members ?? 0;
    if (!life) return this.t('intel.life.hintNone');
    return this.t('intel.life.hint', { date: this.fmt.date(life.fetched_at), members });
  });

  protected share(value: number, total: number): string {
    return total > 0 ? this.fmt.pct((value / total) * 100) : '—';
  }
}
