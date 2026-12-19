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
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import type { DataTableColumn } from '../../shared/components/data-table/data-table-column';
import { Dialog } from '../../shared/components/dialog/dialog';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { KIND_LABELS } from '../admin/admin-progression-rewards';
import {
  INVENTORY_KINDS,
  INVENTORY_STATUSES,
  type InventoryItem,
  type InventoryItemCreate,
  type InventoryItemUpdate,
  ITEM_REWARD_KINDS,
  isItemId,
  normalizeItemId,
} from '../admin/progression-admin.models';

type StatusFilter = 'open' | 'all' | (typeof INVENTORY_STATUSES)[number];

const STATUS_LABELS: Readonly<Record<string, TranslationKey>> = {
  available: 'inventory.status.available',
  requested: 'inventory.status.requested',
  delivered: 'inventory.status.delivered',
};

const STATUS_TONES: Readonly<Record<string, 'info' | 'warning' | 'success'>> = {
  available: 'info',
  requested: 'warning',
  delivered: 'success',
};

const SOURCE_LABELS: Readonly<Record<string, TranslationKey>> = {
  pass_level: 'inventory.source.pass',
  season_end: 'inventory.source.seasonEnd',
  admin: 'inventory.source.admin',
};

/** Item being added (`id` null) or edited. Numbers stay strings while typed. */
interface ItemDialog {
  id: number | null;
  kind: string;
  title: string;
  description: string;
  item_identifier: string;
  quantity: string;
  silver_amount: string;
  status: string;
  note: string;
}

type ItemDialogField = Exclude<keyof ItemDialog, 'id'>;

/**
 * One member's inventory on their member page, for officers with `progression.rewards.deliver`.
 * Requested items come first (the backend orders them) so the officer can hand them over in game
 * and mark them delivered; officers also add items to this member, edit and remove them.
 */
