import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type { PlatformTenant } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { Dialog } from '../../shared/components/dialog/dialog';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { PLATFORM_STYLES } from './platform.styles';

/** One pill of the filter row: a kind or a status, each with its count. */
type TenantView = 'all' | 'guild' | 'alliance' | 'suspended' | 'provisioning';

interface ViewChip {
  readonly id: TenantView;
  readonly label: string;
  /** Null while loading, so the pill never shows a zero that is not a result. */
  readonly count: number | null;
}

const VIEW_MATCH: Readonly<Record<TenantView, (row: PlatformTenant) => boolean>> = {
  all: () => true,
  guild: (row) => row.kind !== 'alliance',
  alliance: (row) => row.kind === 'alliance',
  suspended: (row) => row.status === 'suspended',
  provisioning: (row) => row.status === 'provisioning',
};

/**
 * Control-plane tenant list (Members & users layout, RmQh0): register, suspend and resume Discord
 * servers (guilds and alliances).
 *
 * A search box and one row of pills (All, Guilds, Alliances, Suspended, and Provisioning while any
 * tenant is in that state) filter the rows already loaded; each pill counts every tenant, not the
 * filtered subset. Each name links to the tenant detail page.
 */
@Component({
  selector: 'app-platform-tenants',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [PLATFORM_STYLES],
  imports: [DataTable, DataTableCell, Dialog, Icon, Menu, PageHeader, RouterLink, StatusChip],
  template: `
    <app-page-header [title]="t('platform.tenants.title')" [subtitle]="t('platform.tenants.subtitle')">
      <button type="button" class="btn btn--primary inline-flex items-center gap-2" (click)="createOpen.set(true)">
        <app-icon name="plus" size="1rem" />
        {{ t('platform.tenants.create') }}
      </button>
    </app-page-header>

    <div class="pf-stack">
      <div class="grid gap-4">
        <div class="pf-filters">
          <div class="pf-search" role="search" [attr.aria-label]="t('platform.tenants.searchLabel')">
            <app-icon name="search" size="1rem" />
            <label class="sr-only" for="tenant-search">{{ t('platform.tenants.searchLabel') }}</label>
            <input
              id="tenant-search"
              type="search"
              autocomplete="off"
              [placeholder]="t('platform.tenants.searchPlaceholder')"
              [value]="query()"
              (input)="onQuery($event)"
            />
          </div>
          <div class="pf-chips" role="group" [attr.aria-label]="t('platform.tenants.summary.label')">
            @for (chip of viewChips(); track chip.id) {
              <button
                type="button"
                class="pf-chip"
                [attr.data-view]="chip.id"
                [attr.aria-pressed]="view() === chip.id"
                (click)="view.set(chip.id)"
              >
                {{ chip.label }}
                <span class="pf-chip__count">{{ chip.count ?? '—' }}</span>
              </button>
            }
          </div>
        </div>

        <app-data-table
          [columns]="columns()"
          [rows]="visibleRows()"
          [loading]="loading()"
          [error]="loadFailed()"
          (retry)="load()"
          [trackBy]="trackById"
          [hideSearch]="true"
          [emptyLabel]="emptyLabel()"
          emptyIcon="users"
          mobileLayout="stack"
          [pageSize]="25"
          [ariaLabel]="t('platform.tenants.title')"
        >
          <ng-template dataTableCell="name" let-row>
            <a class="pf-cell-title" [routerLink]="['/platform/tenants', row.id]">{{ row.name }}</a>
            <span class="pf-cell-sub">{{ row.id }}</span>
          </ng-template>
          <ng-template dataTableCell="kind" let-row>
            <span class="pf-cell-muted inline-flex items-center gap-2">
              <app-icon [name]="row.kind === 'alliance' ? 'link' : 'shield'" size="0.9375rem" />
              {{ kindLabel(row.kind) }}
            </span>
          </ng-template>
          <ng-template dataTableCell="rank" let-row>
            @if (row.rank_name) {
              <span class="pf-tag">{{ row.rank_name }}</span>
            } @else {
              <span class="pf-cell-muted">—</span>
            }
          </ng-template>
          <ng-template dataTableCell="status" let-row>
            <app-status-chip [value]="row.status" [label]="statusLabel(row.status)" [toneOverride]="statusTone(row.status)" />
          </ng-template>
          <ng-template dataTableCell="created" let-row>
            <span class="pf-cell-muted num">{{ formatDate(row.created_at) }}</span>
          </ng-template>
          <ng-template dataTableCell="actions" let-row>
            <div class="flex justify-end">
              <app-menu
                [items]="rowMenu(row)"
                [label]="t('platform.tenants.rowActions', { name: row.name })"
                (itemSelect)="onRowAction(row, $event)"
              />
            </div>
          </ng-template>
        </app-data-table>
      </div>
    </div>

    @if (createOpen()) {
      <app-dialog
        [title]="t('platform.tenants.createTitle')"
        [subtitle]="t('platform.tenants.createHint')"
        size="sm"
        (closed)="createOpen.set(false)"
      >
        <form id="create-tenant-form" class="grid gap-4" (submit)="onCreate($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <label class="block" for="tenant-id">
            <span class="label">
              {{ t('platform.tenants.id') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input
              id="tenant-id"
              class="input"
              name="id"
              type="text"
              inputmode="numeric"
              pattern="[0-9]+"
              required
              autocomplete="off"
              [value]="newId()"
              (input)="onText(newId, $event)"
            />
          </label>
          <label class="block" for="tenant-name">
            <span class="label">
              {{ t('platform.tenants.name') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input
              id="tenant-name"
              class="input"
              name="name"
              type="text"
              required
              autocomplete="off"
              [value]="newName()"
              (input)="onText(newName, $event)"
            />
          </label>
          <label class="block" for="tenant-slug">
            <span class="label">{{ t('platform.tenants.slug') }} ({{ t('common.optional') }})</span>
            <input
              id="tenant-slug"
              class="input"
              name="slug"
              type="text"
              autocomplete="off"
              [value]="newSlug()"
              (input)="onText(newSlug, $event)"
            />
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="createOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button type="submit" class="btn btn--primary" form="create-tenant-form" [disabled]="creating()">
            {{ creating() ? t('common.loading') : t('platform.tenants.create') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class PlatformTenants {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly tenants = signal<PlatformTenant[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly busyId = signal<string | null>(null);
  protected readonly createOpen = signal(false);
  protected readonly creating = signal(false);
  protected readonly newId = signal('');
  protected readonly newName = signal('');
  protected readonly newSlug = signal('');

  protected readonly query = signal('');
  protected readonly view = signal<TenantView>('all');

  /** Rows that pass the search text and the selected pill. */
  protected readonly visibleRows = computed<readonly PlatformTenant[]>(() => {
    const needle = this.query().trim().toLowerCase();
    const matches = VIEW_MATCH[this.view()];
    return this.tenants().filter((row) => {
      if (!matches(row)) {
        return false;
      }
      if (!needle) {
        return true;
      }
      return [row.name, row.id, row.slug, row.owner_discord_id, row.rank_name].some((field) =>
        field?.toLowerCase().includes(needle),
      );
    });
  });

  /** Pills with counts over every loaded tenant; Provisioning only appears while it applies. */
  protected readonly viewChips = computed<readonly ViewChip[]>(() => {
    const loaded = !this.loading();
    const rows = this.tenants();
    const count = (view: TenantView): number | null =>
      loaded ? rows.filter(VIEW_MATCH[view]).length : null;
    const chips: ViewChip[] = [
      { id: 'all', label: this.t('common.all'), count: count('all') },
      { id: 'guild', label: this.t('platform.tenants.view.guilds'), count: count('guild') },
      { id: 'alliance', label: this.t('platform.tenants.view.alliances'), count: count('alliance') },
      { id: 'suspended', label: this.t('platform.tenants.status.suspended'), count: count('suspended') },
    ];
    if ((count('provisioning') ?? 0) > 0 || this.view() === 'provisioning') {
      chips.push({
        id: 'provisioning',
        label: this.t('platform.tenants.status.provisioning'),
        count: count('provisioning'),
      });
    }
    return chips;
  });

  protected readonly emptyLabel = computed<TranslationKey>(() =>
    this.query().trim() || this.view() !== 'all' ? 'ui.table.noMatches' : 'platform.tenants.empty',
  );

  protected readonly columns = computed<readonly DataTableColumn<PlatformTenant>[]>(() => [
    { key: 'name', label: 'platform.tenants.tenant', accessor: (row) => row.name },
    { key: 'kind', label: 'platform.tenants.kind', accessor: (row) => row.kind ?? '' },
    { key: 'rank', label: 'platform.tenants.rank', accessor: (row) => row.rank_name ?? '' },
    { key: 'status', label: 'platform.tenants.status', accessor: (row) => row.status },
    { key: 'created', label: 'platform.tenants.created', accessor: (row) => row.created_at ?? '' },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ]);

  protected readonly trackById = (row: PlatformTenant) => row.id;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected onText(target: ReturnType<typeof signal<string>>, event: Event): void {
    target.set((event.target as HTMLInputElement).value);
  }

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected kindLabel(kind: string | undefined): string {
    if (kind === 'guild') {
      return this.t('platform.tenants.kind.guild');
    }
    if (kind === 'alliance') {
      return this.t('platform.tenants.kind.alliance');
    }
    return '—';
  }

  protected statusLabel(status: string): string {
    if (status === 'active') {
      return this.t('platform.tenants.status.active');
    }
    if (status === 'suspended') {
      return this.t('platform.tenants.status.suspended');
    }
    if (status === 'provisioning') {
      return this.t('platform.tenants.status.provisioning');
    }
    return status;
  }

  protected statusTone(status: string): 'success' | 'warning' | 'info' | 'neutral' {
    if (status === 'active') {
      return 'success';
    }
    if (status === 'suspended') {
      return 'warning';
    }
    return status === 'provisioning' ? 'info' : 'neutral';
  }

  protected formatDate(value: string | null): string {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) {
      return '—';
    }
    return new Intl.DateTimeFormat(this.translate.locale(), { dateStyle: 'medium' }).format(date);
  }

  /** Row actions: suspend an active tenant, resume a suspended one. */
  protected rowMenu(row: PlatformTenant): readonly MenuItem[] {
    const busy = this.busyId() === row.id;
    const items: MenuItem[] = [];
    if (row.status === 'active') {
      items.push({ id: 'suspend', label: this.t('platform.tenants.suspend'), danger: true, disabled: busy });
    } else if (row.status === 'suspended') {
      items.push({ id: 'resume', label: this.t('platform.tenants.resume'), disabled: busy });
    }
    return items;
  }

  protected onRowAction(row: PlatformTenant, id: string): void {
    if (id === 'suspend') {
      void this.setStatus(row, 'suspended');
    } else if (id === 'resume') {
      void this.setStatus(row, 'active');
    }
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const rows = await firstValueFrom(this.api.get<PlatformTenant[]>('api/platform/tenants'));
      this.tenants.set(rows);
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async setStatus(row: PlatformTenant, status: 'active' | 'suspended'): Promise<void> {
    this.busyId.set(row.id);
    try {
      const updated = await firstValueFrom(
        this.api.patch<PlatformTenant>(`api/platform/tenants/${row.id}`, { status }),
      );
      this.tenants.update((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      this.toasts.success(this.t('platform.tenants.updatedToast'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.busyId.set(null);
    }
  }

  protected async onCreate(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const id = this.newId().trim();
    const name = this.newName().trim();
    const slug = this.newSlug().trim();
    if (!id || !name) {
      return;
    }
    this.creating.set(true);
    try {
      const created = await firstValueFrom(
        this.api.post<PlatformTenant>('api/platform/tenants', {
          id,
          name,
          slug: slug || undefined,
        }),
      );
      this.tenants.update((list) => [...list, created]);
      this.createOpen.set(false);
      this.newId.set('');
      this.newName.set('');
      this.newSlug.set('');
      this.toasts.success(this.t('platform.tenants.createdToast'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.creating.set(false);
    }
  }
}
