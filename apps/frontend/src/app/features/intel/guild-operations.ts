import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelPeriodView, ReportOperations } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { IntelFormat } from './intel-format';

interface RoleCoverageRow {
  readonly role: string;
  readonly needed: number;
  readonly filled: number;
}

/**
 * Event operations over the members' period: signups against the seats events called for, the
 * roles left short, and who signed up for nothing. Officer-only (`intel.report.view`); read from
 * the guild report, which the server caches.
 */
@Component({
  selector: 'app-guild-operations',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, StatusChip, SummaryBand],
  template: `
    @if (ops(); as o) {
      <section class="flex flex-col gap-4" aria-labelledby="intel-ops-title">
        <h2 class="eyebrow" id="intel-ops-title">{{ t('intel.ops.title') }}</h2>
        <app-summary-band [ariaLabel]="t('intel.ops.title')" [items]="summary()" />
        <div class="grid gap-4 lg:grid-cols-2">
          <section class="card p-4" aria-labelledby="intel-ops-roles">
            <h3 class="text-sm font-medium" id="intel-ops-roles">{{ t('intel.roleCoverage') }}</h3>
            @if (roleRows().length > 0) {
              <div class="mt-2 overflow-x-auto">
                <table class="table">
                  <thead>
                    <tr>
                      <th scope="col">{{ t('common.role') }}</th>
                      <th scope="col" class="text-right">{{ t('guild.roster.roleNeeded') }}</th>
                      <th scope="col" class="text-right">{{ t('guild.roster.roleFilled') }}</th>
                      <th scope="col">{{ t('common.status') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of roleRows(); track row.role) {
                      <tr>
                        <td>{{ row.role }}</td>
                        <td class="mono text-right">{{ fmt.int(row.needed) }}</td>
                        <td class="mono text-right">{{ fmt.int(row.filled) }}</td>
                        <td>
                          @if (row.filled < row.needed) {
                            <app-status-chip
                              value="short"
                              [toneOverride]="'warning'"
                              [label]="t('guild.roster.shortBy', { count: row.needed - row.filled })"
                            />
                          } @else {
                            <app-status-chip value="covered" [toneOverride]="'success'" [label]="t('guild.roster.covered')" />
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else {
              <app-empty-state compact [message]="t('intel.ops.noEvents')" />
            }
          </section>

          <section class="card p-4" aria-labelledby="intel-ops-inactive">
            <h3 class="text-sm font-medium" id="intel-ops-inactive">{{ t('guild.roster.inactive') }}</h3>
            @if (o.inactive_members.length > 0) {
              <ul class="mt-3 flex flex-wrap gap-2">
                @for (name of o.inactive_members; track name) {
                  <li class="chip chip--neutral">{{ name }}</li>
                }
              </ul>
            } @else {
              <app-empty-state compact [message]="t('intel.allActive')" />
            }
          </section>
        </div>
      </section>
    }
  `,
})
export class GuildOperations {
  private readonly intel = inject(IntelService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);

  /** The period the members table resolved; operations are read over the same window. */
  readonly period = input.required<IntelPeriodView>();

  protected readonly ops = signal<ReportOperations | null>(null);
  private requestId = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  protected readonly summary = computed<readonly SummaryItem[]>(() => {
    const o = this.ops();
    if (!o) return [];
    const f = this.fmt;
    return [
      { label: this.t('intel.ops.events'), value: f.int(o.events_total), hint: this.t('intel.ops.eventsHint', { n: f.int(o.events_finished) }) },
      {
        label: this.t('intel.fillRate'),
        value: f.pct(o.slots > 0 ? o.fill_rate : null),
        hint: `${f.int(o.attendance)} / ${f.int(o.slots)} ${this.t('intel.seats')}`,
        tone: o.slots === 0 ? 'default' : o.fill_rate >= 80 ? 'success' : 'warning',
      },
      {
        label: this.t('guild.roster.ctaRate'),
        value: f.pct(o.events_total > 0 ? o.cta_rate : null),
        hint: `${f.int(o.call_to_arms)} ${this.t('events.call_to_arms')}`,
      },
      { label: this.t('guild.roster.inactive'), value: f.int(o.inactive_members.length), hint: this.t('intel.ops.inactiveHint', { n: f.int(o.roster) }) },
    ];
  });

  protected readonly roleRows = computed<RoleCoverageRow[]>(() => {
    const o = this.ops();
    if (!o) return [];
    const names = new Set([...Object.keys(o.role_need), ...Object.keys(o.role_fill)]);
    return [...names]
      .map((name) => ({ role: name.replace(/_/g, ' '), needed: o.role_need[name] ?? 0, filled: o.role_fill[name] ?? 0 }))
      .filter((row) => row.needed > 0 || row.filled > 0)
      .sort((a, b) => b.needed - a.needed);
  });

  constructor() {
    effect(() => {
      const period = this.period();
      untracked(() => void this.load(period));
    });
  }

  private async load(period: IntelPeriodView): Promise<void> {
    const id = ++this.requestId;
    try {
      const report = await firstValueFrom(this.intel.report(period.from ?? undefined, period.to));
      if (id === this.requestId) this.ops.set(report.operations);
    } catch {
      // Secondary panel: on failure it stays hidden rather than competing with the table's error.
      if (id === this.requestId) this.ops.set(null);
    }
  }
}
