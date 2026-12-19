import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionLinkStatus,
  BalanceSummary,
  BattleSummary,
  PaginatedData,
  ProgressionMeView,
  RegearBudgetSummary,
  SiphonedEntryView,
  SiphonedPlayerBalance,
  TransactionView,
  UserMetrics,
  UserWeapon,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { Stat, SummaryBand } from '../../shared/components/summary-band/summary-band';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { ProfileAchievementsPanel } from './profile-achievements-panel';
import { ProfileHeader, type ProfileHeaderFacts } from './profile-header';
import { SETTINGS_URL, WHAT_I_PLAY_URL } from './profile-routes';

/** Main weapons shown as icons on the "What I play" card. */
const MAIN_ICON_LIMIT = 6;
/** Battles listed on the "Last battles" card. */
const RECENT_BATTLES = 3;

function emptyPaginated<T>(): PaginatedData<T> {
  return { items: [], total_items: 0, total_pages: 0, current_page: 1, limit: 50 };
}

/**
 * Profile (`/profile`): the member's own overview. The header carries guild rank, level, role and
 * three headline stats; the body shows achievements, activity (attendance, regear budget, loot
 * splits), the bank and siphoned ledgers and recorded battles; the side column summarises what
 * the member plays, their season and their last battles. `#ledgers` and `#battles` are anchors
 * for the old `?tab=` links.
 */
