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
import { firstValueFrom } from 'rxjs';

import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import {
  type AchievementProgress,
  type ProfileAchievements,
  type UserAchievement,
  achievementIcon,
  earnedCount,
  normalizeProfile,
  progressPercent,
  tierToShow,
} from '../../shared/components/profile-achievements/achievement-format';

/** Cards shown before "All" is pressed, and "almost there" rows. */
const GRID_LIMIT = 6;
const PROGRESS_LIMIT = 3;

/** Accent tones the badges rotate through; the category picks one so it stays stable. */
const TONES = ['warning', 'error', 'info', 'success', 'special'] as const;
type Tone = (typeof TONES)[number];

export function categoryTone(category: string): Tone {
  let hash = 0;
  for (const char of category.trim().toLowerCase()) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return TONES[hash % TONES.length];
}

/** Unique unlocks, newest first: a repeatable achievement shows once, at its latest unlock. */
export function latestUnlocks(earned: readonly UserAchievement[]): UserAchievement[] {
  const byDefinition = new Map<number, UserAchievement>();
  for (const unlock of earned) {
    const seen = byDefinition.get(unlock.definition_id);
    if (!seen || seen.earned_at < unlock.earned_at) byDefinition.set(unlock.definition_id, unlock);
  }
  return [...byDefinition.values()].sort((a, b) => b.earned_at.localeCompare(a.earned_at));
}

/** Next tiers closest to done first. */
export function almostThere(progress: readonly AchievementProgress[]): AchievementProgress[] {
  return [...progress]
    .filter((row) => row.threshold > 0 && row.current < row.threshold)
    .sort(
      (a, b) =>
        progressPercent(b.current, b.threshold) - progressPercent(a.current, a.threshold) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * The member's own achievements on the profile, read only: earned badges as cards (newest first,
 * six until "All" is pressed) and the next tiers that are closest to done. Officers grant and
 * revoke from the admin member page, which keeps the shared `app-profile-achievements`.
 */
@Component({
  selector: 'app-profile-achievements-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading],
  template: `
    <section class="ach" aria-labelledby="profile-achievements-title">
      <div class="ach__head">
        <h2 class="ach__title" id="profile-achievements-title">{{ t('profile.achievements.title') }}</h2>
        @if (data(); as d) {
          @if (unlocks().length > limit) {
            <button
              type="button"
              class="ach__all"
              aria-controls="profile-achievements-grid"
              [attr.aria-expanded]="showAll()"
              (click)="showAll.set(!showAll())"
            >
              {{ showAll() ? t('profile.achievements.fewer') : t('profile.achievements.all', { count: unlocks().length }) }}
              <app-icon [name]="showAll() ? 'chevron-up' : 'arrow-right'" size="0.875rem" />
            </button>
          } @else {
            <span class="ach__count num">{{ t('profile.achievements.count', { earned: earned(), total: d.catalog_size }) }}</span>
          }
        }
      </div>

      @if (loading()) {
        <app-loading variant="summary" [label]="t('common.loading')" />
      } @else if (failed()) {
        <app-error-state [message]="t('profile.achievements.loadError')" [retryLabel]="t('common.retry')" (retry)="load()" />
      } @else {
        @if (unlocks().length === 0) {
          <app-empty-state compact icon="trophy" [message]="t('profile.achievements.empty')" [hint]="t('profile.achievements.emptyHint')" />
        } @else {
          <ul class="badges" id="profile-achievements-grid">
            @for (unlock of visibleUnlocks(); track unlock.definition_id) {
              <li class="badge">
                <span class="badge__icon" [attr.data-tone]="tone(unlock.category)" aria-hidden="true">
                  <app-icon [name]="icon(unlock.icon)" size="1.5rem" />
                </span>
                <p class="badge__name">
                  {{ unlock.name }}
                  @if (tier(unlock); as numeral) {
                    <span class="badge__tier">{{ numeral }}</span>
                  }
                </p>
                <p class="badge__meta">{{ unlock.description || unlock.category }}</p>
              </li>
            }
          </ul>
        }

        @if (progressRows().length > 0) {
          <div class="almost">
            <h3 class="almost__title">{{ t('profile.achievements.almost') }}</h3>
            <ul class="almost__list">
              @for (row of progressRows(); track row.definition_id; let i = $index) {
                <li class="almost__row">
                  <div class="almost__text">
                    <p class="almost__name">{{ row.name }}</p>
                    @if (row.description) {
                      <p class="almost__desc">{{ row.description }}</p>
                    }
                  </div>
                  <div
                    class="almost__bar"
                    role="progressbar"
                    aria-valuemin="0"
                    [attr.aria-valuemax]="row.threshold"
                    [attr.aria-valuenow]="row.current"
                    [attr.aria-label]="row.name"
                  >
                    <span class="almost__fill" [attr.data-tone]="barTone(i)" [style.width.%]="percent(row)"></span>
                  </div>
                  <span class="almost__value num">{{ row.current }} / {{ row.threshold }}</span>
                </li>
              }
            </ul>
          </div>
        }
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }

      p,
      h2,
      h3,
      ul {
        margin: 0;
      }

      ul {
        padding: 0;
        list-style: none;
      }

      .ach {
        display: flex;
        flex-direction: column;
        gap: 1.25rem;
      }

      .ach__head {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.5rem;
      }

      .ach__title {
        font-size: var(--ui-text-xl);
        font-weight: 700;
        color: var(--color-text);
      }

      .ach__all {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        min-height: 2rem;
        padding: 0 0.25rem;
        border: 0;
        background: transparent;
        color: var(--color-text-secondary);
        font: inherit;
        font-size: var(--ui-text-md);
        font-weight: 600;
        cursor: pointer;
      }

      .ach__all:hover {
        color: var(--color-text);
      }

      .ach__all:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        border-radius: var(--radius-sm);
      }

      .ach__count {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 600;
      }

      .badges {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr));
        gap: 1.25rem;
      }

      @media (max-width: 40rem) {
        .badges {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 0.75rem;
        }
      }

      .badge {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.75rem;
        padding: 1.5rem 1rem;
        border-radius: var(--radius-panels, 1.25rem);
        background: var(--color-surface);
        text-align: center;
      }

      .badge__icon {
        display: grid;
        place-items: center;
        width: 4rem;
        height: 4rem;
        border-radius: var(--radius-full);
        --tone: var(--color-warning);
        background: color-mix(in oklab, var(--tone) 14%, transparent);
        color: var(--tone);
      }

      [data-tone='error'] {
        --tone: var(--color-error);
      }

      [data-tone='info'] {
        --tone: var(--color-info);
      }

      [data-tone='success'] {
        --tone: var(--color-success);
      }

      [data-tone='special'] {
        --tone: var(--color-special, var(--color-secondary));
      }

      [data-tone='warning'] {
        --tone: var(--color-warning);
      }

      .badge__name {
        font-size: var(--ui-text-lg);
        font-weight: 700;
        color: var(--color-text);
        overflow-wrap: anywhere;
      }

      .badge__tier {
        margin-left: 0.25rem;
        color: var(--color-text-secondary);
      }

      .badge__meta {
        font-size: var(--ui-text-sm);
        font-weight: 500;
        color: var(--color-text-secondary);
        overflow-wrap: anywhere;
      }

      .almost {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 1.5rem;
        border-radius: var(--radius-panels, 1.25rem);
        background: var(--color-surface);
      }

      .almost__title {
        font-size: var(--ui-text-card, 1.125rem);
        font-weight: 700;
        color: var(--color-text);
      }

      .almost__list {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }

      .almost__row {
        display: grid;
        grid-template-columns: minmax(8rem, 15rem) minmax(0, 1fr) auto;
        align-items: center;
        gap: 0.5rem 1.5rem;
      }

      .almost__name {
        font-size: var(--ui-text-md);
        font-weight: 700;
        color: var(--color-text);
      }

      .almost__desc {
        font-size: var(--ui-text-sm);
        color: var(--color-text-secondary);
      }

      .almost__bar {
        height: 0.5rem;
        border-radius: var(--radius-xs, 0.25rem);
        background: var(--color-surface-2);
        overflow: hidden;
      }

      .almost__fill {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: var(--tone);
      }

      .almost__value {
        font-size: var(--ui-text-md);
        font-weight: 600;
        color: var(--color-text-secondary);
        text-align: right;
      }

      @media (max-width: 40rem) {
        .almost__row {
          grid-template-columns: minmax(0, 1fr) auto;
        }

        .almost__bar {
          grid-column: 1 / -1;
          grid-row: 2;
        }
      }
    `,
  ],
})
export class ProfileAchievementsPanel {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  /** Local user id of the member. */
  readonly userId = input.required<number>();

