import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelPeriodView, ReportOperations } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { RoleTag, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { IntelFormat } from './intel-format';
import { IntelStats, type IntelStatItem } from './intel-stats';

interface RoleCoverageRow {
  /** Role key as the backend sends it (`battle_mount`). */
  readonly key: string;
  /** Whether the key is a known build role, shown as a role tag. */
  readonly known: boolean;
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
  imports: [EmptyState, IntelStats, RoleTag, StatusChip],
  styleUrls: ['./intel-ui.css'],
  template: `
    @if (ops(); as o) {
      <section class="i-section" aria-labelledby="intel-ops-title">
        <div class="i-section__head">
          <h2 class="i-section__title" id="intel-ops-title">{{ t('intel.ops.title') }}</h2>
        </div>
        <app-intel-stats [ariaLabel]="t('intel.ops.title')" [items]="summary()" />
        <div class="i-grid i-grid--2">
          <section class="i-card" aria-labelledby="intel-ops-roles">
            <div class="i-card__head">
              <h3 class="i-card__title" id="intel-ops-roles">{{ t('intel.roleCoverage') }}</h3>
            </div>
            @if (roleRows().length > 0) {
              <div class="i-table">
                <table class="table">
                  <thead>
                    <tr>
                      <th scope="col">{{ t('common.role') }}</th>
                      <th scope="col" class="i-num">{{ t('guild.roster.roleNeeded') }}</th>
                      <th scope="col" class="i-num">{{ t('guild.roster.roleFilled') }}</th>
                      <th scope="col">{{ t('common.status') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of roleRows(); track row.key) {
                      <tr>
                        <th scope="row">
                          @if (row.known) {
                            <app-role-tag [role]="observed(row.key)" />
                          } @else {
                            <span class="capitalize">{{ row.role }}</span>
                          }
                        </th>
                        <td class="i-num">{{ fmt.int(row.needed) }}</td>
                        <td class="i-num">{{ fmt.int(row.filled) }}</td>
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

          <section class="i-card" aria-labelledby="intel-ops-inactive">
            <div class="i-card__head">
              <h3 class="i-card__title" id="intel-ops-inactive">{{ t('guild.roster.inactive') }}</h3>
            </div>
            @if (o.inactive_members.length > 0) {
              <ul class="i-chips">
                @for (name of o.inactive_members; track name) {
                  <li class="chip">{{ name }}</li>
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

  protected readonly observed = toObservedRole;

  protected readonly summary = computed<readonly IntelStatItem[]>(() => {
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
      .map((name) => ({
        key: name,
        known: toObservedRole(name) !== 'unknown',
        role: name.replace(/_/g, ' '),
        needed: o.role_need[name] ?? 0,
        filled: o.role_fill[name] ?? 0,
      }))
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