@Component({
  selector: 'app-profile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DataTable,
    DataTableCell,
    DecimalPipe,
    ErrorState,
    Icon,
    Loading,
    ProfileAchievementsPanel,
    ProfileHeader,
    RouterLink,
    Stat,
    StatusChip,
    SummaryBand,
    WeaponIcon,
  ],
  template: `
    <app-profile-header active="overview" [facts]="facts()" />

    @if (loading()) {
      <app-loading variant="detail" [label]="t('common.loading')" />
    } @else if (loadFailed()) {
      <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else {
      <div class="pf">
        <div class="pf__main">
          @if (profile()?.user_id; as ownUserId) {
            <app-profile-achievements-panel [userId]="ownUserId" />
          }

          <!-- Activity -->
          @if (userMetrics(); as m) {
            <section class="pf-section" aria-labelledby="profile-activity-title">
              <h2 class="pf-section__title" id="profile-activity-title">{{ t('profile.activity.title') }}</h2>
              <div class="activity">
                <section class="panel" aria-labelledby="profile-attendance-title">
                  <h3 class="panel__title" id="profile-attendance-title">{{ t('settings.presence.title') }}</h3>
                  <div class="metric">
                    <span class="metric__value num">{{ m.attendance_rate | number: '1.0-0' }}%</span>
                    <span class="metric__hint">
                      {{ t('settings.presence.eventsCount', { attended: m.events_attended, total: m.events_total }) }}
                    </span>
                  </div>
                  <div
                    class="bar"
                    role="progressbar"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    [attr.aria-valuenow]="clampPercent(m.attendance_rate)"
                    [attr.aria-label]="t('settings.presence.title')"
                  >
                    <span class="bar__fill bar__fill--info" [style.width.%]="clampPercent(m.attendance_rate)"></span>
                  </div>
                  @if (m.attendance_streak > 0) {
                    <p class="panel__hint">{{ t('settings.presence.streak', { count: m.attendance_streak }) }}</p>
                  }
                  @if (m.next_event_title) {
                    <p class="panel__hint">{{ t('settings.presence.next', { title: m.next_event_title }) }}</p>
                  }
                </section>

                <section class="panel" aria-labelledby="profile-regear-title">
                  <h3 class="panel__title" id="profile-regear-title">{{ t('regears.title') }}</h3>
                  <div class="metric">
                    <span class="metric__value num">{{ budget()?.weekly_balance ?? 0 }} / {{ budget()?.weekly_cap ?? 0 }}</span>
                    <span class="metric__hint">{{ t('regears.budget.weekly') }}</span>
                  </div>
                  <div
                    class="bar"
                    role="progressbar"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    [attr.aria-valuenow]="regearWeeklyPercent()"
                    [attr.aria-label]="t('regears.budget.weekly')"
                  >
                    <span class="bar__fill bar__fill--warning" [style.width.%]="regearWeeklyPercent()"></span>
                  </div>
                  <div class="metric">
                    <span class="metric__value metric__value--sm num">{{ budget()?.bonus_balance ?? 0 }} / {{ budget()?.bonus_cap ?? 0 }}</span>
                    <span class="metric__hint">{{ t('regears.budget.bonus') }}</span>
                  </div>
                  <div
                    class="bar"
                    role="progressbar"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    [attr.aria-valuenow]="regearBonusPercent()"
                    [attr.aria-label]="t('regears.budget.bonus')"
                  >
                    <span class="bar__fill bar__fill--success" [style.width.%]="regearBonusPercent()"></span>
                  </div>
                  <dl class="facts">
                    <div><dt>{{ t('regears.status.approved') }}</dt><dd class="num">{{ m.regears_approved }}</dd></div>
                    <div><dt>{{ t('regears.status.pending') }}</dt><dd class="num">{{ m.regears_pending }}</dd></div>
                    <div><dt>{{ t('regears.stat.totalReimbursed') }}</dt><dd class="num">{{ formatAmount(m.regear_silver) }}</dd></div>
                  </dl>
                </section>

                <section class="panel" aria-labelledby="profile-splits-title">
                  <h3 class="panel__title" id="profile-splits-title">{{ t('splits.title') }}</h3>
                  <div class="metric">
                    <span class="metric__value metric__value--success num">{{ formatAmount(m.split_earnings) }}</span>
                    <span class="metric__hint">{{ t('intel.splitEarnings') }}</span>
                  </div>
                  <dl class="facts">
                    <div><dt>{{ t('splits.participants') }}</dt><dd class="num">{{ m.splits_joined }}</dd></div>
                    <div><dt>{{ t('settings.splits.average') }}</dt><dd class="num">{{ formatAmount(averageSplitShare()) }}</dd></div>
                    <div>
                      <dt>{{ t('profile.activity.kd') }}</dt>
                      <dd class="num">{{ t('profile.activity.kdValue', { kills: m.kills, deaths: m.deaths, fame: formatCompact(m.kill_fame) }) }}</dd>
                    </div>
                  </dl>
                </section>
              </div>
            </section>
          }

          <!-- Ledgers -->
          <section class="pf-section" id="ledgers" aria-labelledby="profile-ledgers-title">
            <h2 class="pf-section__title" id="profile-ledgers-title">{{ t('profile.tab.ledgers') }}</h2>
            <app-summary-band [ariaLabel]="t('settings.ledger.summary')">
              <app-stat [label]="t('bank.balance.pending')" [value]="formatAmount(balance()?.pending_total ?? 0)" />
              <app-stat [label]="t('bank.balance.requested')" [value]="formatAmount(balance()?.requested_total ?? 0)" />
              <app-stat [label]="t('bank.finance.paidOut')" [value]="formatAmount(withdrawnTotal())" />
              @if (canViewSiphoned) {
                <app-stat [label]="t('bank.finance.siphonedNet')" [value]="formatAmount(siphonedBalance()?.net ?? 0)" />
              }
            </app-summary-band>

            <div class="ledgers">
              <section class="card overflow-hidden p-0" aria-labelledby="profile-transactions-title">
                <h3 class="table-title" id="profile-transactions-title">{{ t('bank.transactions.title') }}</h3>
                <app-data-table [columns]="transactionColumns" [rows]="transactions()" [trackBy]="trackTransaction" [pageSize]="10" urlKey="transactions">
                  <ng-template dataTableCell="status" let-row>
                    <app-status-chip [value]="row.status" />
                  </ng-template>
                  <ng-template dataTableCell="amount" let-row>
                    <span class="num font-semibold" style="color: var(--color-success)">{{ formatAmount(row.amount) }}</span>
                  </ng-template>
                  <ng-template dataTableCell="created_at" let-row>
                    <span class="hint">{{ formatDate(row.created_at) }}</span>
                  </ng-template>
                </app-data-table>
              </section>

              @if (canViewSiphoned) {
              <section class="card overflow-hidden p-0" aria-labelledby="profile-siphoned-title">
                <h3 class="table-title" id="profile-siphoned-title">{{ t('siphoned.title') }}</h3>
                <app-data-table [columns]="siphonedColumns" [rows]="siphonedEntries()" [trackBy]="trackSiphonedEntry" [pageSize]="10" urlKey="siphoned">
                  <ng-template dataTableCell="amount" let-row>
                    <span class="num font-semibold" [style.color]="row.amount >= 0 ? 'var(--color-success)' : 'var(--color-error)'">
                      {{ formatAmount(row.amount) }}
                    </span>
                  </ng-template>
                  <ng-template dataTableCell="occurred_at" let-row>
                    <span class="hint">{{ formatDate(row.occurred_at) }}</span>
                  </ng-template>
                </app-data-table>
              </section>
              }
            </div>
          </section>

          <!-- Battles -->
          <section class="pf-section" id="battles" aria-labelledby="profile-battles-title">
            <div class="pf-section__head">
              <h2 class="pf-section__title" id="profile-battles-title">{{ t('profile.battles.title') }}</h2>
              <span class="chip num">{{ t('profile.battles.recorded', { count: battles().length }) }}</span>
            </div>
            <div class="card overflow-hidden p-0">
              <app-data-table [columns]="battleColumns" [rows]="battles()" [trackBy]="trackBattle" [pageSize]="10" urlKey="battles">
                <ng-template dataTableCell="battle_id" let-row>
                  <a [routerLink]="['/battles', row.battle_id]" class="btn btn--tonal btn--sm num">#{{ row.battle_id }}</a>
                </ng-template>
                <ng-template dataTableCell="start_time" let-row>
                  <span class="hint">{{ formatDate(row.start_time) }}</span>
                </ng-template>
                <ng-template dataTableCell="total_fame" let-row>
                  <span class="num font-semibold" style="color: var(--color-warning)">{{ formatCompact(row.total_fame) }}</span>
                </ng-template>
              </app-data-table>
            </div>
          </section>
        </div>

        <aside class="pf__side" [attr.aria-label]="t('profile.side.label')">
          @if (albionLink() && !albionLink()!.linked) {
            <section class="side-card side-card--notice" aria-labelledby="profile-albion-title">
              <h2 class="side-card__title" id="profile-albion-title">{{ t('season.albion.title') }}</h2>
              <p class="side-card__hint">{{ t('profile.side.albionHint') }}</p>
              <a class="btn btn--primary btn--sm" [routerLink]="settingsUrl">{{ t('season.albion.action') }}</a>
            </section>
          }

          <section class="side-card" aria-labelledby="profile-plays-title">
            <div class="side-card__head">
              <h2 class="side-card__title" id="profile-plays-title">{{ t('profile.tab.play') }}</h2>
              <a class="side-card__link" [routerLink]="playUrl">{{ t('common.edit') }}</a>
            </div>
            @if (mains().length > 0) {
              <ul class="mains">
                @for (weapon of mainIcons(); track weapon.weapon_key) {
                  <li>
                    <app-weapon-icon [weaponKey]="weapon.weapon_key" [alt]="weapon.weapon_name" />
                  </li>
                }
              </ul>
            }
            <p class="side-card__hint">
              @if (mains().length === 0 && canPlayCount() === 0) {
                {{ t('profile.side.playsNone') }}
              } @else {
                {{ t('profile.side.playsSummary', { mains: mains().length, more: canPlayCount() }) }}
              }
            </p>
          </section>

          @if (progression(); as xp) {
            <section class="side-card" aria-labelledby="profile-season-title">
              <div class="side-card__head">
                <h2 class="side-card__title" id="profile-season-title">{{ xp.season?.name || t('profile.xp.title') }}</h2>
                <a class="side-card__link" routerLink="/season">{{ t('profile.side.openSeason') }}</a>
              </div>
              <p class="side-card__big num">{{ t('profile.side.levelXp', { level: xp.level, xp: formatAmount(xp.xp) }) }}</p>
              <div
                class="bar"
                role="progressbar"
                aria-valuemin="0"
                aria-valuemax="100"
                [attr.aria-valuenow]="progressionBarPercent(xp)"
                [attr.aria-label]="t('profile.xp.toNext')"
              >
                <span class="bar__fill bar__fill--warning" [style.width.%]="progressionBarPercent(xp)"></span>
              </div>
              <p class="side-card__hint">
                {{ t('profile.side.toNext', { xp: formatAmount(xp.xp_to_next), level: xp.level + 1 }) }}
                · {{ t('profile.xp.lifetime') }} {{ formatAmount(xp.lifetime_xp) }}
              </p>
              @if (showMultiplier(xp.multiplier)) {
                <span class="chip chip--warning num">{{ t('profile.xp.multiplier') }}: ×{{ formatMultiplier(xp.multiplier) }}</span>
              }
            </section>
          }

          <section class="side-card" aria-labelledby="profile-recent-title">
            <div class="side-card__head">
              <h2 class="side-card__title" id="profile-recent-title">{{ t('profile.side.lastBattles') }}</h2>
              @if (battles().length > recentLimit) {
                <button type="button" class="side-card__link" aria-controls="battles" (click)="scrollTo('battles')">
                  {{ t('profile.side.seeAll') }}
                </button>
              }
            </div>
            @if (recentBattles().length === 0) {
              <p class="side-card__hint">{{ t('profile.side.noBattles') }}</p>
            } @else {
              <ul class="recent">
                @for (battle of recentBattles(); track battle.battle_id) {
                  <li>
                    <a class="recent__row" [routerLink]="['/battles', battle.battle_id]">
                      <span class="recent__icon" aria-hidden="true"><app-icon name="swords" size="1rem" /></span>
                      <span class="recent__text">
                        <span class="recent__title">{{ t('profile.side.battle', { id: battle.battle_id }) }}</span>
                        <span class="recent__meta">
                          {{ formatShortDate(battle.start_time) }} · {{ t('profile.side.battleMeta', { players: battle.total_players, kills: battle.total_kills }) }}
                        </span>
                      </span>
                      @if (outcomeKey(battle); as key) {
                        <span class="recent__outcome" [attr.data-outcome]="battle.outcome">{{ t(key) }}</span>
                      }
                    </a>
                  </li>
                }
              </ul>
            }
          </section>
        </aside>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 2.5rem;
        min-width: 0;
        color: var(--color-text);
      }

      p,
      h2,
      h3,
      ul,
      dl,
      dd {
        margin: 0;
      }

      ul {
        padding: 0;
        list-style: none;
      }

      .pf {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 2.5rem;
      }

      @media (min-width: 64rem) {
        .pf {
          grid-template-columns: minmax(0, 1fr) 21.25rem;
          align-items: start;
        }
      }

      .pf__main,
      .pf__side {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }

      .pf__main {
        gap: 2.5rem;
      }

      .pf__side {
        gap: 1.25rem;
      }

      .pf-section {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        scroll-margin-top: calc(var(--topnav-height, 4.5rem) + 1rem);
      }

      .pf-section__head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }

      .pf-section__title {
        font-size: var(--ui-text-xl);
        font-weight: 700;
      }

      .activity {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
        gap: 1rem;
      }

      .panel,
      .side-card {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        min-width: 0;
        padding: 1.5rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }

      .side-card {
        gap: 1rem;
        padding: 1.75rem;
      }

      .side-card--notice {
        box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-info) 40%, transparent);
      }

      .panel__title,
      .side-card__title {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
      }

      .panel__hint,
      .side-card__hint {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 500;
      }

      .side-card__head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .side-card__link {
        flex-shrink: 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--color-primary);
        font: inherit;
        font-size: var(--ui-text-md);
        font-weight: 600;
        text-decoration: none;
        cursor: pointer;
      }

      .side-card__link:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        border-radius: var(--radius-xs);
      }

      .side-card__link:hover {
        text-decoration: underline;
      }

      .side-card__big {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
      }

      .metric {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.25rem 0.75rem;
      }

      .metric__value {
        font-size: var(--ui-text-stat, 1.75rem);
        font-weight: 800;
      }

      .metric__value--sm {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
      }

      .metric__value--success {
        color: var(--color-success);
      }

      .metric__hint {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .bar {
        height: 0.5rem;
        border-radius: var(--radius-xs);
        background: var(--color-surface-2);
        overflow: hidden;
      }

      .bar__fill {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: var(--color-primary);
      }

      .bar__fill--info {
        background: var(--color-info);
      }

      .bar__fill--warning {
        background: var(--color-warning);
      }

      .bar__fill--success {
        background: var(--color-success);
      }

      .facts {
        display: grid;
        gap: 0.375rem;
        padding-top: 0.75rem;
        border-top: 1px solid var(--color-border);
      }

      .facts div {
        display: flex;
        justify-content: space-between;
        gap: 0.75rem;
        font-size: var(--ui-text-sm);
      }

      .facts dt {
        color: var(--color-text-secondary);
      }

      .facts dd {
        font-weight: 600;
        text-align: right;
      }

      .ledgers {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
        gap: 1rem;
      }

      .table-title {
        padding: 1rem 1.25rem;
        border-bottom: 1px solid var(--color-border);
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
      }

      .mains {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }

      .recent {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }

      .recent__row {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        margin: 0 -0.5rem;
        padding: 0.5rem;
        border-radius: var(--radius-md);
        color: inherit;
        text-decoration: none;
      }

      .recent__row:hover {
        background: var(--color-surface-2);
      }

      .recent__row:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
      }

      .recent__icon {
        display: grid;
        flex-shrink: 0;
        place-items: center;
        width: 2.25rem;
        height: 2.25rem;
        border-radius: var(--radius-sm);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
      }

      .recent__text {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
      }

      .recent__title {
        font-size: var(--ui-text-md);
        font-weight: 600;
      }

      .recent__meta {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .recent__outcome {
        flex-shrink: 0;
        color: var(--color-text-secondary);
        font-size: var(--ui-text-xs);
        font-weight: 700;
      }

      .recent__outcome[data-outcome='victory'] {
        color: var(--color-success);
      }

      .recent__outcome[data-outcome='defeat'] {
        color: var(--color-error);
      }
    `,
  ],
})
export class Profile {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly translate = inject(TranslateService);

