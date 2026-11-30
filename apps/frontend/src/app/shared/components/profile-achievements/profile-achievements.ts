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

import { ApiError, ApiService } from '../../../core/services/api.service';
import { AuthService } from '../../../core/services/auth.service';
import { ToastService } from '../../../core/services/toast.service';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Dialog } from '../dialog/dialog';
import { EmptyState } from '../empty-state/empty-state';
import { ErrorState } from '../error-state/error-state';
import { Icon } from '../icon/icon';
import { Loading } from '../loading/loading';
import { Meter } from '../meter/meter';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../searchable-select/searchable-select';
import { StatusChip } from '../status-chip/status-chip';
import {
  achievementIcon,
  displayName,
  earnedCount,
  formatRarity,
  grantableDefinitions,
  normalizeProfile,
  tierToShow,
  xpOutcome,
  type AchievementDefinition,
  type AchievementProgress,
  type GrantAchievementRequest,
  type ProfileAchievements as ProfileAchievementsData,
  type RevokeAchievementRequest,
  type UserAchievement,
} from './achievement-format';

const REASON_MAX = 280;
let nextId = 0;

/**
 * A member's achievements: the three rarest as a showcase, the earned grid, progress toward the
 * next tier of each automatic family, and "N / catalog".
 *
 * Reads `GET api/progression/achievements/users/{id}`. With `manageable` set, a viewer holding
 * `achievements.grant` (or `achievements.manage`) who is not the member gets "Grant achievement"
 * and a revoke action on every unlock; both ask for a reason. Nobody can grant to or revoke from
 * themselves, so those actions never appear on one's own profile.
 *
 * @example
 * <app-profile-achievements [userId]="user.id" [manageable]="true" />
 */
