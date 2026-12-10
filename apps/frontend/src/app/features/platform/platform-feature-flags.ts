import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { TenantFeaturesView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { featureIcon } from './platform-feature-icon';
import { PlatformSwitch } from './platform-switch';
import { PLATFORM_STYLES } from './platform.styles';

type StateFilter = 'all' | 'on' | 'off';

/** One catalog feature as the page shows it: the saved value, the pending value and where each comes from. */
interface FlagRow {
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  /** Value stored for this tenant on the server. */
  readonly saved: boolean;
  /** Value the officer is editing (equals `saved` until they change it). */
  readonly enabled: boolean;
  /** The tenant has an explicit stored value for this flag (otherwise the default applies). */
  readonly overridden: boolean;
  /** `null` when the tenant has no rank, so the rank has no say. */
  readonly allowedByRank: boolean | null;
  readonly changed: boolean;
}

const MENU_DISCARD = 'discard';
const FORM_ID = 'platform-feature-flags-form';

/**
 * Global feature flags for one tenant on the control plane, laid out like the admin Modules page
 * (RJK74): one card per catalog feature with a switch.
 *
 * Each card also says what the tenant's rank allows, whether the tenant has an explicit value and
 * whether the switch differs from the saved value. Turning a feature off asks for confirmation on
 * save.
 */
@Component({
  selector: 'app-platform-feature-flags',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, EmptyState, ErrorState, Icon, Loading, PageHeader, PlatformSwitch, StatusChip],
  styles: [
    PLATFORM_STYLES,
    `
      .ff-unsaved {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        margin-inline-start: auto;
        font-size: var(--ui-text-md);
        font-weight: 600;
        color: var(--color-warning);
      }
      .ff-unsaved__dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background: currentColor;
      }
    `,
  ],
  template: `
    <app-page-header
      [title]="t('platform.features.title')"
      [subtitle]="t('platform.features.subtitle')"
      [badge]="tenantId"
      [backLink]="['/platform/tenants', tenantId]"
      [backLabel]="t('platform.features.backToTenant')"
      [menuItems]="menuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onMenu($event)"
    >
      <button type="submit" class="btn btn--primary" [attr.form]="formId" [disabled]="!canSave()">
        {{ saving() ? t('common.loading') : t('common.save') }}
      </button>
    </app-page-header>

    <div class="pf-stack">
      @if (loading()) {
        <app-loading variant="lines" [label]="t('common.loading')" [rows]="6" />
      } @else if (loadFailed()) {
        <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
      } @else if (rows().length === 0) {
        <app-empty-state icon="sparkles" [message]="t('platform.features.empty')" />
      } @else {
        <div class="grid gap-5">
          <div class="pf-filters">
            <div class="pf-search" role="search" [attr.aria-label]="t('platform.features.search')">
              <app-icon name="search" size="1rem" />
              <label class="sr-only" for="feature-search">{{ t('platform.features.search') }}</label>
              <input
                id="feature-search"
                type="search"
                autocomplete="off"
                [placeholder]="t('platform.features.searchPlaceholder')"
                [value]="query()"
                (input)="onQuery($event)"
              />
            </div>
            <div class="pf-chips" role="group" [attr.aria-label]="t('platform.features.stateFilter')">
              @for (chip of stateChips(); track chip.id) {
                <button
                  type="button"
                  class="pf-chip"
                  [attr.aria-pressed]="stateFilter() === chip.id"
                  (click)="stateFilter.set(chip.id)"
                >
                  {{ chip.label }}
                  <span class="pf-chip__count">{{ chip.count }}</span>
                </button>
              }
              <button
                type="button"
                class="pf-chip"
                [attr.aria-pressed]="changedOnly()"
                (click)="changedOnly.set(!changedOnly())"
              >
                {{ t('platform.features.changedOnly') }}
                <span class="pf-chip__count">{{ dirtyCount() }}</span>
              </button>
            </div>
            @if (dirtyCount() > 0) {
              <span class="ff-unsaved" role="status">
                <span class="ff-unsaved__dot" aria-hidden="true"></span>
                {{ t('platform.features.unsavedSummary', { count: dirtyCount() }) }}
              </span>
            }
          </div>

          <form [id]="formId" (submit)="onSave($event)">
            <fieldset class="m-0 min-w-0 border-0 p-0" [disabled]="saving()">
              <legend class="sr-only">{{ t('platform.features.title') }}</legend>
              @if (visibleRows().length > 0) {
                <ul class="pf-modules">
                  @for (row of visibleRows(); track row.key) {
                    <li class="pf-module" [class.pf-module--off]="!row.enabled" data-flag-row>
                      <span class="pf-icon-box pf-icon-box--lg" aria-hidden="true">
                        <app-icon [name]="icon(row.key)" size="1.25rem" />
                      </span>
                      <div class="pf-module__text">
                        <span class="pf-module__name">{{ row.name }}</span>
                        <span class="pf-module__desc" [id]="'flag-' + row.key + '-desc'">
                          {{ row.description || row.key }}
                        </span>
                        @if (row.description) {
                          <span class="pf-cell-sub">{{ row.key }}</span>
                        }
                        <span class="pf-module__meta">
                          @if (row.allowedByRank === null) {
                            <app-status-chip value="no-rank" [label]="t('platform.features.noRank')" toneOverride="neutral" [showDot]="false" />
                          } @else if (row.allowedByRank) {
                            <app-status-chip value="rank-allows" [label]="t('platform.features.rankAllows')" toneOverride="success" [showDot]="false" />
                          } @else {
                            <app-status-chip value="rank-denies" [label]="t('platform.features.rankDenies')" toneOverride="neutral" [showDot]="false" />
                          }
                          <app-status-chip
                            [value]="row.overridden ? 'override' : 'default'"
                            [label]="row.overridden ? t('platform.features.sourceOverride') : t('platform.features.sourceDefault')"
                            toneOverride="neutral"
                            [showDot]="false"
                          />
                          @if (row.changed) {
                            <app-status-chip value="unsaved" [label]="t('platform.features.unsaved')" toneOverride="warning" />
                          }
                        </span>
                      </div>
                      <app-platform-switch
                        [inputId]="'flag-' + row.key"
                        [name]="row.key"
                        [label]="row.name"
                        [hideLabel]="true"
                        [describedBy]="'flag-' + row.key + '-desc'"
                        [checked]="row.enabled"
                        [disabled]="saving()"
                        (checkedChange)="onToggle(row.key, $event)"
                      />
                    </li>
                  }
                </ul>
              } @else {
                <app-empty-state compact icon="search" [message]="t('ui.table.noMatches')" />
              }
            </fieldset>
          </form>
        </div>
      }
    </div>

    @if (confirmOpen()) {
      <app-dialog [title]="t('platform.features.confirmTitle')" icon="alert" size="sm" (closed)="confirmOpen.set(false)">
        <div class="grid gap-3">
          <p class="text-sm">{{ t('platform.features.confirmBody') }}</p>
          <ul class="grid gap-1 text-sm list-disc pl-5">
            @for (row of turningOff(); track row.key) {
              <li>{{ row.name }} <span class="font-mono text-xs">{{ row.key }}</span></li>
            }
          </ul>
        </div>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="confirmOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger" [disabled]="saving()" (click)="confirmSave()">
            {{ t('platform.features.confirmAction') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class PlatformFeatureFlags {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly route = inject(ActivatedRoute);

  protected readonly tenantId = this.route.snapshot.paramMap.get('tenantId') ?? '';
  protected readonly formId = FORM_ID;
  protected readonly icon = featureIcon;
  protected readonly view = signal<TenantFeaturesView | null>(null);
  /** Local edits keyed by flag key; cleared on load and after a successful save. */
  protected readonly overrides = signal<Record<string, boolean>>({});
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly confirmOpen = signal(false);

  protected readonly query = signal('');
  protected readonly stateFilter = signal<StateFilter>('all');
  protected readonly changedOnly = signal(false);

  protected readonly rows = computed<readonly FlagRow[]>(() => {
    const data = this.view();
    if (!data) {
      return [];
    }
    const stored = new Map(data.flags.map((flag) => [flag.key, flag.enabled]));
    const local = this.overrides();
    const hasRank = !!data.rank_id;
    const allowed = new Set(data.allowed_keys ?? []);
    return data.catalog.map((item) => {
      const saved = stored.get(item.key) ?? false;
      const enabled = local[item.key] ?? saved;
      return {
        key: item.key,
        name: item.display_name,
        description: item.description,
        saved,
        enabled,
        overridden: stored.has(item.key),
        allowedByRank: hasRank ? allowed.has(item.key) : null,
        changed: enabled !== saved,
      };
    });
  });

  protected readonly dirtyCount = computed(() => this.rows().filter((row) => row.changed).length);
  protected readonly turningOff = computed(() =>
    this.rows().filter((row) => row.changed && !row.enabled),
  );
  protected readonly canSave = computed(
    () => !this.loading() && !this.loadFailed() && !this.saving() && this.dirtyCount() > 0,
  );

  protected readonly visibleRows = computed(() => {
    const needle = this.query().trim().toLowerCase();
    const state = this.stateFilter();
    const changedOnly = this.changedOnly();
    return this.rows().filter((row) => {
      if (state === 'on' && !row.enabled) return false;
      if (state === 'off' && row.enabled) return false;
      if (changedOnly && !row.changed) return false;
      if (!needle) return true;
      return (
        row.name.toLowerCase().includes(needle) ||
        row.key.toLowerCase().includes(needle) ||
        (row.description ?? '').toLowerCase().includes(needle)
      );
    });
  });

  /** State pills with counts over the whole catalog (the pending values, not the saved ones). */
  protected readonly stateChips = computed(() => {
    const rows = this.rows();
    const on = rows.filter((row) => row.enabled).length;
    return [
      { id: 'all' as const, label: this.t('common.all'), count: rows.length },
      { id: 'on' as const, label: this.t('platform.features.filterOn'), count: on },
      { id: 'off' as const, label: this.t('platform.features.filterOff'), count: rows.length - on },
    ];
  });

  protected readonly menuItems = computed<MenuItem[]>(() => [
    { id: MENU_DISCARD, label: this.t('platform.features.discard'), disabled: this.dirtyCount() === 0 },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected onToggle(key: string, enabled: boolean): void {
    this.overrides.update((current) => ({ ...current, [key]: enabled }));
  }

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected onMenu(id: string): void {
    if (id === MENU_DISCARD) {
      this.overrides.set({});
    }
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const data = await firstValueFrom(
        this.api.get<TenantFeaturesView>(`api/platform/tenants/${this.tenantId}/features`),
      );
      this.view.set(data);
      this.overrides.set({});
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected onSave(event: SubmitEvent): void {
    event.preventDefault();
    if (!this.canSave()) {
      return;
    }
    if (this.turningOff().length > 0) {
      this.confirmOpen.set(true);
      return;
    }
    void this.persist();
  }

  protected confirmSave(): void {
    this.confirmOpen.set(false);
    void this.persist();
  }

  private async persist(): Promise<void> {
    this.saving.set(true);
    try {
      const data = await firstValueFrom(
        this.api.put<TenantFeaturesView>(`api/platform/tenants/${this.tenantId}/features`, {
          flags: this.rows().map((row) => ({ key: row.key, enabled: row.enabled })),
        }),
      );
      this.view.set(data);
      this.overrides.set({});
      this.toasts.success(this.t('platform.features.saved'));
    } catch {
      this.toasts.error(this.t('platform.features.saveFailed'));
    } finally {
      this.saving.set(false);
    }
  }
}
