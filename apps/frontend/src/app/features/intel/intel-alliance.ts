import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelAlliance, IntelAllianceGuild } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { Meter } from '../../shared/components/meter/meter';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { SummaryBand, type SummaryItem } from '../../shared/components/summary-band/summary-band';
import { IntelFormat } from './intel-format';
import { IntelPeriod, IntelPeriodState } from './intel-period';

/**
 * Intel alliance: how much each guild of our side weighs, and whether we do better together.
 *
 * A guild is on our side when the battle marked it friendly (own guild plus configured allies,
 * or every member guild for an alliance tenant). "Together" means two or more of those guilds
 * fought the same fight.
 */
@Component({
  selector: 'app-intel-alliance',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, DataTableCell, EmptyState, ErrorState, IntelPeriod, Loading, Meter, PageStack, SummaryBand],
  template: `
    <app-page-stack>
      <app-intel-period />
      @if (data(); as d) {
        @if (d.fights === 0) {
          <app-empty-state icon="users" [message]="t('intel.al.empty')" />
        } @else {
          <div class="flex flex-col gap-4" [attr.aria-busy]="loading()" [class.opacity-60]="loading()">
            <app-summary-band [ariaLabel]="t('intel.al.kpisAria')" [items]="summary()" />
            <p class="text-sm" style="color: var(--color-text-secondary)">{{ answer() }}</p>

            <section class="card p-4" aria-labelledby="intel-al-weight">
              <h2 class="eyebrow" id="intel-al-weight">{{ t('intel.al.weight') }}</h2>
              <p class="mb-3 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ t('intel.al.weightHint') }}</p>
              <div class="grid gap-4 sm:grid-cols-2">
                <div role="group" aria-labelledby="intel-al-players">
                  <h3 class="mb-2 text-sm font-medium" id="intel-al-players">{{ t('intel.al.playerShare') }}</h3>
                  @for (guild of d.guilds; track guild.name) {
                    <app-meter
                      [label]="guild.name"
                      [value]="guild.player_share ?? 0"
                      [display]="fmt.pct(guild.player_share)"
                      [tone]="guild.own ? 'primary' : 'neutral'"
                    />
                  }
                </div>
                <div role="group" aria-labelledby="intel-al-kills">
                  <h3 class="mb-2 text-sm font-medium" id="intel-al-kills">{{ t('intel.al.killShare') }}</h3>
                  @for (guild of d.guilds; track guild.name) {
                    <app-meter
                      [label]="guild.name"
                      [value]="guild.kill_share ?? 0"
                      [display]="fmt.pct(guild.kill_share)"
                      [tone]="guild.own ? 'primary' : 'neutral'"
                    />
                  }
                </div>
              </div>
            </section>

            <app-data-table
              [columns]="columns"
              [rows]="d.guilds"
              [trackBy]="trackGuild"
              emptyIcon="users"
              [emptyLabel]="'intel.al.empty'"
            >
              <ng-template dataTableCell="name" let-row>
                <span class="font-medium">{{ row.name }}</span>
                @if (row.own) {
                  <span class="chip chip--info ml-2">{{ t('intel.al.own') }}</span>
                }
              </ng-template>
              <ng-template dataTableCell="fights" let-row>
                <span class="mono">{{ fmt.int(row.fights) }}</span>
              </ng-template>
              <ng-template dataTableCell="win_rate" let-row>
                <span class="mono">{{ fmt.pct(row.win_rate) }}</span>
              </ng-template>
              <ng-template dataTableCell="avg_players" let-row>
                <span class="mono">{{ fmt.dec(row.avg_players, 1) }}</span>
              </ng-template>
              <ng-template dataTableCell="kills" let-row>
                <span class="mono">{{ fmt.int(row.kills) }}</span>
              </ng-template>
              <ng-template dataTableCell="deaths" let-row>
                <span class="mono">{{ fmt.int(row.deaths) }}</span>
              </ng-template>
              <ng-template dataTableCell="kill_fame" let-row>
                <span class="mono">{{ fmt.compact(row.kill_fame) }}</span>
              </ng-template>
            </app-data-table>
          </div>
        }
      } @else if (failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      } @else {
        <app-loading [label]="t('common.loading')" />
      }
    </app-page-stack>
  `,
})
export class IntelAlliancePage {
  private readonly intel = inject(IntelService);
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);
  protected readonly period = inject(IntelPeriodState);

  protected readonly data = signal<IntelAlliance | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private requestId = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  protected readonly summary = computed<readonly SummaryItem[]>(() => {
    const d = this.data();
    if (!d) return [];
    const f = this.fmt;
    return [
      { label: this.t('intel.al.guilds'), value: f.int(d.guilds.length), hint: this.t('intel.al.guildsHint', { n: f.int(d.fights) }) },
      { label: this.t('intel.al.together'), value: f.pct(d.together.win_rate), hint: this.t('intel.al.recordHint', { n: f.int(d.together.fights), w: f.int(d.together.wins) }) },
      { label: this.t('intel.al.alone'), value: f.pct(d.alone.win_rate), hint: this.t('intel.al.recordHint', { n: f.int(d.alone.fights), w: f.int(d.alone.wins) }) },
    ];
  });

  /** The page's one-line answer: together versus alone, or why there is nothing to compare. */
  protected readonly answer = computed(() => {
    const d = this.data();
    if (!d) return '';
    if (d.together.win_rate === null || d.alone.win_rate === null) {
      return this.t('intel.al.noComparison');
    }
    return this.t('intel.al.answer', {
      together: this.fmt.pct(d.together.win_rate),
      alone: this.fmt.pct(d.alone.win_rate),
    });
  });

  protected readonly columns: readonly DataTableColumn<IntelAllianceGuild>[] = [
    { key: 'name', label: 'intel.al.guild', searchable: true, sortable: true, accessor: (r) => r.name },
    { key: 'fights', label: 'intel.fights', sortable: true, accessor: (r) => r.fights, align: 'right' },
    { key: 'win_rate', label: 'intel.winRate', sortable: true, accessor: (r) => r.win_rate ?? -1, align: 'right' },
    { key: 'avg_players', label: 'intel.al.avgPlayers', sortable: true, accessor: (r) => r.avg_players, align: 'right' },
    { key: 'kills', label: 'intel.kills', sortable: true, accessor: (r) => r.kills, align: 'right' },
    { key: 'deaths', label: 'intel.col.deaths', sortable: true, accessor: (r) => r.deaths, align: 'right' },
    { key: 'kill_fame', label: 'intel.killFame', sortable: true, accessor: (r) => r.kill_fame, align: 'right' },
  ];

  protected readonly trackGuild = (row: IntelAllianceGuild): unknown => row.name;

  constructor() {
    effect(() => {
      const query = this.period.query();
      untracked(() => void this.load(query));
    });
  }

  protected reload(): void {
    void this.load(this.period.query());
  }

  private async load(query: ReturnType<IntelPeriodState['query']>): Promise<void> {
    const id = ++this.requestId;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const alliance = await firstValueFrom(this.intel.alliance(query));
      if (id === this.requestId) this.data.set(alliance);
    } catch {
      if (id === this.requestId) {
        this.failed.set(true);
        this.data.set(null);
      }
    } finally {
      if (id === this.requestId) this.loading.set(false);
    }
  }
}