  protected readonly playUrl = WHAT_I_PLAY_URL;
  protected readonly settingsUrl = SETTINGS_URL;
  protected readonly recentLimit = RECENT_BATTLES;
  protected readonly profile = this.auth.profile;
  /** Siphoned balances are guild financial data, shown only with `siphoned.view`. */
  protected readonly canViewSiphoned = this.auth.hasPermission('siphoned.view');

  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly balance = signal<BalanceSummary | null>(null);
  protected readonly transactions = signal<TransactionView[]>([]);
  protected readonly siphonedBalance = signal<SiphonedPlayerBalance | null>(null);
  protected readonly siphonedEntries = signal<SiphonedEntryView[]>([]);
  protected readonly battles = signal<BattleSummary[]>([]);
  protected readonly albionLink = signal<AlbionLinkStatus | null>(null);
  protected readonly userMetrics = signal<UserMetrics | null>(null);
  protected readonly budget = signal<RegearBudgetSummary | null>(null);
  protected readonly progression = signal<ProgressionMeView | null>(null);
  protected readonly weapons = signal<UserWeapon[]>([]);

  protected readonly facts = computed<ProfileHeaderFacts>(() => {
    const xp = this.progression();
    const metrics = this.userMetrics();
    const link = this.albionLink();
    return {
      level: xp?.level ?? null,
      guildRank: xp?.guild_rank?.name ?? null,
      role: this.profile()?.highest_role ?? null,
      albionName: link?.linked ? (link.albion_player_name ?? null) : null,
      eventsAttended: metrics?.events_attended ?? null,
      showUpRate: metrics?.attendance_rate ?? null,
      seasonRank: xp?.rank ?? null,
    };
  });

