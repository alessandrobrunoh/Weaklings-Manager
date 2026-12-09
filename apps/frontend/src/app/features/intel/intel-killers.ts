import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelKillLedger, IntelKillers } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { Meter } from '../../shared/components/meter/meter';
import { IntelFormat } from './intel-format';
import { IntelPeriod, IntelPeriodState } from './intel-period';

/** One direction of the kill ledger: the killers, their weapons, and the guilds involved. */
@Component({
  selector: 'app-kill-ledger',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Meter],
  template: `
    <section class="card p-4" [attr.aria-labelledby]="id()">
      <h2 class="eyebrow" [id]="id()">{{ title() }}</h2>
      <p class="mb-3 mt-1 text-xs" style="color: var(--color-text-secondary)">{{ hint() }}</p>
      @if (ledger().kills === 0) {
        <p class="text-sm" style="color: var(--color-text-secondary)">{{ t('intel.ki.none') }}</p>
      } @else {
        <div class="overflow-x-auto">
          <table class="table">
            <thead>
              <tr>
                <th scope="col">{{ t('intel.pd.killer') }}</th>
                <th scope="col">{{ t('intel.pd.weapon') }}</th>
                <th scope="col" class="text-right">{{ t('intel.kills') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (killer of ledger().killers; track killer.name) {
                <tr>
                  <th scope="row" class="font-medium">
                    {{ killer.name }}
                    @if (killer.guild_name) {
                      <span class="ml-1 text-xs font-normal" style="color: var(--color-text-tertiary)">{{ killer.guild_name }}</span>
                    }
                  </th>
                  <td>{{ fmt.weapon(killer.weapon) }}</td>
                  <td class="mono text-right">{{ fmt.int(killer.kills) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>

        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          <div role="group" [attr.aria-labelledby]="id() + '-weapons'">
            <h3 class="mb-2 text-sm font-medium" [id]="id() + '-weapons'">{{ t('intel.ki.weapons') }}</h3>
            <div class="space-y-2">
              @for (weapon of ledger().weapons; track weapon.weapon) {
                <app-meter
                  [label]="fmt.weapon(weapon.weapon)"
                  [value]="weapon.count"
                  [max]="ledger().weapons[0].count"
                  [display]="fmt.int(weapon.count)"
                  [tone]="tone()"
                />
              } @empty {
                <p class="text-sm" style="color: var(--color-text-secondary)">{{ t('intel.pd.nothing') }}</p>
              }
            </div>
          </div>
          <div role="group" [attr.aria-labelledby]="id() + '-guilds'">
            <h3 class="mb-2 text-sm font-medium" [id]="id() + '-guilds'">{{ guildsTitle() }}</h3>
            <div class="space-y-2">
              @for (guild of ledger().guilds; track guild.name) {
                <app-meter
                  [label]="guild.name"
                  [value]="guild.kills"
                  [max]="ledger().guilds[0].kills"
                  [display]="fmt.int(guild.kills)"
                  [tone]="tone()"
                />
              } @empty {
                <p class="text-sm" style="color: var(--color-text-secondary)">{{ t('intel.pd.nothing') }}</p>
              }
            </div>
          </div>
        </div>
      }
    </section>
  `,
})
export class KillLedger {
  private readonly translate = inject(TranslateService);
  protected readonly fmt = inject(IntelFormat);

  readonly ledger = input.required<IntelKillLedger>();
  readonly id = input.required<string>();
  readonly title = input.required<string>();
  readonly hint = input.required<string>();
  readonly guildsTitle = input.required<string>();
  readonly tone = input<'primary' | 'danger'>('primary');

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);
}

/**
 * Who kills us and whom we kill over the selected period, from the stored kills of our fights.
 * The killer is whoever dealt the most damage on the killing side, not the last hit.
 */
@Component({
  selector: 'app-intel-killers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorState, IntelPeriod, KillLedger, Loading],
  template: `
    <div class="flex flex-col gap-4">
      <app-intel-period />
      @if (data(); as d) {
        <div class="grid gap-4 lg:grid-cols-2" [attr.aria-busy]="loading()" [class.opacity-60]="loading()">
          <app-kill-ledger
            id="intel-ki-against"
            [ledger]="d.against_us"
            [title]="t('intel.ki.againstUs')"
            [hint]="t('intel.ki.againstUsHint', { n: d.against_us.kills })"
            [guildsTitle]="t('intel.ki.killerGuilds')"
            tone="danger"
          />
          <app-kill-ledger
            id="intel-ki-by"
            [ledger]="d.by_us"
            [title]="t('intel.ki.byUs')"
            [hint]="t('intel.ki.byUsHint', { n: d.by_us.kills })"
            [guildsTitle]="t('intel.ki.victimGuilds')"
          />
        </div>
      } @else if (failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      } @else {
        <app-loading [label]="t('common.loading')" />
      }
    </div>
  `,
})
export class IntelKillersPanel {
  private readonly intel = inject(IntelService);
  private readonly translate = inject(TranslateService);
  protected readonly period = inject(IntelPeriodState);

  protected readonly data = signal<IntelKillers | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private requestId = 0;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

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
      const killers = await firstValueFrom(this.intel.killers(query));
      if (id === this.requestId) this.data.set(killers);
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
