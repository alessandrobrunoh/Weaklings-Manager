import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { PermissionMatrix, RolePermissionsView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { FilterBar } from '../../shared/components/filter-bar/filter-bar';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import type { MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { groupLabel, groupPermissions, permissionParts, type PermissionGroup } from './permission-groups';

/** Save feedback shown above the matrix. */
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Column tints, in rank order. Roles carry no colour of their own, so the tint only tells the
 * columns apart; the role name in the header is what identifies a column.
 */
const COLUMN_TONES = [
  'var(--color-primary)',
  'var(--color-info)',
  'var(--color-special)',
  'var(--color-success)',
  'var(--color-warning)',
] as const;

/** Verb words of the permission keys, translated for the row titles. */
const VERB_KEYS: Readonly<Record<string, TranslationKey>> = {
  view: 'admin.permissions.verb.view',
  view_others: 'admin.permissions.verb.viewOthers',
  create: 'admin.permissions.verb.create',
  edit: 'admin.permissions.verb.edit',
  delete: 'admin.permissions.verb.delete',
  manage: 'admin.permissions.verb.manage',
  use: 'admin.permissions.verb.use',
  request: 'admin.permissions.verb.request',
  adjudicate: 'admin.permissions.verb.adjudicate',
  ingest: 'admin.permissions.verb.ingest',
  issue: 'admin.permissions.verb.issue',
  adjust: 'admin.permissions.verb.adjust',
  submit: 'admin.permissions.verb.submit',
  broadcast: 'admin.permissions.verb.broadcast',
  share: 'admin.permissions.verb.share',
  leave: 'admin.permissions.verb.leave',
  accept: 'admin.permissions.verb.accept',
  reload: 'admin.permissions.verb.reload',
};

/**
 * Role x permission matrix in one card: roles are columns in rank order, permissions are rows
 * grouped by area under an uppercase label. Each box grants one permission to one role and saves
 * on its own. The filter bar narrows the rows (search, area) and the columns (roles shown).
 * The shell draws the admin sidebar around this page.
 */
@Component({
  selector: 'app-admin-permissions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Checkbox, EmptyState, ErrorState, FilterBar, Icon, Loading, PageHeader, PageStack, Select],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }

    .save-state {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      min-height: 1.5rem;
      font-size: var(--ui-text-sm);
      color: var(--color-text-secondary);
    }
    .save-state--saved {
      color: var(--color-success);
    }
    .save-state--error {
      color: var(--color-error);
    }
    .save-state__spin {
      animation: permissions-spin 900ms linear infinite;
    }
    @keyframes permissions-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .save-state__spin {
        animation: none;
      }
    }

    .matrix-card {
      position: relative;
      max-height: min(75vh, 48rem);
      overflow: auto;
      overscroll-behavior: contain;
      padding: 0.5rem 1.5rem 1rem;
      border-radius: var(--radius-2xl);
      background-color: var(--color-surface);
    }
    .matrix-card:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    @media (max-width: 40rem) {
      .matrix-card {
        padding-inline: 0.75rem;
      }
    }

    .matrix-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: var(--ui-text-md, 15px);
    }
    .matrix-table th,
    .matrix-table td {
      vertical-align: middle;
    }

    .matrix-table thead th {
      position: sticky;
      top: 0;
      z-index: 2;
      padding: 1rem 0.5rem;
      border-bottom: 1px solid var(--color-border);
      background-color: var(--color-surface);
      color: var(--col-tone, var(--color-text));
      font-size: var(--ui-text-sm, 14px);
      font-weight: 700;
      text-align: center;
      min-width: 7rem;
      white-space: nowrap;
    }

    .matrix-table .sticky-col {
      position: sticky;
      left: 0;
      z-index: 1;
      min-width: 12rem;
      max-width: 22rem;
      padding: 0.625rem 1rem 0.625rem 0;
      background-color: var(--color-surface);
      text-align: left;
      font-weight: 500;
    }
    .matrix-table thead th.sticky-col {
      z-index: 3;
      color: var(--color-text-tertiary, var(--color-text-secondary));
    }

    .perm-title {
      color: var(--color-text);
      font-size: var(--ui-text-md, 15px);
      font-weight: 500;
    }
    .perm-key {
      margin-top: 0.125rem;
      color: var(--color-text-tertiary, var(--color-text-secondary));
      font-size: var(--ui-text-xs);
      overflow-wrap: anywhere;
    }

    .matrix-cell {
      padding: 0;
      text-align: center;
    }
    .cell-hit {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      min-height: 2.75rem;
      cursor: pointer;
    }
    .cell-hit {
      --checkbox-accent: var(--col-tone, var(--color-primary));
    }

    .group-row th {
      position: static;
      padding: 1.25rem 0 0.375rem;
      background: transparent;
      text-align: left;
    }
    .group-row:not(:first-child) th {
      border-top: 1px solid var(--color-border);
    }
    .group-toggle {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.25rem 0;
      border: 0;
      background: transparent;
      color: var(--color-text-tertiary, var(--color-text-secondary));
      font: inherit;
      font-size: var(--ui-text-xs, 12px);
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
    }
    .group-toggle:hover {
      color: var(--color-text);
    }
    .group-toggle:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .group-count {
      color: var(--color-text-tertiary, var(--color-text-secondary));
      font-weight: 600;
      letter-spacing: 0;
    }

    .group-footer-row th,
    .group-footer-row td {
      padding-bottom: 0.75rem;
    }
    .group-footer-row th {
      color: var(--color-text-tertiary, var(--color-text-secondary));
      font-size: var(--ui-text-xs, 12px);
    }
    .group-bulk {
      padding: 0.25rem 0.625rem;
      border: 0;
      border-radius: var(--radius-pills);
      background: transparent;
      color: var(--color-text-secondary);
      font: inherit;
      font-size: var(--ui-text-xs, 12px);
      font-weight: 600;
      cursor: pointer;
    }
    .group-bulk:hover {
      background: var(--color-surface-2);
      color: var(--color-text);
    }
    .group-bulk:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    .matrix-footnote {
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
    }
  `,
  template: `
    <app-page-header
      [title]="t('nav.admin.permissions')"
      [subtitle]="t('admin.permissions.subtitle')"
      [menuItems]="menuItems()"
      [menuLabel]="t('ui.menu.moreActions')"
      (menuSelect)="onMenu($event)"
    />

    @if (loading()) {
      <app-loading variant="table" />
    } @else if (matrix(); as data) {
      <app-page-stack>
        <app-filter-bar
          [searchLabel]="t('admin.permissions.searchPlaceholder')"
          [searchPlaceholder]="t('admin.permissions.searchPlaceholder')"
          [query]="searchQuery()"
          [activeCount]="activeFilterCount()"
          (queryChange)="searchQuery.set($event)"
          (clear)="clearFilters()"
        >
          <div filterPrimary class="filter-field">
            <label class="filter-field__label" for="perm-filter-area">{{ t('admin.permissions.area') }}</label>
            <app-select
              inputId="perm-filter-area"
              size="sm"
              [options]="moduleOptions()"
              [value]="selectedModule()"
              (valueChange)="onModuleChange($event)"
            />
          </div>

          <fieldset class="filter-field">
            <legend class="filter-field__label">{{ t('admin.permissions.showRoles') }}</legend>
            <div class="flex flex-wrap gap-x-4 gap-y-1">
              @for (role of rankedRoles(); track role.role_id) {
                <app-checkbox
                  [inputId]="'perm-role-visible-' + role.role_id"
                  [label]="role.role_name"
                  [checked]="isRoleVisible(role.role_id)"
                  [disabled]="isOnlyVisibleRole(role.role_id)"
                  (checkedChange)="toggleRoleVisibility(role.role_id)"
                />
              }
            </div>
          </fieldset>
        </app-filter-bar>

        <div
          class="save-state"
          [class.save-state--saved]="saveState() === 'saved'"
          [class.save-state--error]="saveState() === 'error'"
          role="status"
          aria-live="polite"
        >
          @switch (saveState()) {
            @case ('saving') {
              <app-icon name="refresh" size="0.875rem" class="save-state__spin" />
              <span>{{ t('admin.permissions.saving') }}</span>
            }
            @case ('saved') {
              <app-icon name="check" size="0.875rem" />
              <span>{{ t('admin.permissions.saved') }}</span>
            }
            @case ('error') {
              <app-icon name="alert" size="0.875rem" />
              <span>{{ t('admin.permissions.saveError') }}</span>
            }
            @default {
              <span>{{ t('admin.permissions.saveIdle') }}</span>
            }
          }
          <span class="sm:hidden">{{ t('admin.permissions.scrollHint') }}</span>
        </div>

        @if (filteredGroups().length === 0) {
          <app-empty-state [message]="t('admin.permissions.emptyMatch')" icon="shield">
            @if (activeFilterCount() > 0) {
              <button type="button" class="btn btn--soft btn--sm" (click)="clearFilters()">
                {{ t('common.clearFilters') }}
              </button>
            }
          </app-empty-state>
        } @else {
          <div class="matrix-card" role="region" tabindex="0" [attr.aria-label]="t('admin.permissions.matrixLabel')">
            <table class="matrix-table">
              <caption class="sr-only">{{ t('admin.permissions.matrixLabel') }}</caption>
              <thead>
                <tr>
                  <th scope="col" class="sticky-col">
                    <span class="sr-only">{{ t('admin.permissions.permission') }}</span>
                  </th>
                  @for (role of visibleRoles(); track role.role_id) {
                    <th scope="col" [style.--col-tone]="roleTone(role.role_id)">{{ role.role_name }}</th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (group of filteredGroups(); track group.resource) {
                  <tr class="group-row">
                    <th scope="colgroup" [attr.colspan]="visibleRoles().length + 1">
                      <button
                        type="button"
                        class="group-toggle"
                        [attr.aria-expanded]="!isGroupCollapsed(group.resource)"
                        (click)="toggleGroupCollapse(group.resource)"
                      >
                        <app-icon
                          [name]="isGroupCollapsed(group.resource) ? 'chevron-right' : 'chevron-down'"
                          size="0.75rem"
                        />
                        <span>{{ groupLabel(group.resource) }}</span>
                        <span class="group-count">{{ group.keys.length }}</span>
                      </button>
                    </th>
                  </tr>

                  @if (!isGroupCollapsed(group.resource)) {
                    @for (permission of group.keys; track permission) {
                      <tr>
                        <th scope="row" class="sticky-col">
                          <div class="perm-title">{{ permissionTitle(permission, group.resource) }}</div>
                          <div class="mono perm-key">{{ permission }}</div>
                        </th>
                        @for (role of visibleRoles(); track role.role_id) {
                          <td class="matrix-cell" [style.--col-tone]="roleTone(role.role_id)">
                            <!-- The whole cell stays a pointer target; the checkbox is the keyboard target. -->
                            <div
                              class="cell-hit"
                              (click)="$event.target === $event.currentTarget && toggle(role, permission, !hasPermission(role, permission))"
                            >
                              <app-checkbox
                                [inputId]="'perm-cell-' + role.role_id + '-' + permission"
                                [label]="t('admin.permissions.cellLabel', { permission: permission, role: role.role_name })"
                                [labelHidden]="true"
                                [checked]="hasPermission(role, permission)"
                                (checkedChange)="toggle(role, permission, $event)"
                              />
                            </div>
                          </td>
                        }
                      </tr>
                    }

                    <tr class="group-footer-row">
                      <th scope="row" class="sticky-col">{{ t('admin.permissions.toggleGroup') }}</th>
                      @for (role of visibleRoles(); track role.role_id) {
                        @let allGranted = groupFullyGranted(role, group.keys);
                        <td class="matrix-cell">
                          <button
                            type="button"
                            class="group-bulk"
                            [attr.aria-label]="t('admin.permissions.groupCellLabel', { action: allGranted ? t('admin.permissions.clearGroup') : t('admin.permissions.grantGroup'), area: groupLabel(group.resource), role: role.role_name })"
                            (click)="toggleGroup(role, group.keys, !allGranted)"
                          >
                            {{ allGranted ? t('admin.permissions.clearGroup') : t('admin.permissions.grantGroup') }}
                          </button>
                        </td>
                      }
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>
          <p class="matrix-footnote">{{ t('admin.permissions.hint') }}</p>
        }
      </app-page-stack>
    } @else {
      <app-error-state
        [message]="t('admin.loadError')"
        [retryLabel]="t('common.retry')"
        (retry)="load()"
      />
    }
  `,
})
export class AdminPermissions {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly loading = signal(true);
  protected readonly matrix = signal<PermissionMatrix | null>(null);

  /** Saves in flight; the matrix stays editable while they run. */
  private readonly pendingSaves = signal(0);
  /** Outcome of the most recent save, shown until the next one starts. */
  private readonly saveOutcome = signal<'saved' | 'error' | null>(null);
  /** Saves are queued per role so each one starts from the matrix the last one left. */
  private readonly saveQueues = new Map<string, Promise<void>>();

  protected readonly searchQuery = signal('');
  protected readonly selectedModule = signal<string>('all');
  protected readonly selectedRoleIds = signal<ReadonlySet<string>>(new Set());
  protected readonly collapsedGroups = signal<ReadonlySet<string>>(new Set());

  protected readonly groupLabel = groupLabel;

  protected readonly saveState = computed<SaveState>(() =>
    this.pendingSaves() > 0 ? 'saving' : (this.saveOutcome() ?? 'idle'),
  );

  protected readonly permissionGroups = computed(() => {
    const matrix = this.matrix();
    if (!matrix) {
      return [];
    }
    return groupPermissions(matrix.permission_catalog, matrix.available_permissions);
  });

  protected readonly allModules = computed<string[]>(() => {
    const groups = this.permissionGroups();
    return [...new Set(groups.map((g) => g.resource))].sort();
  });

  protected readonly moduleOptions = computed<SelectOption[]>(() => [
    { value: 'all', label: this.t('admin.permissions.allModules') },
    ...this.allModules().map((mod) => ({ value: mod, label: groupLabel(mod) })),
  ]);

  /** Role names per permission key, across all roles (not only the visible columns). */
  private readonly grantedByKey = computed(() => {
    const map = new Map<string, string[]>();
    for (const role of this.matrix()?.roles ?? []) {
      for (const permission of role.permissions) {
        const names = map.get(permission) ?? [];
        names.push(role.role_name);
        map.set(permission, names);
      }
    }
    return map;
  });

  /** Every role in rank order: highest priority first, then by name. */
  protected readonly rankedRoles = computed<RolePermissionsView[]>(() =>
    [...(this.matrix()?.roles ?? [])].sort(
      (a, b) => b.priority - a.priority || a.role_name.localeCompare(b.role_name),
    ),
  );

  /** Column tint per role id, fixed by rank so hiding a column does not repaint the others. */
  private readonly toneByRole = computed(() => {
    const tones = new Map<string, string>();
    this.rankedRoles().forEach((role, index) => {
      tones.set(role.role_id, COLUMN_TONES[index % COLUMN_TONES.length]);
    });
    return tones;
  });

  protected readonly visibleRoles = computed<RolePermissionsView[]>(() => {
    const roles = this.rankedRoles();
    const selected = this.selectedRoleIds();
    if (selected.size === 0) {
      return roles;
    }
    return roles.filter((role) => selected.has(role.role_id));
  });

  protected readonly filteredGroups = computed<PermissionGroup[]>(() => {
    const groups = this.permissionGroups();
    const query = this.searchQuery().trim().toLowerCase();
    const mod = this.selectedModule();

    return groups
      .filter((group) => mod === 'all' || group.resource === mod)
      .map((group) => {
        if (!query) {
          return group;
        }
        return {
          ...group,
          keys: group.keys.filter((key) => key.toLowerCase().includes(query)),
        };
      })
      .filter((group) => group.keys.length > 0);
  });

  protected readonly activeFilterCount = computed<number>(() => {
    const roles = this.matrix()?.roles.length ?? 0;
    return (
      (this.searchQuery().trim() ? 1 : 0) +
      (this.selectedModule() !== 'all' ? 1 : 0) +
      (this.visibleRoles().length < roles ? 1 : 0)
    );
  });

  protected readonly menuItems = computed<MenuItem[]>(() => [
    { id: 'expand', label: this.t('admin.permissions.expandAll'), icon: 'chevron-down' },
    { id: 'collapse', label: this.t('admin.permissions.collapseAll'), icon: 'chevron-right' },
    { id: 'reload', label: this.t('admin.permissions.reloadDefinitions'), icon: 'refresh', separatorBefore: true },
  ]);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      const data = this.matrix();
      // Guard on `data.roles.length` too: with zero roles the "select all"
      // set built below would itself be empty, so `selectedRoleIds().size`
      // would stay 0 and this effect — which both reads and writes that
      // same signal — would set a new (still-empty) Set forever.
      if (data && data.roles.length > 0 && this.selectedRoleIds().size === 0) {
        this.selectedRoleIds.set(new Set(data.roles.map((r) => r.role_id)));
      }
    });

    void this.load();
  }

  protected roleTone(roleId: string): string {
    return this.toneByRole().get(roleId) ?? COLUMN_TONES[0];
  }

  /** Row title in plain words: "Edit builds", "Manage applications". */
  protected permissionTitle(permission: string, resource: string): string {
    const { verb, object } = permissionParts(permission);
    if (!verb) {
      return permission;
    }
    const verbKey = VERB_KEYS[verb];
    return this.t('admin.permissions.actionTitle', {
      verb: verbKey ? this.t(verbKey) : verb,
      object: object || groupLabel(resource).toLowerCase(),
    });
  }

  protected grantedRoleNames(permission: string): string[] {
    return this.grantedByKey().get(permission) ?? [];
  }

  protected onMenu(id: string): void {
    if (id === 'expand') {
      this.expandAll();
    } else if (id === 'collapse') {
      this.collapseAll();
    } else if (id === 'reload') {
      void this.reload();
    }
  }

  protected onModuleChange(value: string): void {
    this.selectedModule.set(value || 'all');
  }

  protected toggleRoleVisibility(roleId: string): void {
    this.selectedRoleIds.update((set) => {
      const next = new Set(set);
      if (next.has(roleId)) {
        if (next.size > 1) {
          next.delete(roleId);
        }
      } else {
        next.add(roleId);
      }
      return next;
    });
  }

  protected selectAllRoles(): void {
    const matrix = this.matrix();
    if (matrix) {
      this.selectedRoleIds.set(new Set(matrix.roles.map((r) => r.role_id)));
    }
  }

  protected isRoleVisible(roleId: string): boolean {
    return this.selectedRoleIds().has(roleId);
  }

  /** The last visible role cannot be hidden, so its box is locked on. */
  protected isOnlyVisibleRole(roleId: string): boolean {
    return this.visibleRoles().length === 1 && this.isRoleVisible(roleId);
  }

  protected isGroupCollapsed(resource: string): boolean {
    return this.collapsedGroups().has(resource);
  }

  protected toggleGroupCollapse(resource: string): void {
    this.collapsedGroups.update((set) => {
      const next = new Set(set);
      if (next.has(resource)) {
        next.delete(resource);
      } else {
        next.add(resource);
      }
      return next;
    });
  }

  protected expandAll(): void {
    this.collapsedGroups.set(new Set());
  }

  protected collapseAll(): void {
    const all = this.permissionGroups().map((g) => g.resource);
    this.collapsedGroups.set(new Set(all));
  }

  protected clearFilters(): void {
    this.searchQuery.set('');
    this.selectedModule.set('all');
    this.selectAllRoles();
  }

  protected hasPermission(role: RolePermissionsView, permission: string): boolean {
    return role.permissions.includes(permission);
  }

  protected groupFullyGranted(role: RolePermissionsView, keys: readonly string[]): boolean {
    return keys.every((key) => role.permissions.includes(key));
  }

  protected toggle(role: RolePermissionsView, permission: string, checked: boolean): Promise<void> {
    return this.enqueueSave(role.role_id, (current) =>
      checked
        ? [...new Set([...current, permission])]
        : current.filter((p) => p !== permission),
    );
  }

  protected toggleGroup(role: RolePermissionsView, keys: readonly string[], grant: boolean): Promise<void> {
    return this.enqueueSave(role.role_id, (current) =>
      grant
        ? [...new Set([...current, ...keys])]
        : current.filter((permission) => !keys.includes(permission)),
    );
  }

  /**
   * Saves one role's permissions. The change is applied to the permissions
   * the role holds when its turn in the queue comes, so two quick clicks on
   * the same role cannot overwrite each other.
   */
  private enqueueSave(roleId: string, mutate: (current: readonly string[]) => string[]): Promise<void> {
    this.pendingSaves.update((n) => n + 1);
    this.saveOutcome.set(null);
    const previous = this.saveQueues.get(roleId) ?? Promise.resolve();
    const run = previous
      .then(() => this.persist(roleId, mutate))
      .finally(() => {
        this.pendingSaves.update((n) => n - 1);
        if (this.saveQueues.get(roleId) === run) {
          this.saveQueues.delete(roleId);
        }
      });
    this.saveQueues.set(roleId, run);
    return run;
  }

  private async persist(roleId: string, mutate: (current: readonly string[]) => string[]): Promise<void> {
    const role = this.matrix()?.roles.find((r) => r.role_id === roleId);
    if (!role) {
      return;
    }
    try {
      const updated = await firstValueFrom(
        this.api.put<PermissionMatrix>(
          `api/admin/roles/${encodeURIComponent(roleId)}/permissions`,
          { permissions: mutate(role.permissions) },
        ),
      );
      this.matrix.set(updated);
      this.saveOutcome.set('saved');
    } catch {
      this.saveOutcome.set('error');
      this.toasts.error(this.t('admin.permissions.saveError'));
      await this.load();
    }
  }

  protected async reload(): Promise<void> {
    try {
      await firstValueFrom(this.api.post<string>('api/admin/permissions/reload'));
      this.toasts.success(this.t('admin.reloaded'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    }
  }

  /** The first load shows a skeleton; later reloads refresh the matrix in place. */
  protected async load(): Promise<void> {
    if (!this.matrix()) {
      this.loading.set(true);
    }
    try {
      const matrix = await firstValueFrom(this.api.get<PermissionMatrix>('api/admin/permissions'));
      this.matrix.set(matrix);
    } catch {
      this.toasts.error(this.t('admin.loadError'));
    } finally {
      this.loading.set(false);
    }
  }
}