@Component({
  selector: 'app-profile-achievements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, EmptyState, ErrorState, Icon, Loading, Meter, SearchableSelect, StatusChip],
  styles: `
    :host {
      display: block;
    }
    .achv-list {
      display: grid;
      gap: 0.5rem;
      grid-template-columns: minmax(0, 1fr);
    }
    @media (min-width: 40rem) {
      .achv-list {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (min-width: 64rem) {
      .achv-list {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
    .achv-tile {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 0.75rem;
      align-content: start;
      height: 100%;
      padding: 0.75rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-cards);
      background: var(--color-surface-2);
    }
    .achv-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 2rem;
      height: 2rem;
      border-radius: var(--radius-inputs);
      background: var(--color-surface);
      border: 1px solid var(--color-border);
      color: var(--color-text);
    }
    .achv-name {
      font-size: var(--ui-text-sm);
      font-weight: 600;
      color: var(--color-text);
      overflow-wrap: anywhere;
    }
    .achv-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.5rem;
      margin-top: 0.375rem;
      font-size: var(--ui-text-xs);
      color: var(--color-text-secondary);
    }
    .achv-description {
      margin-top: 0.125rem;
      font-size: var(--ui-text-xs);
      color: var(--color-text-secondary);
      overflow-wrap: anywhere;
    }
    .achv-subheading {
      font-size: var(--ui-text-xs);
      font-weight: 600;
      color: var(--color-text-secondary);
      margin-bottom: 0.5rem;
    }
  `,
  template: `
    <section class="card p-4 grid gap-4" [attr.aria-labelledby]="headingId">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 class="section-title" [id]="headingId">{{ t('achievements.title') }}</h2>
          @if (profile(); as p) {
            <p class="hint mt-1 num" data-testid="achievements-count">
              {{ t('achievements.count', { earned: earned(), total: p.catalog_size }) }}
            </p>
          }
        </div>
        @if (canManage()) {
          <button type="button" class="btn btn--outline btn--sm" (click)="openGrant()">
            <app-icon name="plus" size="0.875rem" />
            {{ t('achievements.grant.action') }}
          </button>
        }
      </div>

      @if (loading()) {
        <app-loading variant="lines" [rows]="3" [label]="t('common.loading')" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('achievements.loadError')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else if (profile(); as p) {
        @if (p.earned.length === 0 && p.progress.length === 0) {
          <app-empty-state
            compact
            icon="trophy"
            [message]="t('achievements.empty')"
            [hint]="t('achievements.emptyHint')"
          />
        }

        @if (p.showcase.length > 0) {
          <div>
            <h3 class="achv-subheading" [id]="headingId + '-showcase'">{{ t('achievements.showcase') }}</h3>
            <ul class="achv-list" [attr.aria-labelledby]="headingId + '-showcase'" data-testid="achievements-showcase">
              @for (unlock of p.showcase; track unlock.id) {
                <li class="achv-tile">
                  <span class="achv-icon" aria-hidden="true">
                    <app-icon [name]="icon(unlock.icon)" size="1rem" />
                  </span>
                  <div class="min-w-0">
                    <p class="achv-name">{{ unlock.name }}</p>
                    <p class="achv-meta">
                      @if (tier(unlock); as numeral) {
                        <span>{{ t('achievements.tier', { tier: numeral }) }}</span>
                        <span aria-hidden="true">·</span>
                      }
                      <span class="num">{{ t('achievements.rarity', { percent: rarity(unlock.rarity_percent) }) }}</span>
                      <span aria-hidden="true">·</span>
                      <span>{{ scopeLabel(unlock) }}</span>
                    </p>
                  </div>
                </li>
              }
            </ul>
          </div>
        }

        @if (p.earned.length > 0) {
          <div>
            <h3 class="achv-subheading" [id]="headingId + '-earned'">{{ t('achievements.earned') }}</h3>
            <ul class="achv-list" [attr.aria-labelledby]="headingId + '-earned'" data-testid="achievements-earned">
              @for (unlock of p.earned; track unlock.id) {
                <li class="achv-tile">
                  <span class="achv-icon" aria-hidden="true">
                    <app-icon [name]="icon(unlock.icon)" size="1rem" />
                  </span>
                  <div class="min-w-0">
                    <div class="flex items-start justify-between gap-2">
                      <p class="achv-name">
                        {{ unlock.name }}
                        @if (tier(unlock); as numeral) {
                          <span class="hint font-normal">· {{ t('achievements.tier', { tier: numeral }) }}</span>
                        }
                      </p>
                      @if (canManage()) {
                        <button
                          type="button"
                          class="btn btn--ghost btn--sm"
                          [attr.aria-label]="t('achievements.revoke.actionLabel', { name: name(unlock) })"
                          (click)="openRevoke(unlock)"
                        >
                          {{ t('achievements.revoke.action') }}
                        </button>
                      }
                    </div>
                    @if (unlock.description) {
                      <p class="achv-description">{{ unlock.description }}</p>
                    }
                    <div class="achv-meta">
                      <app-status-chip
                        [value]="unlock.scope"
                        [label]="scopeLabel(unlock)"
                        [icon]="unlock.scope === 'seasonal' ? 'calendar' : 'lock'"
                        toneOverride="neutral"
                      />
                      @switch (xp(unlock).kind) {
                        @case ('xp') {
                          <app-status-chip
                            value="xp"
                            [label]="t('achievements.xp', { xp: amount(unlock.xp_awarded) })"
                            icon="zap"
                            toneOverride="neutral"
                          />
                        }
                        @case ('retroactive') {
                          <app-status-chip
                            value="retroactive"
                            [label]="t('achievements.retroactive')"
                            icon="info"
                            toneOverride="neutral"
                          />
                        }
                        @default {
                          <app-status-chip
                            value="no_xp"
                            [label]="t('achievements.noXp')"
                            toneOverride="neutral"
                          />
                        }
                      }
                    </div>
                    <p class="achv-meta">
                      <time [attr.datetime]="unlock.earned_at">
                        {{ t('achievements.earnedOn', { date: date(unlock.earned_at) }) }}
                      </time>
                      <span aria-hidden="true">·</span>
                      <span class="num">{{ t('achievements.rarity', { percent: rarity(unlock.rarity_percent) }) }}</span>
                    </p>
                    @if (unlock.granted_by) {
                      <p class="achv-meta">{{ t('achievements.grantedBy', { name: unlock.granted_by }) }}</p>
                    }
                    @if (unlock.reason) {
                      <p class="achv-description">{{ t('achievements.reason', { reason: unlock.reason }) }}</p>
                    }
                  </div>
                </li>
              }
            </ul>
          </div>
        }

        @if (p.progress.length > 0) {
          <div>
            <h3 class="achv-subheading" [id]="headingId + '-progress'">{{ t('achievements.progress') }}</h3>
            <ul class="grid gap-1" [attr.aria-labelledby]="headingId + '-progress'" data-testid="achievements-progress">
              @for (step of p.progress; track step.definition_id) {
                <li>
                  <app-meter
                    [label]="name(step)"
                    [value]="step.current"
                    [max]="step.threshold"
                    [display]="progressText(step)"
                  />
                </li>
              }
            </ul>
          </div>
        }
      }
    </section>

    @if (grantOpen()) {
      <app-dialog
        [title]="t('achievements.grant.title')"
        [subtitle]="t('achievements.grant.hint')"
        icon="trophy"
        (closed)="closeGrant()"
      >
        <form [id]="headingId + '-grant-form'" class="grid gap-4" (submit)="submitGrant($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <div class="grid gap-1.5">
            <span class="label" [id]="headingId + '-grant-def-label'">
              {{ t('achievements.grant.definition') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <app-searchable-select
              [options]="grantOptions()"
              [value]="grantDefinitionId()"
              [loading]="definitionsLoading()"
              [required]="true"
              [emptyLabel]="t('achievements.grant.pick')"
              [searchPlaceholder]="t('achievements.grant.search')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('achievements.grant.none')"
              [ariaLabel]="t('achievements.grant.definition')"
              (valueChange)="grantDefinitionId.set($event)"
            />
            @if (grantSubmitted() && !grantDefinitionId()) {
              <span class="block text-xs text-error" role="alert">{{ t('achievements.definitionRequired') }}</span>
            }
          </div>
          <label class="grid gap-1.5">
            <span class="label">
              {{ t('achievements.grant.reason') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <textarea
              class="input min-h-20"
              required
              [attr.maxlength]="reasonMax"
              [placeholder]="t('achievements.grant.reasonPlaceholder')"
              [value]="grantReason()"
              [attr.aria-invalid]="grantSubmitted() && !grantReason().trim() ? 'true' : null"
              [attr.aria-describedby]="grantSubmitted() && !grantReason().trim() ? headingId + '-grant-reason-error' : null"
              (input)="grantReason.set(textValue($event))"
            ></textarea>
            @if (grantSubmitted() && !grantReason().trim()) {
              <span class="block text-xs text-error" [id]="headingId + '-grant-reason-error'">
                {{ t('achievements.reasonRequired') }}
              </span>
            }
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeGrant()">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn--primary" [attr.form]="headingId + '-grant-form'" [disabled]="saving()">
            {{ t('achievements.grant.submit') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (revokeTarget(); as target) {
      <app-dialog
        size="sm"
        [title]="t('achievements.revoke.title', { name: name(target) })"
        (closed)="closeRevoke()"
      >
        <form [id]="headingId + '-revoke-form'" class="grid gap-4" (submit)="submitRevoke($event)">
          <p class="text-sm" style="color: var(--color-text-secondary)">{{ t('achievements.revoke.body') }}</p>
          <label class="grid gap-1.5">
            <span class="label">
              {{ t('achievements.revoke.reason') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <textarea
              class="input min-h-20"
              required
              [attr.maxlength]="reasonMax"
              [value]="revokeReason()"
              [attr.aria-invalid]="revokeSubmitted() && !revokeReason().trim() ? 'true' : null"
              [attr.aria-describedby]="revokeSubmitted() && !revokeReason().trim() ? headingId + '-revoke-reason-error' : null"
              (input)="revokeReason.set(textValue($event))"
            ></textarea>
            @if (revokeSubmitted() && !revokeReason().trim()) {
              <span class="block text-xs text-error" [id]="headingId + '-revoke-reason-error'">
                {{ t('achievements.reasonRequired') }}
              </span>
            }
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeRevoke()">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn--danger" [attr.form]="headingId + '-revoke-form'" [disabled]="saving()">
            {{ t('achievements.revoke.submit') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class ProfileAchievements {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Local user id of the member whose achievements are shown. */
  readonly userId = input.required<number>();
  /** Offer grant and revoke to viewers with `achievements.grant`; off on one's own profile page. */
  readonly manageable = input(false);

  protected readonly headingId = `profile-achievements-${nextId++}`;
  protected readonly reasonMax = REASON_MAX;

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly profile = signal<ProfileAchievementsData | null>(null);
  protected readonly earned = computed(() => {
    const p = this.profile();
    return p ? earnedCount(p) : 0;
  });

  protected readonly canManage = computed(
    () =>
      this.manageable() &&
      (this.auth.hasPermission('achievements.grant') ||
        this.auth.hasPermission('achievements.manage')) &&
      this.auth.profile()?.user_id !== this.userId(),
  );

  protected readonly saving = signal(false);

  // Grant dialog
  protected readonly grantOpen = signal(false);
  protected readonly grantSubmitted = signal(false);
  protected readonly grantDefinitionId = signal('');
  protected readonly grantReason = signal('');
  protected readonly definitions = signal<AchievementDefinition[] | null>(null);
  protected readonly definitionsLoading = signal(false);
  protected readonly grantOptions = computed<SearchableSelectOption[]>(() =>
    grantableDefinitions(this.definitions() ?? [], this.profile()?.earned ?? []).map((def) => ({
      id: String(def.id),
      label: displayName(def.name, def.tier),
      hint: this.t('achievements.grant.optionHint', {
        scope: this.t(def.scope === 'seasonal' ? 'achievements.scope.seasonal' : 'achievements.scope.permanent'),
        xp: this.amount(def.xp_reward),
      }) + (def.repeatable ? ` · ${this.t('achievements.grant.repeatable')}` : ''),
      group: def.category,
    })),
  );

  // Revoke dialog
  protected readonly revokeTarget = signal<UserAchievement | null>(null);
  protected readonly revokeSubmitted = signal(false);
  protected readonly revokeReason = signal('');

  private loadSeq = 0;

  constructor() {
    effect(() => {
      this.userId();
      untracked(() => void this.load());
    });
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>): string =>
    this.translate.t(key, params);

  async load(): Promise<void> {
    const userId = this.userId();
    const seq = ++this.loadSeq;
    if (!Number.isFinite(userId) || userId <= 0) {
      this.profile.set(null);
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const raw = await firstValueFrom(
        this.api.get<ProfileAchievementsData>(`api/progression/achievements/users/${userId}`),
      );
      if (seq !== this.loadSeq) return;
      this.profile.set(normalizeProfile(raw, userId));
    } catch {
      if (seq !== this.loadSeq) return;
      this.loadFailed.set(true);
    } finally {
      if (seq === this.loadSeq) this.loading.set(false);
    }
  }

  protected icon = achievementIcon;

  protected name(item: Pick<UserAchievement | AchievementProgress, 'name' | 'tier'>): string {
    return displayName(item.name, item.tier);
  }

  protected tier(item: Pick<UserAchievement, 'name' | 'tier'>): string | null {
    return tierToShow(item.name, item.tier);
  }

  protected scopeLabel(unlock: Pick<UserAchievement, 'scope' | 'season_name'>): string {
    if (unlock.scope === 'seasonal') {
      return unlock.season_name
        ? this.t('achievements.scope.seasonalIn', { season: unlock.season_name })
        : this.t('achievements.scope.seasonal');
    }
    return this.t('achievements.scope.permanent');
  }

  protected xp = xpOutcome;

  protected rarity(percent: number): string {
    return formatRarity(percent, this.locale());
  }

  protected amount(value: number): string {
    return new Intl.NumberFormat(this.locale()).format(value);
  }

  protected date(iso: string): string {
    const value = new Date(iso);
    if (Number.isNaN(value.getTime())) return iso;
    return new Intl.DateTimeFormat(this.locale(), { dateStyle: 'medium' }).format(value);
  }

  protected progressText(step: AchievementProgress): string {
    return this.t('achievements.progressValue', {
      current: this.amount(Math.min(step.current, step.threshold)),
      threshold: this.amount(step.threshold),
    });
  }

  protected textValue(event: Event): string {
    return (event.target as HTMLTextAreaElement | HTMLInputElement).value;
  }

  protected openGrant(): void {
    this.grantDefinitionId.set('');
    this.grantReason.set('');
    this.grantSubmitted.set(false);
    this.grantOpen.set(true);
    if (this.definitions() === null) void this.loadDefinitions();
  }

  protected closeGrant(): void {
    this.grantOpen.set(false);
  }

  protected async submitGrant(event: Event): Promise<void> {
    event.preventDefault();
    this.grantSubmitted.set(true);
    const definitionId = Number(this.grantDefinitionId());
    const reason = this.grantReason().trim();
    if (!definitionId || !reason || this.saving()) return;
    this.saving.set(true);
    try {
      const body: GrantAchievementRequest = {
        user_id: this.userId(),
        definition_id: definitionId,
        reason,
      };
      await firstValueFrom(this.api.post<UserAchievement>('api/progression/achievements/grants', body));
      this.grantOpen.set(false);
      this.toasts.success(this.t('achievements.grant.done'));
      await this.load();
    } catch (error) {
      this.toasts.error(
        error instanceof ApiError && error.status === 409
          ? this.t('achievements.grant.alreadyHeld')
          : this.errorText(error),
      );
    } finally {
      this.saving.set(false);
    }
  }

  protected openRevoke(unlock: UserAchievement): void {
    this.revokeReason.set('');
    this.revokeSubmitted.set(false);
    this.revokeTarget.set(unlock);
  }

  protected closeRevoke(): void {
    this.revokeTarget.set(null);
  }

  protected async submitRevoke(event: Event): Promise<void> {
    event.preventDefault();
    this.revokeSubmitted.set(true);
    const target = this.revokeTarget();
    const reason = this.revokeReason().trim();
    if (!target || !reason || this.saving()) return;
    this.saving.set(true);
    try {
      const body: RevokeAchievementRequest = { reason };
      await firstValueFrom(
        this.api.post<boolean>(`api/progression/achievements/grants/${target.id}/revoke`, body),
      );
      this.revokeTarget.set(null);
      this.toasts.success(this.t('achievements.revoke.done'));
      await this.load();
    } catch (error) {
      this.toasts.error(this.errorText(error));
    } finally {
      this.saving.set(false);
    }
  }

  private async loadDefinitions(): Promise<void> {
    this.definitionsLoading.set(true);
    try {
      const rows = await firstValueFrom(
        this.api.get<AchievementDefinition[]>('api/progression/achievements/definitions'),
      );
      this.definitions.set(Array.isArray(rows) ? rows : []);
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.definitionsLoading.set(false);
    }
  }

  /** Backend details are English-only, so known statuses map to translated copy. */
  private errorText(error: unknown): string {
    if (error instanceof ApiError && error.status === 403) return this.t('achievements.forbidden');
    return this.t('common.error');
  }

  private locale(): string {
    return this.translate.locale();
  }
}