  protected readonly mains = computed(() =>
    this.weapons().filter((weapon) => weapon.proficiency === 'main' && !weapon.locked),
  );
  protected readonly mainIcons = computed(() => this.mains().slice(0, MAIN_ICON_LIMIT));
  protected readonly canPlayCount = computed(
    () => this.weapons().filter((weapon) => weapon.proficiency === 'basic' && !weapon.locked).length,
  );
  protected readonly recentBattles = computed(() =>
    [...this.battles()]
      .sort((a, b) => b.start_time.localeCompare(a.start_time))
      .slice(0, RECENT_BATTLES),
  );

  protected readonly transactionColumns: readonly DataTableColumn<TransactionView>[] = [
    {
      key: 'status',
      label: 'common.status',
      sortable: true,
      accessor: (row) => row.status,
      comparator: (a, b) => a.status.localeCompare(b.status),
    },
    {
      key: 'amount',
      label: 'common.amount',
      sortable: true,
      accessor: (row) => row.amount,
      comparator: (a, b) => a.amount - b.amount,
      align: 'right',
    },
    {
      key: 'type',
      label: 'common.description',
      searchable: true,
      accessor: (row) => row.type,
      comparator: (a, b) => a.type.localeCompare(b.type),
    },
    {
      key: 'created_at',
      label: 'common.date',
      sortable: true,
      accessor: (row) => row.created_at,
      comparator: (a, b) => a.created_at.localeCompare(b.created_at),
    },
  ];

