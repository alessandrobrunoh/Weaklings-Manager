import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { components } from '../../core/models/api.gen';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';

export type TrialView = components['schemas']['TrialView'];
type TrialDecisionView = components['schemas']['TrialDecisionView'];
type TrialFilter = 'active' | 'ended' | 'all';
type Decision = 'keep' | 'remove';

/** Extensions offered on an active trial, in days (the backend allows up to 90). */
const EXTENSION_DAYS = [3, 7, 14, 30] as const;

/**
 * Members on trial with what they did while on trial (attendance, fights, kills), and the
 * decision: keep them as members, give them more time, or do not keep them. The bot posts the
 * same record in Discord when a trial ends; deciding here or there is the same call.
 */
@Component({
  selector: 'app-admin-trials',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, EmptyState, ErrorState, Loading, PageHeader, PageStack, RouterLink, Select, StatusChip, Tabs],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .trials {
      display: grid;
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .trial {
      display: grid;
      gap: 1rem;
      padding: 1.25rem 1.5rem;
      border-radius: var(--radius-2xl);
      background: var(--color-surface);
    }
    .trial--overdue {
      box-shadow: inset 3px 0 0 var(--color-warning);
    }
    @media (max-width: 40rem) {
      .trial {
        padding: 1rem;
      }
    }
    .trial__head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.5rem 1rem;
    }
    .trial__name {
      margin: 0;
      color: var(--color-text);
      font-size: var(--ui-text-lg, 18px);
      font-weight: 700;
    }
    .trial__name a {
      color: inherit;
    }
    .trial__character {
      margin-left: 0.5rem;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
      font-weight: 500;
    }
    .trial__dates {
      margin: 0.125rem 0 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
    }
    .trial__stats {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
      gap: 0.75rem;
      margin: 0;
    }
    .trial__stat {
      display: grid;
      gap: 0.125rem;
      padding: 0.75rem;
      border-radius: var(--radius-lg);
      background: var(--color-surface-muted);
    }
    .trial__stat dt {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
    }
    .trial__stat dd {
      margin: 0;
      color: var(--color-text);
      font-size: var(--ui-text-md, 15px);
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .trial__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }
    .trial__extend {
      min-width: 11rem;
    }
  `,
  template: `
    <app-page-header [title]="t('admin.trials.title')" [subtitle]="t('admin.trials.subtitle')" />

    <app-page-stack>
      <app-tabs
        variant="segmented"
        [options]="filterTabs()"
        [active]="filter()"
        [ariaLabel]="t('admin.trials.filterLabel')"
        (activeChange)="setFilter($event)"
      />

      @if (loading()) {
        <app-loading variant="detail" [label]="t('common.loading')" />
      } @else if (failed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
      } @else if (trials().length === 0) {
        <app-empty-state
          icon="hourglass"
          [message]="t(filter() === 'active' ? 'admin.trials.emptyActive' : 'admin.trials.empty')"
          [hint]="t('admin.trials.emptyHint')"
        />
      } @else {
        <ul class="trials" data-testid="trials">
          @for (trial of trials(); track trial.id) {
            <li class="trial" [class.trial--overdue]="trial.overdue" [attr.data-trial]="trial.id">
              <div class="trial__head">
                <div>
                  <h2 class="trial__name">
                    @if (trial.user_id != null) {
                      <a [routerLink]="['/users', trial.user_id]">{{ trial.username }}</a>
                    } @else {
                      {{ trial.username }}
                    }
                    @if (characterOf(trial); as character) {
                      <span class="trial__character">{{ character }}</span>
                    }
                  </h2>
                  <p class="trial__dates">{{ datesLine(trial) }}</p>
                </div>
                <app-status-chip
                  [value]="statusValue(trial)"
                  [label]="statusLabel(trial)"
                  [toneOverride]="statusTone(trial)"
                />
              </div>

              <dl class="trial__stats">
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.attendance') }}</dt>
                  <dd>
                    {{ trial.stats.events_attended }} / {{ trial.stats.events_total }}
                    ({{ percent(trial.stats.attendance_rate) }})
                  </dd>
                </div>
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.fights') }}</dt>
                  <dd>{{ trial.stats.fights }}</dd>
                </div>
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.killsDeaths') }}</dt>
                  <dd>{{ trial.stats.kills }} / {{ trial.stats.deaths }}</dd>
                </div>
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.killFame') }}</dt>
                  <dd>{{ number(trial.stats.kill_fame) }}</dd>
                </div>
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.deathFame') }}</dt>
                  <dd>{{ number(trial.stats.death_fame) }}</dd>
                </div>
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.itemPower') }}</dt>
                  <dd>{{ trial.stats.avg_item_power == null ? '—' : number(trial.stats.avg_item_power) }}</dd>
                </div>
                <div class="trial__stat">
                  <dt>{{ t('admin.trials.lastFight') }}</dt>
                  <dd>{{ trial.stats.last_fight_at ? date(trial.stats.last_fight_at) : '—' }}</dd>
                </div>
              </dl>

              @if (trial.status === 'active') {
                <div class="trial__actions">
                  <button
                    type="button"
                    class="btn btn--primary"
                    [disabled]="busyId() === trial.id"
                    (click)="decide(trial, 'keep')"
                  >
                    {{ t('admin.trials.keep') }}
                  </button>
                  <button
                    type="button"
                    class="btn btn--outline"
                    [disabled]="busyId() === trial.id"
                    (click)="confirmRemove.set(trial)"
                  >
                    {{ t('admin.trials.remove') }}
                  </button>
                  <div class="trial__extend">
                    <app-select
                      size="sm"
                      [options]="extensionOptions()"
                      [value]="''"
                      [placeholder]="t('admin.trials.extend')"
                      [ariaLabel]="t('admin.trials.extendLabel', { name: trial.username })"
                      [disabled]="busyId() === trial.id"
                      (valueChange)="extend(trial, $event)"
                    />
                  </div>
                </div>
              }
            </li>
          }
        </ul>
      }
    </app-page-stack>

    @if (confirmRemove(); as trial) {
      <app-dialog
        size="sm"
        [title]="t('admin.trials.removeTitle', { name: trial.username })"
        (closed)="confirmRemove.set(null)"
      >
        <p class="text-sm">{{ t('admin.trials.removeBody') }}</p>
        <div dialogFooter class="flex flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="confirmRemove.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            data-testid="confirm-remove"
            [disabled]="busyId() === trial.id"
            (click)="decide(trial, 'remove')"
          >
            {{ t('admin.trials.remove') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminTrials {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly filter = signal<TrialFilter>('active');
  protected readonly trials = signal<TrialView[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly busyId = signal<number | null>(null);
  protected readonly confirmRemove = signal<TrialView | null>(null);

  protected readonly filterTabs = computed<readonly TabOption[]>(() => [
    { id: 'active', label: this.t('admin.trials.filterActive') },
    { id: 'ended', label: this.t('admin.trials.filterEnded') },
    { id: 'all', label: this.t('admin.trials.filterAll') },
  ]);
  protected readonly extensionOptions = computed<readonly SelectOption[]>(() =>
    EXTENSION_DAYS.map((days) => ({
      value: String(days),
      label: this.t('admin.trials.extendDays', { days }),
    })),
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected setFilter(id: string): void {
    if (id !== 'active' && id !== 'ended' && id !== 'all') return;
    if (id === this.filter()) return;
    this.filter.set(id);
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      const trials = await firstValueFrom(
        this.api.get<TrialView[]>('api/trials', { status: this.filter() }),
      );
      this.trials.set(trials);
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async decide(trial: TrialView, decision: Decision): Promise<void> {
    this.busyId.set(trial.id);
    try {
      const request =
        decision === 'keep'
          ? this.api.post<TrialDecisionView>(`api/trials/${trial.id}/keep`, {})
          : this.api.post<TrialDecisionView>(`api/trials/${trial.id}/remove`, {});
      const result = await firstValueFrom(request);
      this.confirmRemove.set(null);
      this.replace(result.trial);
      const done = decision === 'keep' ? 'admin.trials.kept' : 'admin.trials.removed';
      this.toasts.success(this.t(done, { name: trial.username }));
      if (!result.roles_updated) {
        this.toasts.error(this.t('admin.trials.rolesNotUpdated'));
      }
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.busyId.set(null);
    }
  }

  protected async extend(trial: TrialView, value: string): Promise<void> {
    const days = Number(value);
    if (!Number.isInteger(days) || days <= 0) return;
    this.busyId.set(trial.id);
    try {
      const result = await firstValueFrom(
        this.api.post<TrialDecisionView>(`api/trials/${trial.id}/extend`, { days }),
      );
      this.replace(result.trial);
      this.toasts.success(
        this.t('admin.trials.extended', { name: trial.username, date: this.date(result.trial.ends_at) }),
      );
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.busyId.set(null);
    }
  }

  /** Puts the updated trial in place, or drops it when it no longer matches the filter. */
  private replace(updated: TrialView): void {
    const filter = this.filter();
    const keep =
      filter === 'all' || (filter === 'active' ? updated.status === 'active' : updated.status !== 'active');
    this.trials.update((trials) =>
      keep
        ? trials.map((trial) => (trial.id === updated.id ? updated : trial))
        : trials.filter((trial) => trial.id !== updated.id),
    );
  }

  protected characterOf(trial: TrialView): string | null {
    const character = trial.stats.character ?? trial.ingame_name ?? null;
    return character && character !== trial.username ? character : null;
  }

  protected datesLine(trial: TrialView): string {
    const started = this.date(trial.started_at);
    if (trial.status !== 'active' && trial.ended_at) {
      return this.t('admin.trials.datesEnded', { start: started, end: this.date(trial.ended_at) });
    }
    return this.t('admin.trials.datesActive', { start: started, end: this.date(trial.ends_at) });
  }

  protected statusValue(trial: TrialView): string {
    return trial.status === 'active' && trial.overdue ? 'overdue' : trial.status;
  }

  protected statusLabel(trial: TrialView): string {
    switch (this.statusValue(trial)) {
      case 'overdue':
        return this.t('admin.trials.statusOverdue');
      case 'active':
        return this.t('admin.trials.statusActive');
      case 'converted':
        return this.t('admin.trials.statusKept');
      case 'removed':
        return this.t('admin.trials.statusRemoved');
      default:
        return trial.status;
    }
  }

  protected statusTone(trial: TrialView): 'info' | 'warning' | 'success' | 'neutral' {
    switch (this.statusValue(trial)) {
      case 'overdue':
        return 'warning';
      case 'active':
        return 'info';
      case 'converted':
        return 'success';
      default:
        return 'neutral';
    }
  }

  protected date(iso: string): string {
    return new Date(iso).toLocaleDateString(this.translate.locale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  protected number(value: number): string {
    return Math.round(value).toLocaleString(this.translate.locale());
  }

  protected percent(rate: number): string {
    return `${Math.round(rate)}%`;
  }
}
