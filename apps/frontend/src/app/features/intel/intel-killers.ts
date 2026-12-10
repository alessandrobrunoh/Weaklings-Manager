import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { IntelKillLedger, IntelKillers } from '../../core/models/api.models';
import { IntelService } from '../../core/services/intel.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { Meter } from '../../shared/components/meter/meter';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { IntelFormat } from './intel-format';
import { IntelPeriod, IntelPeriodState } from './intel-period';

/** One direction of the kill ledger: the killers, their weapons, and the guilds involved. */
@Component({
  selector: 'app-kill-ledger',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Meter, WeaponIcon],
  styleUrls: ['./intel-ui.css'],
  template: `
    <section class="i-card h-full" [attr.aria-labelledby]="id()">
      <div class="i-card__head">
        <div>
          <h2 class="i-card__title" [id]="id()">{{ title() }}</h2>
          <p class="i-card__hint">{{ hint() }}</p>
        </div>
      </div>
      @if (ledger().kills === 0) {
        <p class="i-empty">{{ t('intel.ki.none') }}</p>
      } @else {
        <div class="i-table">
          <table class="table">
            <thead>
              <tr>
                <th scope="col">{{ t('intel.pd.killer') }}</th>
                <th scope="col">{{ t('intel.pd.weapon') }}</th>
                <th scope="col" class="i-num">{{ t('intel.kills') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (killer of ledger().killers; track killer.name) {
                <tr>
                  <th scope="row">
                    <span class="i-name__text">
                      {{ killer.name }}
                      @if (killer.guild_name) {
                        <span class="i-name__sub">{{ killer.guild_name }}</span>
                      }
                    </span>
                  </th>
                  <td>
                    <span class="i-weapon i-muted">
                      <app-weapon-icon size="sm" [weaponKey]="killer.weapon" [fallback]="fmt.weapon(killer.weapon).charAt(0)" />
                      {{ fmt.weapon(killer.weapon) }}
                    </span>
                  </td>
                  <td class="i-num font-bold">{{ fmt.int(killer.kills) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>

        <div class="i-grid i-grid--sm-2 mt-6">
          <div role="group" [attr.aria-labelledby]="id() + '-weapons'">
            <h3 class="i-label" [id]="id() + '-weapons'">{{ t('intel.ki.weapons') }}</h3>
            <div class="i-meters">
              @for (weapon of ledger().weapons; track weapon.weapon) {
                <app-meter
                  [label]="fmt.weapon(weapon.weapon)"
                  [value]="weapon.count"
                  [max]="ledger().weapons[0].count"
                  [display]="fmt.int(weapon.count)"
                  [tone]="tone()"
                />
              } @empty {
                <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
              }
            </div>
          </div>
          <div role="group" [attr.aria-labelledby]="id() + '-guilds'">
            <h3 class="i-label" [id]="id() + '-guilds'">{{ guildsTitle() }}</h3>
            <div class="i-meters">
              @for (guild of ledger().guilds; track guild.name) {
                <app-meter
                  [label]="guild.name"
                  [value]="guild.kills"
                  [max]="ledger().guilds[0].kills"
                  [display]="fmt.int(guild.kills)"
                  [tone]="tone()"
                />
              } @empty {
                <p class="i-empty">{{ t('intel.pd.nothing') }}</p>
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
  styleUrls: ['./intel-ui.css'],
  template: `
    <div class="i-page">
      @if (showPeriod()) {
        <div class="i-toolbar">
          <app-intel-period />
        </div>
      }
      @if (data(); as d) {
        <div class="i-grid i-grid--2" [attr.aria-busy]="loading()" [class.i-busy]="loading()">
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

  /** False when embedded under a page that already shows the period selector. */
  readonly showPeriod = input(true);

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