  protected readonly siphonedColumns: readonly DataTableColumn<SiphonedEntryView>[] = [
    {
      key: 'occurred_at',
      label: 'common.date',
      sortable: true,
      accessor: (row) => row.occurred_at,
      comparator: (a, b) => a.occurred_at.localeCompare(b.occurred_at),
    },
    {
      key: 'reason',
      label: 'common.description',
      sortable: true,
      accessor: (row) => row.reason,
      comparator: (a, b) => a.reason.localeCompare(b.reason),
    },
    {
      key: 'amount',
      label: 'common.amount',
      sortable: true,
      accessor: (row) => row.amount,
      comparator: (a, b) => a.amount - b.amount,
      align: 'right',
    },
  ];

  protected readonly battleColumns: readonly DataTableColumn<BattleSummary>[] = [
    {
      key: 'battle_id',
      label: 'events.detail.open_battle',
      sortable: true,
      accessor: (row) => row.battle_id,
      comparator: (a, b) => a.battle_id - b.battle_id,
    },
    {
      key: 'start_time',
      label: 'common.date',
      sortable: true,
      accessor: (row) => row.start_time,
      comparator: (a, b) => a.start_time.localeCompare(b.start_time),
    },
    {
      key: 'total_players',
      label: 'battles.players',
      sortable: true,
      accessor: (row) => row.total_players,
      comparator: (a, b) => a.total_players - b.total_players,
      align: 'right',
    },
    {
      key: 'total_kills',
      label: 'battles.kills',
      sortable: true,
      accessor: (row) => row.total_kills,
      comparator: (a, b) => a.total_kills - b.total_kills,
      align: 'right',
    },
    {
      key: 'total_fame',
      label: 'battles.fame',
      sortable: true,
      accessor: (row) => row.total_fame,
      comparator: (a, b) => a.total_fame - b.total_fame,
      align: 'right',
    },
  ];

