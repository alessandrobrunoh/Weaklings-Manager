import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { ProgressionPassView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import {
  type AchievementProgress,
  normalizeProfile,
} from '../../shared/components/profile-achievements/achievement-format';
import { PassEarn } from './pass-earn';
import { PassHero } from './pass-hero';
import { PassSeasonRewards } from './pass-season-rewards';
import { PassTrack } from './pass-track';

/**
 * `/pass`: the Guild Pass. Season chip and inventory shortcut, the member's hero, the level track
 * with claims, the season-end rewards and how XP is earned. Everything comes from
 * `GET /api/progression/pass`; claiming posts to `/api/progression/pass/claim`, which answers
 * with the updated pass. The achievements closest to unlocking come from
 * `GET /api/progression/achievements/users/{id}`.
 */
@Component({
  selector: 'app-guild-pass',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EmptyState,
    ErrorState,
    Icon,
    Loading,
    PassEarn,
    PassHero,
    PassSeasonRewards,
    PassTrack,
    RouterLink,
  ],
  template: `
    <header class="head">
      <div class="head__text">
        @if (seasonChip(); as chip) {
          <p class="season-chip">
            <app-icon name="calendar" size="0.875rem" />
            {{ chip }}
          </p>
        }
        <h1 class="page-title">{{ t('pass.title') }}</h1>
      </div>
      <div class="head__actions">
        <a class="btn btn--ghost" routerLink="/season">
          <app-icon name="chart" size="1rem" />
          {{ t('pass.standings') }}
        </a>
        <a class="btn btn--soft" routerLink="/inventory">
          <app-icon name="backpack" size="1rem" />
          {{ t('pass.inventory') }}
          @if (inventoryCount() > 0) {
            <span class="count-badge num" [attr.aria-label]="t('pass.inventoryCount', { count: inventoryCount() })">
              {{ inventoryCount() }}
            </span>
          }
        </a>
      </div>
    </header>

    @if (state() === 'loading') {
      <app-loading variant="detail" [label]="t('common.loading')" />
    } @else if (state() === 'error') {
      <app-error-state [message]="t('season.pass.loadError')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else if (pass(); as p) {
      @if (!p.season) {
        <app-empty-state icon="calendar" [message]="t('season.pass.noSeason')" [hint]="t('season.pass.noSeasonHint')" />
      } @else {
        @if (p.me.exempt) {
          <div class="banner banner--warning" role="note">
            <app-icon class="banner__icon" name="info" size="1.25rem" />
            <div class="banner__text">
              <p class="banner__title">{{ t('pass.exempt.title') }}</p>
              <p class="banner__body">{{ t('pass.exempt.body') }}</p>
            </div>
          </div>
        } @else {
          <app-pass-hero [pass]="p" [meId]="meId()" />
        }

        <app-pass-track [pass]="p" [meId]="meId()" [claiming]="claiming()" (claim)="claim($event)" />

        <div class="grid">
          <app-pass-season-rewards [pass]="p" [meId]="meId()" />
          <app-pass-earn
            [rates]="p.rates"
            [week]="p.week"
            [multiplier]="p.me.multiplier"
            [showWeek]="!p.me.exempt"
            [achievements]="p.me.exempt ? [] : achievements()"
          />
        </div>
      }
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        min-width: 0;
      }

      p,
      h1 {
        margin: 0;
      }

      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: 1rem;
      }

      .head__text {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
      }

      .season-chip {
        display: inline-flex;
        align-self: flex-start;
        align-items: center;
        gap: 0.375rem;
        padding: 0.3125rem 0.75rem;
        border-radius: var(--radius-pills);
        background: color-mix(in oklab, var(--color-warning) 14%, transparent);
        color: var(--color-warning);
        font-size: var(--ui-text-sm);
        font-weight: 600;
      }

      .head__actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }

      .grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(18rem, 22rem);
        align-items: start;
        gap: 1.5rem;
      }

      @media (max-width: 64rem) {
        .grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
    `,
  ],
})
export class GuildPass {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly pass = signal<ProgressionPassView | null>(null);
  protected readonly state = signal<'loading' | 'error' | 'ready'>('loading');
  protected readonly claiming = signal(false);
  protected readonly achievements = signal<AchievementProgress[]>([]);
  private loadToken = 0;

  protected readonly meId = computed<number | null>(() => this.auth.profile()?.user_id ?? null);

  protected readonly inventoryCount = computed(() => {
    const inventory = this.pass()?.inventory;
    return inventory ? inventory.available + inventory.requested : 0;
  });

  protected readonly seasonChip = computed(() => {
    const pass = this.pass();
    if (!pass?.season) {
      return null;
    }
    const days = pass.days_left ?? null;
    if (days === null) {
      return pass.season.name;
    }
    return days <= 0
      ? this.t('pass.seasonEndsToday', { season: pass.season.name })
      : this.t('pass.seasonEndsIn', { season: pass.season.name, days });
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
    // The achievements card is optional: load it once the member is known, and leave it empty if
    // the request fails.
    effect(() => {
      const meId = this.meId();
      if (meId !== null) {
        untracked(() => void this.loadAchievements(meId));
      }
    });
  }

  private async loadAchievements(userId: number): Promise<void> {
    try {
      const raw = await firstValueFrom(this.api.get<unknown>(`api/progression/achievements/users/${userId}`));
      this.achievements.set(normalizeProfile(raw, userId).progress);
    } catch {
      this.achievements.set([]);
    }
  }

  async load(): Promise<void> {
    const token = ++this.loadToken;
    if (!this.pass()) {
      this.state.set('loading');
    }
    try {
      const pass = await firstValueFrom(this.api.get<ProgressionPassView>('api/progression/pass'));
      if (token === this.loadToken) {
        this.pass.set(pass);
        this.state.set('ready');
      }
    } catch {
      if (token === this.loadToken) {
        this.state.set(this.pass() ? 'ready' : 'error');
      }
    }
  }

  protected async claim(rewardIds: number[]): Promise<void> {
    if (this.claiming() || rewardIds.length === 0) {
      return;
    }
    this.claiming.set(true);
    try {
      const pass = await firstValueFrom(
        this.api.post<ProgressionPassView>('api/progression/pass/claim', { reward_ids: rewardIds }),
      );
      this.loadToken++;
      this.pass.set(pass);
      this.toasts.success(this.t('pass.claimed', { count: rewardIds.length }));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.claiming.set(false);
    }
  }
}
