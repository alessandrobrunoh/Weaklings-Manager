import { DatePipe, DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { EnemyPlayerDossier } from '../../core/models/api.models';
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
 * Dossier for one enemy player built from battle evidence.
 *
 * The battle history table is the point of the page: every kill traded with
 * this one character, newest first, exactly as recorded — no smoothing, no
 * aggregation beyond the KPI row above it.
 */
@Component({
  selector: 'app-enemy-player-detail',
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
  template: `
    @if (loading()) {
      <app-loading />
    } @else if (loadFailed()) {
      <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else if (!dossier()) {
      <app-empty-state icon="alert" [message]="t('intel.opponents.player.notFound')" />
    } @else {
      @if (dossier(); as p) {
        <a class="i-back" routerLink="/intel/opponents">
          <app-icon name="chevron-left" size="1rem" />
          {{ t('intel.opponents.back') }}
        </a>

        <app-page-header [title]="p.name" [subtitle]="subtitle(p)">
          @if (p.current_enemy_guild_id) {
            <a class="btn btn--soft btn--sm" [routerLink]="['/intel/opponents/guilds', p.current_enemy_guild_id]">
              <app-icon name="shield" size="0.875rem" />
              {{ p.current_enemy_guild_name }}
            </a>
          }
          @if (p.is_watchlisted) {
            <span headerActions class="chip chip--warning">
              <app-icon name="alert" size="0.875rem" />
              {{ t('intel.opponents.watchlisted') }}
            </span>
          }
        </app-page-header>

        <div class="i-page">
          <app-intel-stats [items]="stats(p)" />

          @if (p.notes) {
            <section class="i-card" aria-labelledby="intel-ep-notes">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-ep-notes">{{ t('intel.detail.notes') }}</h2>
              </div>
              <p class="i-note whitespace-pre-wrap">{{ p.notes }}</p>
            </section>
          }

          <section class="i-section" aria-labelledby="intel-ep-history">
            <div class="i-section__head">
              <h2 class="i-section__title" id="intel-ep-history">{{ t('intel.opponents.player.battleHistory') }}</h2>
            </div>
            <div class="i-card">
              @if (p.battles.length === 0) {
                <p class="i-empty">{{ t('intel.opponents.player.battleHistoryEmpty') }}</p>
              } @else {
                <div class="i-table">
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ t('common.date') }}</th>
                        <th scope="col">{{ t('common.role') }}</th>
                        <th scope="col">{{ t('intel.opponents.weapon') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.detail.itemPower') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.opponents.ourKills') }}</th>
                        <th scope="col" class="i-num">{{ t('intel.opponents.theirKills') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (battle of p.battles; track battle.battle_id + battle.occurred_at) {
                        <tr>
                          <td class="whitespace-nowrap">
                            <a class="i-link" [routerLink]="['/battles', battle.battle_id]">{{ battle.occurred_at | date: 'short' }}</a>
                          </td>
                          <td>
                            @if (battle.role && knownRole(battle.role)) {
                              <app-role-tag [role]="observed(battle.role)" />
                            } @else if (battle.role) {
                              <span class="chip chip--sm">{{ roleLabel(battle.role) }}</span>
                            } @else {
                              <span class="i-faint text-xs italic">{{ t('intel.opponents.role.unobserved') }}</span>
                            }
                          </td>
                          <td>
                            @if (battle.main_hand_item_id) {
                              <span class="i-weapon i-muted">
                                <app-weapon-icon size="sm" [weaponKey]="battle.main_hand_item_id" [fallback]="prettyWeapon(battle.main_hand_item_id).charAt(0)" />
                                {{ prettyWeapon(battle.main_hand_item_id) }}
                              </span>
                            } @else {
                              <span class="i-faint">—</span>
                            }
                          </td>
                          <td class="i-num">{{ battle.item_power | number: '1.0-0' }}</td>
                          <td class="i-num i-good font-semibold">{{ battle.our_kills_on_them }}</td>
                          <td class="i-num i-bad font-semibold">{{ battle.their_kills_on_us }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            </div>
          </section>
        </div>
      }
    }
  `,
})
export class EnemyPlayerDetailPage {
  private readonly enemies = inject(EnemiesService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Bound from the route via `withComponentInputBinding`. */
  readonly id = input.required<string>();

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly dossier = signal<EnemyPlayerDossier | null>(null);

  protected t = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected subtitle(dossier: EnemyPlayerDossier): string {
    return `${this.t('intel.detail.firstSeen')} ${this.formatDate(dossier.first_seen_at)} · ${this.t('intel.detail.lastSeen')} ${this.formatDate(dossier.last_seen_at)}`;
  }

  private formatDate(value: string): string {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString();
  }

  protected kdRatio(dossier: EnemyPlayerDossier): string {
    if (dossier.their_kills === 0) {
      return dossier.our_kills > 0 ? '∞' : '—';
    }
    return (dossier.our_kills / dossier.their_kills).toFixed(2);
  }

  protected stats(dossier: EnemyPlayerDossier): readonly IntelStatItem[] {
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

  /**
   * `id` is a route-bound input, not a one-time constructor param — see the
   * identical note on `EnemyGuildDetailPage.load`.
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
      const dossier = await firstValueFrom(this.enemies.getPlayer(numericId));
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
