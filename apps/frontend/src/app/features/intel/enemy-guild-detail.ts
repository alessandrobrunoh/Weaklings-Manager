import { DatePipe, DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { EnemyGuildDossier } from '../../core/models/api.models';
import { ApiError } from '../../core/services/api.service';
import { EnemiesService } from '../../core/services/enemies.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { RoleTag, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { IntelStats, type IntelStatItem, dossierStats } from './intel-stats';

/**
 * Dossier for one enemy guild built from battle evidence.
 *
 * Everything below the KPI row is genuinely new information — nobody in this
 * guild has ever had a queryable view of an opponent's name/alliance history
 * or roster before, so the alias section in particular is written to be read
 * carefully rather than skimmed.
 */
@Component({
  selector: 'app-enemy-guild-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    DecimalPipe,
    EmptyState,
    ErrorState,
    Icon,
    IntelStats,
    Loading,
    PageHeader,
    RoleTag,
    RouterLink,
    WeaponIcon,
  ],
  styleUrls: ['./intel-ui.css'],
  styles: `
    .histogram {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .histogram__row {
      display: grid;
      grid-template-columns: minmax(0, 12rem) minmax(0, 1fr) 2.5rem;
      align-items: center;
      gap: 0.75rem;
    }
    .histogram__name {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    @media (max-width: 30rem) {
      .histogram__row {
        grid-template-columns: minmax(0, 1fr) 2.5rem;
      }
      .histogram__row .i-bar {
        grid-column: 1 / -1;
        grid-row: 2;
      }
    }
  `,
  template: `
    @if (loading()) {
      <app-loading />
    } @else if (loadFailed()) {
      <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else if (!dossier()) {
      <app-empty-state icon="alert" [message]="t('intel.opponents.guild.notFound')" />
    } @else {
      @if (dossier(); as g) {
        <a class="i-back" routerLink="/intel/opponents">
          <app-icon name="chevron-left" size="1rem" />
          {{ t('intel.opponents.back') }}
        </a>

        <app-page-header [title]="g.name" [subtitle]="subtitle(g)">
          @if (g.current_alliance_name) {
            <span headerActions class="chip">{{ g.current_alliance_name }}</span>
          }
          @if (g.is_watchlisted) {
            <span headerActions class="chip chip--warning">
              <app-icon name="alert" size="0.875rem" />
              {{ t('intel.opponents.watchlisted') }}
            </span>
          }
        </app-page-header>

        <div class="i-page">
          <app-intel-stats [items]="stats(g)" />

          @if (g.notes) {
            <section class="i-card" aria-labelledby="intel-eg-notes">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-eg-notes">{{ t('intel.detail.notes') }}</h2>
              </div>
              <p class="i-note whitespace-pre-wrap">{{ g.notes }}</p>
            </section>
          }

          <section class="i-card" aria-labelledby="intel-eg-aliases">
            <div class="i-card__head">
              <h2 class="i-card__title" id="intel-eg-aliases">{{ t('intel.opponents.guild.aliasHistory') }}</h2>
            </div>
            @if (g.aliases.length === 0) {
              <p class="i-empty">{{ t('intel.opponents.guild.aliasEmpty') }}</p>
            } @else {
              <div class="i-grid i-grid--2">
                @for (group of g.aliases; track group.kind) {
                  <div>
                    <h3 class="i-label">{{ aliasKindLabel(group.kind) }}</h3>
                    @if (group.values.length === 0) {
                      <p class="i-empty">{{ t('intel.opponents.guild.aliasEmpty') }}</p>
                    } @else {
                      <ol class="i-rows">
                        @for (value of group.values; track value.value + value.first_seen_at) {
                          <li class="i-row">
                            <span class="i-row__title">{{ value.value }}</span>
                            <span class="i-row__meta shrink-0 tabular-nums">
                              {{ value.first_seen_at | date: 'mediumDate' }} – {{ value.last_seen_at | date: 'mediumDate' }}
                            </span>
                          </li>
                        }
                      </ol>
                    }
                  </div>
                }
              </div>
            }
          </section>

          <section class="i-section" aria-labelledby="intel-eg-roster">
            <div class="i-section__head">
              <h2 class="i-section__title" id="intel-eg-roster">{{ t('intel.opponents.guild.roster') }}</h2>
            </div>
            <div class="i-card">
              @if (g.roster.length === 0) {
                <p class="i-empty">{{ t('intel.opponents.guild.rosterEmpty') }}</p>
              } @else {
                <div class="i-table">
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ t('common.name') }}</th>
                        <th scope="col">{{ t('common.role') }}</th>
                        <th scope="col">{{ t('intel.opponents.weapon') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.detail.itemPower') }}</th>
                        <th scope="col">{{ t('intel.detail.lastSeen') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (player of g.roster; track player.id) {
                        <tr>
                          <td>
                            <a class="i-link" [routerLink]="['/intel/opponents/players', player.id]">{{ player.name }}</a>
                          </td>
                          <td>
                            @if (player.role && knownRole(player.role)) {
                              <app-role-tag [role]="observed(player.role)" />
                            } @else if (player.role) {
                              <span class="chip chip--sm">{{ roleLabel(player.role) }}</span>
                            } @else {
                              <span class="i-faint text-xs italic">{{ t('intel.opponents.role.unobserved') }}</span>
                            }
                          </td>
                          <td>
                            @if (player.main_hand_item_id) {
                              <span class="i-weapon i-muted">
                                <app-weapon-icon size="sm" [weaponKey]="player.main_hand_item_id" [fallback]="prettyWeapon(player.main_hand_item_id).charAt(0)" />
                                {{ prettyWeapon(player.main_hand_item_id) }}
                              </span>
                            } @else {
                              <span class="i-faint">—</span>
                            }
                          </td>
                          <td class="i-num">
                            {{ player.item_power !== null ? (player.item_power | number: '1.0-0') : '—' }}
                          </td>
                          <td class="i-muted whitespace-nowrap">{{ player.last_seen_at | date: 'short' }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            </div>
          </section>

          <section class="i-card" aria-labelledby="intel-eg-weapons">
            <div class="i-card__head">
              <h2 class="i-card__title" id="intel-eg-weapons">{{ t('intel.opponents.guild.weaponHistogram') }}</h2>
            </div>
            @if (g.weapon_histogram.length === 0) {
              <p class="i-empty">{{ t('intel.opponents.guild.weaponHistogramEmpty') }}</p>
            } @else {
              <ul class="histogram">
                @for (bucket of g.weapon_histogram; track bucket.main_hand_item_id) {
                  <li class="histogram__row">
                    <span class="i-weapon histogram__name">
                      <app-weapon-icon size="sm" [weaponKey]="bucket.main_hand_item_id" [fallback]="prettyWeapon(bucket.main_hand_item_id).charAt(0)" />
                      <span class="truncate text-sm font-semibold">{{ prettyWeapon(bucket.main_hand_item_id) }}</span>
                    </span>
                    <span class="i-bar" aria-hidden="true">
                      <span [style.width.%]="weaponBarWidth(bucket.count, g)"></span>
                    </span>
                    <span class="i-num text-sm font-bold">{{ bucket.count }}</span>
                  </li>
                }
              </ul>
            }
          </section>
        </div>
      }
    }
  `,
})
export class EnemyGuildDetailPage {
  private readonly enemies = inject(EnemiesService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Bound from the route via `withComponentInputBinding`. */
  readonly id = input.required<string>();

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly dossier = signal<EnemyGuildDossier | null>(null);

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected readonly maxWeaponCount = computed(() => {
    const histogram = this.dossier()?.weapon_histogram ?? [];
    return Math.max(1, ...histogram.map((bucket) => bucket.count));
  });

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected subtitle(dossier: EnemyGuildDossier): string {
    return `${this.t('intel.detail.firstSeen')} ${this.formatDate(dossier.first_seen_at)} · ${this.t('intel.detail.lastSeen')} ${this.formatDate(dossier.last_seen_at)}`;
  }

  private formatDate(value: string): string {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString();
  }

  protected kdRatio(dossier: EnemyGuildDossier): string {
    if (dossier.their_kills === 0) {
      return dossier.our_kills > 0 ? '∞' : '—';
    }
    return (dossier.our_kills / dossier.their_kills).toFixed(2);
  }

  protected aliasKindLabel(kind: string): string {
    if (kind === 'alliance') {
      return this.t('intel.opponents.guild.aliasKind.alliance');
    }
    return this.t('intel.opponents.guild.aliasKind.name');
  }

  protected stats(dossier: EnemyGuildDossier): readonly IntelStatItem[] {
    return dossierStats(this.t, dossier, this.kdRatio(dossier));
  }

  protected readonly observed = toObservedRole;

  protected knownRole(role: string): boolean {
    return toObservedRole(role) !== 'unknown';
  }

  protected roleLabel(role: string): string {
    return role.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
  }

  protected prettyWeapon(id: string | null): string {
    if (!id) {
      return '—';
    }
    return id
      .replace(/^(MAIN|2H|OFF)_/, '')
      .split('_')
      .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
      .join(' ');
  }

  protected weaponBarWidth(count: number, dossier: EnemyGuildDossier): number {
    void dossier;
    return (count / this.maxWeaponCount()) * 100;
  }

  /**
   * `id` is a route-bound input, not a one-time constructor param. Angular's
   * default route-reuse strategy keeps this component instance alive across
   * navigations within the same route config (e.g. clicking from one
   * guild's roster to a player and back), so the load must re-run whenever
   * the signal changes rather than only once at construction.
   */
  protected async load(): Promise<void> {
    const numericId = Number(this.id());
    if (!Number.isFinite(numericId)) {
      this.loading.set(false);
      this.dossier.set(null);
      return;
    }
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const dossier = await firstValueFrom(this.enemies.getGuild(numericId));
      this.dossier.set(dossier);
    } catch (error) {
      this.dossier.set(null);
      if (!(error instanceof ApiError && error.status === 404)) {
        this.loadFailed.set(true);
        this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
      }
    } finally {
      this.loading.set(false);
    }
  }
}