  protected readonly limit = GRID_LIMIT;
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly data = signal<ProfileAchievements | null>(null);
  protected readonly showAll = signal(false);

  protected readonly unlocks = computed(() => latestUnlocks(this.data()?.earned ?? []));
  protected readonly visibleUnlocks = computed(() =>
    this.showAll() ? this.unlocks() : this.unlocks().slice(0, GRID_LIMIT),
  );
  protected readonly earned = computed(() => {
    const data = this.data();
    return data ? earnedCount(data) : 0;
  });
  protected readonly progressRows = computed(() =>
    almostThere(this.data()?.progress ?? []).slice(0, PROGRESS_LIMIT),
  );

  private requestSeq = 0;

  constructor() {
    effect(() => {
      const id = this.userId();
      untracked(() => void this.load(id));
    });
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected async load(id = this.userId()): Promise<void> {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const raw = await firstValueFrom(this.api.get<unknown>(`api/progression/achievements/users/${id}`));
      if (seq !== this.requestSeq) return;
      this.data.set(normalizeProfile(raw, id));
    } catch {
      if (seq !== this.requestSeq) return;
      this.failed.set(true);
    } finally {
      if (seq === this.requestSeq) this.loading.set(false);
    }
  }

  protected icon = achievementIcon;
  protected tone = categoryTone;

  protected tier(unlock: UserAchievement): string | null {
    return tierToShow(unlock.name, unlock.tier);
  }

  protected percent(row: AchievementProgress): number {
    return progressPercent(row.current, row.threshold);
  }

  /** Bars rotate blue, green, violet as in the design; the numbers carry the meaning. */
  protected barTone(index: number): Tone {
    return (['info', 'success', 'special'] as const)[index % 3];
  }
}
