import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { FeatureCatalogItem, TenantFeaturesView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { ADMIN_SETTINGS_STYLES } from './admin-settings.styles';

type FeatureArea = 'combat' | 'members' | 'economy' | 'platform' | 'other';

/** Display order of the feature areas; areas without features are hidden. */
const AREA_ORDER: readonly FeatureArea[] = ['combat', 'members', 'economy', 'platform', 'other'];

const AREA_LABEL_KEYS: Record<FeatureArea, TranslationKey> = {
  combat: 'admin.features.area.combat',
  members: 'admin.features.area.members',
  economy: 'admin.features.area.economy',
  platform: 'admin.features.area.platform',
  other: 'admin.features.area.other',
};

/** Area of each known catalog key. Unknown keys fall into the "other" area. */
const FEATURE_AREAS: Partial<Record<string, FeatureArea>> = {
  comps: 'combat',
  tests: 'combat',
  battles: 'combat',
  intel: 'combat',
  events: 'members',
  applications: 'members',
  warns: 'members',
  progression: 'members',
  bank: 'economy',
  splits: 'economy',
  'splits.paid': 'economy',
  regears: 'economy',
  siphoned: 'economy',
  giveaways: 'economy',
  regolamento: 'platform',
  sidebar: 'platform',
};

/** Card icon of each known catalog key; unknown keys get the generic one. */
const FEATURE_ICONS: Partial<Record<string, IconName>> = {
  comps: 'users',
  tests: 'activity',
  battles: 'swords',
  intel: 'chart',
  events: 'calendar',
  applications: 'list',
  warns: 'alert',
  progression: 'trophy',
  bank: 'bank',
  splits: 'coins',
  'splits.paid': 'percent',
  regears: 'shield',
  siphoned: 'zap',
  giveaways: 'sparkles',
  regolamento: 'list',
  sidebar: 'menu',
};

/** Keys the platform switches on and off; no Rank can change them. Mirrors the backend `FEATURE_SIDEBAR`. */
const PLATFORM_FEATURE_KEYS: ReadonlySet<string> = new Set(['sidebar']);

interface FeatureRow extends FeatureCatalogItem {
  /** Value stored on the server. */
  saved: boolean;
  /** Value shown, including unsaved local edits. */
  enabled: boolean;
  /** Set when the feature cannot be changed here; the reason is shown under the name. */
  lockReason: TranslationKey | null;
  icon: IconName;
}

interface FeatureGroup {
  area: FeatureArea;
  rows: FeatureRow[];
}

/**
 * Modules: whole features switched on or off for the guild.
 *
 * Each module is a card with its icon, name, description and a switch, in a three-column grid
 * grouped by area. Modules outside the Rank, and platform-managed modules, are listed but locked
 * with the reason. Switches only change the draft; the header Save writes every editable module.
 */
@Component({
  selector: 'app-admin-features',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, PageHeader, PageStack],
  styles: [
    ADMIN_SETTINGS_STYLES,
    `
      .modules-form {
        display: grid;
        gap: 2rem;
      }
      .modules-form fieldset {
        display: grid;
        gap: 2rem;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
      }
      .area {
        display: grid;
        gap: 0.75rem;
      }
      .area__title {
        margin: 0;
        color: var(--color-text-muted);
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .module-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr));
        gap: 1rem;
      }
      .module {
        display: flex;
        align-items: center;
        gap: 1rem;
        min-width: 0;
        padding: 1.375rem;
        border-radius: var(--radius-cards);
        background: var(--color-surface);
        cursor: pointer;
        transition: opacity 150ms ease;
      }
      .module--off {
        opacity: 0.6;
      }
      .module--locked {
        cursor: not-allowed;
      }
      .module:has(.switch:focus-visible) {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .module__text {
        display: grid;
        flex: 1 1 0;
        gap: 0.125rem;
        min-width: 0;
      }
      .module__name {
        color: var(--color-text);
        font-size: 1rem;
        font-weight: 700;
      }
      .module__desc {
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .module__lock {
        display: inline-flex;
        align-items: flex-start;
        gap: 0.25rem;
        margin-top: 0.25rem;
        color: var(--color-text-muted);
        font-size: 0.75rem;
        font-weight: 600;
      }
      .module__lock app-icon {
        flex-shrink: 0;
        margin-top: 0.0625rem;
      }
      .modules-form .switch:disabled {
        opacity: 1;
      }
    `,
  ],
  template: `
    <app-page-header [title]="t('admin.features.title')" [subtitle]="t('admin.features.subtitle')">
      <button
        type="submit"
        form="modules-form"
        class="btn btn--primary"
        [disabled]="saving() || loading() || changedCount() === 0"
      >
        <app-icon name="check" size="1.125rem" />
        {{ saving() ? t('common.loading') : t('common.save') }}
      </button>
    </app-page-header>

    <app-page-stack>
      @if (loading()) {
        <app-loading variant="lines" [label]="t('common.loading')" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else if (rows().length === 0) {
        <app-empty-state [message]="t('admin.features.empty')" />
      } @else {
        <form id="modules-form" class="modules-form" (submit)="onSave($event)">
          <p class="save-state" role="status" aria-live="polite">
            {{ changedCount() > 0 ? t('admin.features.unsaved') : t('admin.features.noChanges') }}
            · {{ t('admin.features.rank') }}: {{ view()?.rank_name ?? t('platform.tenants.none') }}
          </p>
          <fieldset [disabled]="saving()">
            <legend class="sr-only">{{ t('admin.features.title') }}</legend>
            @for (group of groups(); track group.area) {
              <section class="area" [attr.aria-labelledby]="'feature-area-' + group.area">
                <h2 class="area__title" [id]="'feature-area-' + group.area">
                  {{ t(areaLabel(group.area)) }}
                </h2>
                <div class="module-grid">
                  @for (item of group.rows; track item.key) {
                    <label
                      class="module"
                      [class.module--off]="!item.enabled"
                      [class.module--locked]="item.lockReason !== null"
                      [attr.for]="'tenant-flag-' + item.key"
                    >
                      <span class="icon-box" aria-hidden="true">
                        <app-icon [name]="item.icon" size="1.25rem" />
                      </span>
                      <span class="module__text">
                        <span class="module__name">{{ item.display_name }}</span>
                        @if (item.description) {
                          <span class="module__desc" [id]="'tenant-flag-' + item.key + '-desc'">{{ item.description }}</span>
                        }
                        @if (item.lockReason) {
                          <span class="module__lock" [id]="'tenant-flag-' + item.key + '-lock'">
                            <app-icon name="lock" size="0.75rem" />
                            {{ t(item.lockReason) }}
                          </span>
                        }
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        class="switch"
                        [id]="'tenant-flag-' + item.key"
                        [name]="item.key"
                        [checked]="item.enabled"
                        [disabled]="item.lockReason !== null || saving()"
                        [attr.aria-describedby]="describedBy(item)"
                        (change)="onToggle(item.key, $event)"
                      />
                    </label>
                  }
                </div>
              </section>
            }
          </fieldset>
        </form>
      }
    </app-page-stack>
  `,
})
export class AdminFeatures {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly view = signal<TenantFeaturesView | null>(null);
  protected readonly overrides = signal<Record<string, boolean>>({});
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);

  protected readonly rows = computed<FeatureRow[]>(() => {
    const data = this.view();
    if (!data) {
      return [];
    }
    const allowed = new Set(data.allowed_keys ?? []);
    const saved = new Map(data.flags.map((flag) => [flag.key, flag.enabled]));
    const local = this.overrides();
    return data.catalog.map((item) => {
      const savedEnabled = saved.get(item.key) ?? false;
      return {
        ...item,
        saved: savedEnabled,
        enabled: local[item.key] ?? savedEnabled,
        lockReason: lockReasonFor(item.key, allowed.has(item.key), data.rank_id != null),
        icon: FEATURE_ICONS[item.key] ?? 'package',
      };
    });
  });

  protected readonly groups = computed<FeatureGroup[]>(() => {
    const byArea = new Map<FeatureArea, FeatureRow[]>();
    for (const row of this.rows()) {
      const area = FEATURE_AREAS[row.key] ?? 'other';
      byArea.set(area, [...(byArea.get(area) ?? []), row]);
    }
    return AREA_ORDER.flatMap((area) => {
      const rows = byArea.get(area);
      if (!rows) {
        return [];
      }
      const sorted = [...rows].sort((a, b) => a.display_name.localeCompare(b.display_name));
      return [{ area, rows: sorted }];
    });
  });

  /** Editable rows whose value differs from the server. */
  protected readonly changedCount = computed(
    () => this.rows().filter((row) => row.lockReason === null && row.enabled !== row.saved).length,
  );

  protected t = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    void this.load();
  }

  protected areaLabel(area: FeatureArea): TranslationKey {
    return AREA_LABEL_KEYS[area];
  }

  protected describedBy(item: FeatureRow): string | null {
    const ids: string[] = [];
    if (item.description) {
      ids.push(`tenant-flag-${item.key}-desc`);
    }
    if (item.lockReason) {
      ids.push(`tenant-flag-${item.key}-lock`);
    }
    return ids.length > 0 ? ids.join(' ') : null;
  }

  protected onToggle(key: string, event: Event): void {
    const enabled = (event.target as HTMLInputElement).checked;
    this.overrides.update((current) => ({ ...current, [key]: enabled }));
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const data = await firstValueFrom(this.api.get<TenantFeaturesView>('api/admin/features'));
      this.view.set(data);
      this.overrides.set({});
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async onSave(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.changedCount() === 0) {
      return;
    }
    this.saving.set(true);
    try {
      // Locked rows are not sent: the server rejects enabling a feature outside the Rank.
      const data = await firstValueFrom(
        this.api.put<TenantFeaturesView>('api/admin/features', {
          flags: this.rows()
            .filter((row) => row.lockReason === null)
            .map((row) => ({ key: row.key, enabled: row.enabled })),
        }),
      );
      this.view.set(data);
      this.overrides.set({});
      this.toasts.success(this.t('admin.features.saved'));
    } catch {
      this.toasts.error(this.t('admin.features.saveFailed'));
    } finally {
      this.saving.set(false);
    }
  }
}

function lockReasonFor(key: string, inRank: boolean, hasRank: boolean): TranslationKey | null {
  if (PLATFORM_FEATURE_KEYS.has(key)) {
    return 'admin.features.lock.platform';
  }
  if (inRank) {
    return null;
  }
  return hasRank ? 'admin.features.lock.rank' : 'admin.features.lock.noRank';
}