  protected readonly trackTransaction = (row: TransactionView): unknown => row.id;
  protected readonly trackSiphonedEntry = (row: SiphonedEntryView): unknown => row.id;
  protected readonly trackBattle = (row: BattleSummary): unknown => row.battle_id;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load().then(() => {
      const fragment = this.route.snapshot.fragment;
      if (fragment) setTimeout(() => this.scrollTo(fragment));
    });
  }

  protected scrollTo(id: string): void {
    if (typeof document === 'undefined') return;
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }

  protected outcomeKey(battle: BattleSummary): TranslationKey | null {
    switch (battle.outcome) {
      case 'victory':
        return 'battles.victory';
      case 'defeat':
        return 'battles.defeat';
      case 'draw':
        return 'battles.draw';
      default:
        return null;
    }
  }

  protected formatAmount(value: number | string): string {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Number(value ?? 0));
  }

  protected formatCompact(value: number): string {
    return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  }

  protected formatDate(value: string): string {
    return new Date(value).toLocaleString();
  }

  protected formatShortDate(value: string): string {
    return new Date(value).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }

  protected withdrawnTotal(): number {
    return this.transactions()
      .filter((tx) => tx.status === 'withdrawn')
      .reduce((sum, tx) => sum + Number(tx.amount), 0);
  }

  protected clampPercent(value: number): number {
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  protected regearWeeklyPercent(): number {
    const budget = this.budget();
    if (!budget || budget.weekly_cap <= 0) return 0;
    return this.clampPercent((budget.weekly_balance / budget.weekly_cap) * 100);
  }

  protected regearBonusPercent(): number {
    const budget = this.budget();
    if (!budget || budget.bonus_cap <= 0) return 0;
    return this.clampPercent((budget.bonus_balance / budget.bonus_cap) * 100);
  }

  protected averageSplitShare(): number {
    const m = this.userMetrics();
    if (!m || m.splits_joined <= 0) return 0;
    return Math.round(m.split_earnings / m.splits_joined);
  }

  protected progressionBarPercent(xp: ProgressionMeView): number {
    const total = xp.xp + xp.xp_to_next;
    if (total <= 0) return xp.xp > 0 ? 100 : 0;
    return this.clampPercent((xp.xp / total) * 100);
  }

  protected showMultiplier(value: string | number): boolean {
    return Math.abs(Number(value) - 1) > 1e-9;
  }

  protected formatMultiplier(value: string | number): string {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const [balance, transactions, albionLink, battles, metrics, budget, progression, weapons] =
        await Promise.all([
          firstValueFrom(this.api.get<BalanceSummary>('api/bank/balance')),
          firstValueFrom(
            this.api.get<PaginatedData<TransactionView>>('api/bank/transactions', { page: 1, limit: 50 }),
          ),
          firstValueFrom(this.api.get<AlbionLinkStatus>('api/albion/link/me')),
          firstValueFrom(
            this.api.get<PaginatedData<BattleSummary>>('api/battles/me', { page: 1, limit: 50 }),
          ).catch(() => emptyPaginated<BattleSummary>()),
          firstValueFrom(this.api.get<UserMetrics>('api/users/me/metrics')).catch(() => null),
          firstValueFrom(this.api.get<RegearBudgetSummary>('api/regear/me/summary')).catch(() => null),
          firstValueFrom(this.api.get<ProgressionMeView>('api/progression/me')).catch(() => null),
          firstValueFrom(this.api.get<UserWeapon[]>('api/users/me/weapons')).catch(() => []),
        ]);
      this.balance.set(balance);
      this.transactions.set(transactions.items);
      this.albionLink.set(albionLink);
      this.battles.set(battles.items);
      this.userMetrics.set(metrics);
      this.budget.set(budget);
      this.progression.set(progression);
      this.weapons.set(Array.isArray(weapons) ? weapons : []);
      await this.loadSiphoned(albionLink.albion_player_name ?? this.profile()?.username ?? '');
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  private async loadSiphoned(playerName: string): Promise<void> {
    if (!playerName || !this.canViewSiphoned) {
      return;
    }
    try {
      const detail = await firstValueFrom(
        this.api.get<{ balance: SiphonedPlayerBalance; recent_entries: SiphonedEntryView[] }>(
          `api/siphoned/balances/${encodeURIComponent(playerName)}`,
          { recent: 50 },
        ),
      );
      this.siphonedBalance.set(detail.balance);
      this.siphonedEntries.set(detail.recent_entries);
    } catch {
      this.siphonedBalance.set(null);
      this.siphonedEntries.set([]);
    }
  }
}