@Component({
  selector: 'app-member-inventory',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, DataTableCell, Dialog, Icon, Menu, Select, StatusChip],
  styles: `
    :host {
      display: grid;
      gap: 0.75rem;
    }
    .inv-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.75rem;
    }
    .inv-head__title {
      margin: 0;
      font-size: var(--ui-text-lg, 1.125rem);
      font-weight: 700;
    }
    .inv-head__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 0.5rem;
    }
  `,
  template: `
    <div class="inv-head">
      <div>
        <h2 id="member-inventory-heading" class="inv-head__title">{{ t('inventory.title') }}</h2>
        <p class="hint mt-1">{{ t('admin.inventory.subtitle') }}</p>
      </div>
      <div class="inv-head__actions">
        <div class="grid gap-1.5">
          <span id="member-inventory-status" class="label">{{ t('common.status') }}</span>
          <app-select
            size="sm"
            [options]="statusOptions()"
            [value]="status()"
            ariaLabelledBy="member-inventory-status"
            (valueChange)="setStatus($event)"
          />
        </div>
        <button type="button" class="btn btn--soft btn--sm" (click)="openCreate()">
          <app-icon name="plus" size="1rem" />
          {{ t('admin.inventory.add') }}
        </button>
      </div>
    </div>

    <app-data-table
      [columns]="columns"
      [rows]="visible()"
      [loading]="loading()"
      [error]="loadFailed()"
      [trackBy]="trackItem"
      [ariaLabel]="t('inventory.title')"
      [bordered]="true"
      [hideSearch]="true"
      [hidePageSize]="true"
      [pageSize]="25"
      [syncUrl]="false"
      emptyLabel="admin.inventory.empty"
      emptyIcon="backpack"
      mobileLayout="stack"
    >
      <ng-template dataTableCell="item" let-row>
        <div class="grid gap-0.5">
          <span class="font-semibold">{{ row.title }}</span>
          <span class="text-xs" style="color: var(--color-text-secondary)">{{
            itemDetail(row)
          }}</span>
        </div>
      </ng-template>
      <ng-template dataTableCell="source" let-row>{{ t(sourceLabel(row.source)) }}</ng-template>
      <ng-template dataTableCell="status" let-row>
        <app-status-chip
          [value]="row.status"
          [toneOverride]="statusTone(row.status)"
          [label]="t(statusLabel(row.status))"
        />
      </ng-template>
      <ng-template dataTableCell="when" let-row>
        <span class="num">{{ formatDate(row.requested_at ?? row.created_at) }}</span>
      </ng-template>
      <ng-template dataTableCell="actions" let-row>
        <div class="flex items-center justify-end gap-2">
          @if (row.status !== 'delivered') {
            <button
              type="button"
              class="btn btn--soft btn--sm"
              [disabled]="busy() === row.id"
              [attr.aria-label]="
                t('admin.inventory.deliverNamed', { name: row.title, member: displayName() })
              "
              (click)="deliver(row)"
            >
              {{ t('admin.inventory.deliver') }}
            </button>
          }
          <app-menu
            [items]="rowMenu()"
            [label]="t('admin.progression.rewardActions', { name: row.title })"
            (itemSelect)="onRowAction(row, $event)"
          />
        </div>
      </ng-template>
    </app-data-table>

    @if (dialog(); as d) {
      <app-dialog
        [title]="t(d.id === null ? 'admin.inventory.add' : 'admin.inventory.edit')"
        (closed)="dialog.set(null)"
      >
        <form id="member-inventory-form" class="grid gap-4" (submit)="save($event)">
          <p class="text-xs" style="color: var(--color-text-secondary)">
            {{ t('validation.requiredLegend') }}
          </p>
          <p class="hint">{{ t('admin.inventory.owner', { name: displayName() }) }}</p>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="grid content-start gap-1.5">
              <span class="label">
                {{ t('admin.progression.rewardTitle') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input
                class="input"
                type="text"
                maxlength="60"
                required
                [value]="d.title"
                (input)="patch('title', $event)"
              />
            </label>
            <div class="grid content-start gap-1.5">
              <span id="member-inventory-kind-label" class="label">
                {{ t('admin.progression.rewardKind') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-select
                [options]="kindOptions()"
                [value]="d.kind"
                [required]="true"
                ariaLabelledBy="member-inventory-kind-label"
                (valueChange)="setValue('kind', $event)"
              />
            </div>
          </div>
          <label class="grid gap-1.5">
            <span class="label">{{ t('admin.progression.rewardDescription') }}</span>
            <textarea
              class="input min-h-20"
              maxlength="280"
              [value]="d.description"
              (input)="patch('description', $event)"
            ></textarea>
          </label>
          @if (isItemKind(d.kind)) {
            <div class="grid gap-4 sm:grid-cols-2">
              @if (d.kind === 'item') {
                <label class="grid content-start gap-1.5">
                  <span class="label">{{ t('admin.progression.rewardItemId') }}</span>
                  <input
                    class="input mono"
                    type="text"
                    maxlength="80"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="T8_CAPEITEM_MORGANA@1"
                    aria-describedby="member-inventory-item-hint"
                    [value]="d.item_identifier"
                    (input)="patch('item_identifier', $event)"
                  />
                  <span id="member-inventory-item-hint" class="hint">{{
                    t('admin.progression.rewardItemIdHint')
                  }}</span>
                </label>
              }
              <label class="grid content-start gap-1.5">
                <span class="label">
                  {{
                    t(
                      d.kind === 'regear'
                        ? 'admin.progression.rewardRegearCount'
                        : 'admin.progression.rewardQuantity'
                    )
                  }}
                </span>
                <input
                  class="input mono"
                  type="number"
                  min="1"
                  max="9999"
                  step="1"
                  [value]="d.quantity"
                  (input)="patch('quantity', $event)"
                />
              </label>
            </div>
          }
          @if (d.kind === 'silver') {
            <label class="grid gap-1.5">
              <span class="label">{{ t('admin.progression.rewardSilverAmount') }}</span>
              <input
                class="input mono"
                type="number"
                min="1"
                step="1"
                aria-describedby="member-inventory-silver-hint"
                [value]="d.silver_amount"
                (input)="patch('silver_amount', $event)"
              />
              <span id="member-inventory-silver-hint" class="hint">{{
                t('admin.inventory.silverHint')
              }}</span>
            </label>
          }
          @if (d.id !== null) {
            <div class="grid content-start gap-1.5">
              <span id="member-inventory-status-label" class="label">{{ t('common.status') }}</span>
              <app-select
                [options]="editStatusOptions()"
                [value]="d.status"
                ariaLabelledBy="member-inventory-status-label"
                (valueChange)="setValue('status', $event)"
              />
            </div>
          }
          <label class="grid gap-1.5">
            <span class="label">{{ t('admin.inventory.note') }}</span>
            <input
              class="input"
              type="text"
              maxlength="200"
              aria-describedby="member-inventory-note-hint"
              [value]="d.note"
              (input)="patch('note', $event)"
            />
            <span id="member-inventory-note-hint" class="hint">{{
              t('admin.inventory.noteHint')
            }}</span>
          </label>
        </form>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="dialog.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            form="member-inventory-form"
            class="btn btn--primary"
            [disabled]="saving()"
          >
            {{ t(d.id === null ? 'admin.inventory.add' : 'common.save') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (deleting(); as item) {
      <app-dialog
        [title]="t('admin.inventory.deleteTitle')"
        tone="danger"
        (closed)="deleting.set(null)"
      >
        <p>{{ t('admin.inventory.deleteBody', { name: item.title, member: displayName() }) }}</p>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="deleting.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            [disabled]="saving()"
            (click)="confirmDelete(item)"
          >
            {{ t('admin.inventory.deleteConfirm', { name: item.title }) }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class MemberInventory {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Member whose inventory is shown. */
  readonly userId = input.required<number>();
  /** Member's name, for the dialogs and toasts. */
  readonly displayName = input.required<string>();

  protected readonly items = signal<InventoryItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly busy = signal<number | null>(null);
  protected readonly status = signal<StatusFilter>('open');
  protected readonly dialog = signal<ItemDialog | null>(null);
  protected readonly deleting = signal<InventoryItem | null>(null);
  private loadToken = 0;

  protected readonly columns: readonly DataTableColumn<InventoryItem>[] = [
    { key: 'item', label: 'admin.inventory.item', accessor: (row) => row.title },
    { key: 'source', label: 'admin.inventory.source', accessor: (row) => row.source },
    { key: 'status', label: 'common.status', accessor: (row) => row.status },
    {
      key: 'when',
      label: 'admin.inventory.when',
      align: 'right',
      accessor: (row) => row.requested_at ?? row.created_at,
    },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ];

  protected readonly trackItem = (row: InventoryItem) => row.id;

  protected readonly rowMenu = computed<MenuItem[]>(() => [
    { id: 'edit', label: this.t('common.edit') },
    { id: 'delete', label: this.t('common.delete'), danger: true, separatorBefore: true },
  ]);

  protected readonly statusOptions = computed<SelectOption[]>(() => [
    { value: 'open', label: this.t('admin.inventory.statusOpen') },
    { value: 'requested', label: this.t('inventory.status.requested') },
    { value: 'available', label: this.t('inventory.status.available') },
    { value: 'delivered', label: this.t('inventory.status.delivered') },
    { value: 'all', label: this.t('admin.inventory.statusAll') },
  ]);

  protected readonly editStatusOptions = computed<SelectOption[]>(() =>
    INVENTORY_STATUSES.map((status) => ({ value: status, label: this.t(STATUS_LABELS[status]) })),
  );

  protected readonly kindOptions = computed<SelectOption[]>(() =>
    INVENTORY_KINDS.map((kind) => ({ value: kind, label: this.kindLabel(kind) })),
  );

  /** Loaded rows; "open" hides delivered items. */
  protected readonly visible = computed(() =>
    this.status() === 'open'
      ? this.items().filter((row) => row.status !== 'delivered')
      : this.items(),
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      const userId = this.userId();
      untracked(() => void this.load(userId));
    });
  }

  async load(userId: number = this.userId()): Promise<void> {
    const token = ++this.loadToken;
    this.loading.set(true);
    this.loadFailed.set(false);
    const status = this.status();
    try {
      const rows = await firstValueFrom(
        this.api.get<InventoryItem[]>('api/progression/inventory/items', {
          user_id: userId,
          status: status === 'open' || status === 'all' ? undefined : status,
        }),
      );
      if (token === this.loadToken) {
        this.items.set(Array.isArray(rows) ? rows : []);
      }
    } catch {
      if (token === this.loadToken) {
        this.loadFailed.set(true);
      }
    } finally {
      if (token === this.loadToken) {
        this.loading.set(false);
      }
    }
  }

  protected setStatus(value: string): void {
    const allowed: readonly string[] = ['open', 'all', ...INVENTORY_STATUSES];
    this.status.set((allowed.includes(value) ? value : 'open') as StatusFilter);
    void this.load();
  }

  protected kindLabel(kind: string): string {
    const key = KIND_LABELS[kind];
    return key ? this.t(key) : kind;
  }

  protected isItemKind(kind: string): boolean {
    return ITEM_REWARD_KINDS.includes(kind);
  }

  protected statusLabel(status: string): TranslationKey {
    return STATUS_LABELS[status] ?? 'inventory.status.available';
  }

  protected statusTone(status: string): 'info' | 'warning' | 'success' {
    return STATUS_TONES[status] ?? 'info';
  }

  protected sourceLabel(source: string): TranslationKey {
    return SOURCE_LABELS[source] ?? 'inventory.source.admin';
  }

  protected itemDetail(row: InventoryItem): string {
    const parts = [this.kindLabel(row.kind)];
    if (row.item_identifier) {
      parts.push(`${row.item_identifier} ×${row.quantity}`);
    } else if (row.kind === 'regear') {
      parts.push(`${this.t('admin.progression.rewardRegearCount')}: ${row.quantity}`);
    }
    if (row.kind === 'silver' && row.silver_amount) {
      parts.push(
        this.t('pass.pop.silver', {
          amount: row.silver_amount.toLocaleString(this.translate.locale()),
        }),
      );
    }
    if (row.note) {
      parts.push(row.note);
    }
    return parts.join(' · ');
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? iso
      : new Intl.DateTimeFormat(this.translate.locale(), { dateStyle: 'medium' }).format(date);
  }

  protected onRowAction(row: InventoryItem, action: string): void {
    if (action === 'edit') {
      this.openEdit(row);
    } else if (action === 'delete') {
      this.deleting.set(row);
    }
  }

  protected openCreate(): void {
    this.dialog.set({
      id: null,
      kind: 'item',
      title: '',
      description: '',
      item_identifier: '',
      quantity: '1',
      silver_amount: '',
      status: 'available',
      note: '',
    });
  }

  private openEdit(row: InventoryItem): void {
    this.dialog.set({
      id: row.id,
      kind: row.kind,
      title: row.title,
      description: row.description ?? '',
      item_identifier: row.item_identifier ?? '',
      quantity: String(row.quantity ?? 1),
      silver_amount: row.silver_amount ? String(row.silver_amount) : '',
      status: row.status,
      note: row.note ?? '',
    });
  }

  protected patch(field: ItemDialogField, event: Event): void {
    this.setValue(field, (event.target as HTMLInputElement | HTMLTextAreaElement).value);
  }

  protected setValue(field: ItemDialogField, value: string): void {
    this.dialog.update((dialog) => (dialog ? { ...dialog, [field]: value } : dialog));
  }

  protected async save(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const dialog = this.dialog();
    if (!dialog || this.saving()) {
      return;
    }
    const itemId = this.isItemKind(dialog.kind) ? normalizeItemId(dialog.item_identifier) : '';
    if (itemId && !isItemId(itemId)) {
      this.toasts.error(this.t('admin.progression.rewardItemIdInvalid'));
      return;
    }
    const fields = {
      kind: dialog.kind,
      title: dialog.title.trim(),
      description: dialog.description.trim() || null,
      item_identifier: itemId || null,
      quantity: this.isItemKind(dialog.kind) && dialog.quantity ? Number(dialog.quantity) : 1,
      silver_amount:
        dialog.kind === 'silver' && dialog.silver_amount ? Number(dialog.silver_amount) : null,
      note: dialog.note.trim() || null,
    };
    this.saving.set(true);
    try {
      if (dialog.id === null) {
        const body: InventoryItemCreate = { ...fields, user_ids: [this.userId()] };
        await firstValueFrom(
          this.api.post<InventoryItem[]>('api/progression/inventory/items', body),
        );
        this.toasts.success(this.t('admin.inventory.addedTo', { name: this.displayName() }));
      } else {
        const body: InventoryItemUpdate = { ...fields, status: dialog.status };
        await firstValueFrom(
          this.api.patch<InventoryItem>(`api/progression/inventory/items/${dialog.id}`, body),
        );
        this.toasts.success(this.t('admin.inventory.saved'));
      }
      this.dialog.set(null);
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async deliver(row: InventoryItem): Promise<void> {
    this.busy.set(row.id);
    try {
      const updated = await firstValueFrom(
        this.api.patch<InventoryItem>(`api/progression/inventory/items/${row.id}`, {
          status: 'delivered',
        }),
      );
      this.items.update((rows) => rows.map((item) => (item.id === updated.id ? updated : item)));
      this.toasts.success(
        this.t('admin.inventory.delivered', { name: row.title, member: this.displayName() }),
      );
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.busy.set(null);
    }
  }

  protected async confirmDelete(item: InventoryItem): Promise<void> {
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.delete(`api/progression/inventory/items/${item.id}`));
      this.deleting.set(null);
      this.items.update((rows) => rows.filter((row) => row.id !== item.id));
      this.toasts.success(this.t('admin.inventory.deleted'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }
}
