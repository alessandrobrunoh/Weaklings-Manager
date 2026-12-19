import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom, type Observable } from 'rxjs';

import type {
  AddLogisticsMemberRequest,
  CreateLogisticsRequest,
  LogisticsMemberView,
  LogisticsView,
  OrganigramView,
  PaginatedData,
  ReorderLogisticsRequest,
  UpdateLogisticsMemberRequest,
  UpdateLogisticsRequest,
  UserProfile,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { Icon } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';

/** Editable fields of one logistics unit, shared by the create and edit dialog. */
interface UnitDraft {
  name: string;
  description: string;
}

function emptyDraft(): UnitDraft {
  return { name: '', description: '' };
}

function draftFromUnit(unit: LogisticsView): UnitDraft {
  return { name: unit.name, description: unit.description ?? '' };
}

/**
 * The organigram: the staff roles in rank order with the members holding each, then the
 * logistics units in the order the guild chose, each with its members and the role they hold
 * there. Roles come from the Roles page; here a unit is created, renamed, ordered and staffed.
 * Every write returns the whole organigram, which replaces the page state. The shell draws
 * the admin sidebar around this page.
 */
@Component({
  selector: 'app-admin-organigram',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    ADMIN_ACTIVITY_STYLES,
    `
      :host {
        display: block;
      }
      .org-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
        gap: 1rem;
      }
      .org-members {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .org-member {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        min-width: 0;
        padding: 0.25rem 0.625rem 0.25rem 0.25rem;
        border-radius: var(--radius-badges);
        background: var(--color-surface-2);
        font-size: 0.875rem;
        font-weight: 600;
      }
      .org-member--left {
        color: var(--color-text-secondary);
      }
      .org-unit-members {
        display: grid;
        gap: 0.5rem;
        padding: 0 0 1rem;
      }
      .org-unit-member {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 0.75rem;
        padding: 0.5rem 0;
        border-top: 1px solid var(--color-border);
      }
      .org-unit-member__name {
        display: inline-flex;
        flex: 1 1 10rem;
        align-items: center;
        gap: 0.5rem;
        min-width: 0;
      }
      .org-unit-member__role {
        flex: 0 1 11rem;
        min-width: 9rem;
      }
      .org-add {
        padding-top: 0.5rem;
        border-top: 1px solid var(--color-border);
      }
    `,
  ],
  template: `
    <app-page-header
      [title]="t('nav.admin.organigram')"
      [subtitle]="t('admin.organigram.subtitle')"
    >
      <button type="button" class="btn btn--primary" [disabled]="busy()" (click)="openCreate()">
        <app-icon name="plus" size="1rem" />
        {{ t('admin.organigram.create') }}
      </button>
    </app-page-header>

    <app-page-stack>
      @if (loading()) {
        <app-empty-state [message]="t('common.loading')" icon="loader" [compact]="true" />
      } @else if (!view()) {
        <app-empty-state
          [message]="t('admin.organigram.loadError')"
          icon="alert"
          [compact]="true"
        />
        <div>
          <button type="button" class="btn btn--soft" (click)="load()">
            {{ t('common.retry') }}
          </button>
        </div>
      } @else {
        <section class="act-section" [attr.aria-label]="t('admin.organigram.staffTitle')">
          <div class="act-section__head">
            <div>
              <h2 class="act-panel__title">{{ t('admin.organigram.staffTitle') }}</h2>
              <p class="act-panel__hint">{{ t('admin.organigram.staffHint') }}</p>
            </div>
            <a routerLink="/admin/roles" class="btn btn--soft btn--sm">
              {{ t('admin.organigram.openRoles') }}
              <app-icon name="arrow-right" size="0.875rem" />
            </a>
          </div>
          @if (roles().length === 0) {
            <div class="act-panel">
              <app-empty-state
                [message]="t('admin.organigram.staffEmpty')"
                [hint]="t('admin.organigram.staffEmptyHint')"
                icon="users"
              />
            </div>
          } @else {
            <div class="org-grid">
              @for (role of roles(); track trackRole(role)) {
                <div class="act-panel">
                  <div class="act-panel__head">
                    <div>
                      <h3 class="act-panel__title">{{ role.role_name }}</h3>
                      <p class="act-panel__hint">
                        {{ t('admin.organigram.memberCount', { count: role.members.length }) }}
                      </p>
                    </div>
                  </div>
                  <div class="act-panel__body">
                    @if (role.members.length === 0) {
                      <p class="act-row__hint">{{ t('admin.organigram.roleEmpty') }}</p>
                    } @else {
                      <ul class="org-members">
                        @for (member of role.members; track member.user_id) {
                          <li class="org-member">
                            <app-avatar
                              [userId]="member.user_id"
                              [username]="member.display_name"
                              size="xs"
                            />
                            <span>{{ member.display_name }}</span>
                          </li>
                        }
                      </ul>
                    }
                  </div>
                </div>
              }
            </div>
          }
        </section>

        <section class="act-section" [attr.aria-label]="t('admin.organigram.logisticsTitle')">
          <div class="act-section__head">
            <div>
              <h2 class="act-panel__title">{{ t('admin.organigram.logisticsTitle') }}</h2>
              <p class="act-panel__hint">{{ t('admin.organigram.logisticsHint') }}</p>
            </div>
          </div>
          @if (units().length === 0) {
            <div class="act-panel">
              <app-empty-state
                [message]="t('admin.organigram.logisticsEmpty')"
                [hint]="t('admin.organigram.logisticsEmptyHint')"
                icon="building"
              />
            </div>
          }
          @for (unit of units(); track trackUnit(unit); let i = $index) {
            <article class="act-panel">
              <div class="act-panel__head">
                <div>
                  <h3 class="act-panel__title">{{ unit.name }}</h3>
                  @if (unit.description) {
                    <p class="act-panel__hint">{{ unit.description }}</p>
                  }
                </div>
                <div class="act-row__control">
                  <button
                    type="button"
                    class="btn btn--ghost btn--icon btn--sm"
                    [disabled]="busy() || !canMove(unit, -1)"
                    [attr.aria-label]="t('admin.organigram.moveUp', { name: unit.name })"
                    (click)="move(unit, -1)"
                  >
                    <app-icon name="chevron-up" size="1rem" />
                  </button>
                  <button
                    type="button"
                    class="btn btn--ghost btn--icon btn--sm"
                    [disabled]="busy() || !canMove(unit, 1)"
                    [attr.aria-label]="t('admin.organigram.moveDown', { name: unit.name })"
                    (click)="move(unit, 1)"
                  >
                    <app-icon name="chevron-down" size="1rem" />
                  </button>
                  <app-menu
                    [items]="unitMenuItems()"
                    [label]="t('admin.organigram.rowActions', { name: unit.name })"
                    (itemSelect)="onUnitMenu(unit, $event)"
                  />
                </div>
              </div>
              <div class="org-unit-members">
                @if (unit.members.length === 0) {
                  <p class="act-row__hint org-unit-member">{{ t('admin.organigram.noMembers') }}</p>
                }
                @for (member of unit.members; track trackMember(member)) {
                  <div class="org-unit-member" [class.org-member--left]="!member.active">
                    <span class="org-unit-member__name">
                      <app-avatar
                        [userId]="member.user_id"
                        [username]="member.display_name"
                        size="sm"
                      />
                      <span>{{ member.display_name }}</span>
                      @if (!member.active) {
                        <span class="act-tag" style="--act-tone: var(--color-text-secondary)">
                          {{ t('admin.organigram.inactive') }}
                        </span>
                      }
                    </span>
                    <app-select
                      class="org-unit-member__role"
                      size="sm"
                      [options]="roleOptions()"
                      [value]="member.role_id ?? ''"
                      [disabled]="busy()"
                      [attr.aria-label]="t('admin.organigram.roleInUnit')"
                      (valueChange)="onMemberRole(unit, member, $event)"
                    />
                    <button
                      type="button"
                      class="btn btn--ghost btn--icon btn--sm"
                      [disabled]="busy()"
                      [attr.aria-label]="
                        t('admin.organigram.removeMember', {
                          name: member.display_name,
                          unit: unit.name,
                        })
                      "
                      (click)="removeMember(unit, member)"
                    >
                      <app-icon name="close" size="1rem" />
                    </button>
                  </div>
                }
                <div class="org-add">
                  <button
                    type="button"
                    class="btn btn--soft btn--sm"
                    [disabled]="busy()"
                    (click)="openAddMember(unit)"
                  >
                    <app-icon name="plus" size="1rem" />
                    {{ t('admin.organigram.addMember') }}
                  </button>
                </div>
              </div>
            </article>
          }
        </section>
      }
    </app-page-stack>

    @if (editorOpen()) {
      <app-dialog
        [title]="editing() ? t('admin.organigram.edit') : t('admin.organigram.create')"
        (closed)="closeEditor()"
      >
        <form id="organigram-unit-form" class="grid gap-4" (submit)="saveUnit($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <label>
            <span class="label">
              {{ t('common.name') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input
              class="input"
              type="text"
              required
              maxlength="60"
              autofocus
              [value]="draft().name"
              (input)="updateDraft('name', $event)"
            />
          </label>
          <label>
            <span class="label">{{ t('admin.organigram.description') }}</span>
            <textarea
              class="input"
              rows="3"
              maxlength="280"
              [value]="draft().description"
              (input)="updateDraft('description', $event)"
            ></textarea>
            <span class="hint mt-1 block">{{ t('admin.organigram.descriptionHint') }}</span>
          </label>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeEditor()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="organigram-unit-form"
            [disabled]="busy() || !draft().name.trim()"
          >
            {{ t('common.save') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (memberTarget(); as unit) {
      <app-dialog
        [title]="t('admin.organigram.addMember')"
        [subtitle]="unit.name"
        (closed)="closeAddMember()"
      >
        <form id="organigram-member-form" class="grid gap-4" (submit)="addMember($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <div>
            <span class="label">
              {{ t('admin.organigram.member') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <app-searchable-select
              class="mt-1 block"
              [options]="memberOptions()"
              [value]="memberUserId()"
              [remote]="true"
              [required]="true"
              [emptyLabel]="t('admin.organigram.pickMember')"
              [searchPlaceholder]="t('admin.organigram.searchMembers')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('admin.organigram.typeToSearch')"
              [ariaLabel]="t('admin.organigram.member')"
              (valueChange)="memberUserId.set($event)"
              (searchChange)="onMemberSearch($event)"
            />
          </div>
          <div>
            <span class="label">{{ t('admin.organigram.roleInUnit') }}</span>
            <app-select
              class="mt-1 block"
              [options]="roleOptions()"
              [value]="memberRoleId()"
              [ariaLabel]="t('admin.organigram.roleInUnit')"
              (valueChange)="memberRoleId.set($event)"
            />
            <span class="hint mt-1 block">{{ t('admin.organigram.roleHint') }}</span>
          </div>
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeAddMember()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="organigram-member-form"
            [disabled]="busy() || !memberUserId()"
          >
            {{ t('admin.organigram.addMember') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (deleteTarget(); as unit) {
      <app-dialog [title]="t('common.delete')" size="sm" (closed)="deleteTarget.set(null)">
        <p>{{ t('admin.organigram.deleteConfirm') }}</p>
        <p class="mt-2 font-medium">{{ unit.name }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="deleteTarget.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            [disabled]="busy()"
            (click)="confirmDelete()"
          >
            {{ t('common.delete') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
  imports: [
    Avatar,
    Dialog,
    EmptyState,
    Icon,
    Menu,
    PageHeader,
    PageStack,
    RouterLink,
    SearchableSelect,
    Select,
  ],
})
export class AdminOrganigram {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly loading = signal(true);
  protected readonly view = signal<OrganigramView | null>(null);
  /** True while a write is in flight, so controls do not fire twice. */
  protected readonly busy = signal(false);

  protected readonly editorOpen = signal(false);
  /** Unit being edited, or `null` while the dialog creates a new one. */
  protected readonly editing = signal<LogisticsView | null>(null);
  protected readonly draft = signal<UnitDraft>(emptyDraft());
  protected readonly deleteTarget = signal<LogisticsView | null>(null);

  /** Unit the "Add member" dialog is adding to, or `null` while it is closed. */
  protected readonly memberTarget = signal<LogisticsView | null>(null);
  protected readonly memberOptions = signal<SearchableSelectOption[]>([]);
  protected readonly memberUserId = signal('');
  protected readonly memberRoleId = signal('');
  private memberSearchRequest = 0;

  protected readonly units = computed(() => this.view()?.logistics ?? []);
  protected readonly roles = computed(() => this.view()?.roles ?? []);

  /** The unit menu: rename, then the destructive delete. */
  protected readonly unitMenuItems = computed<readonly MenuItem[]>(() => [
    { id: 'edit', label: this.t('common.edit') },
    { id: 'delete', label: this.t('common.delete'), danger: true, separatorBefore: true },
  ]);

  /** Role offered for a unit member: "No role", then every staff role in rank order. */
  protected readonly roleOptions = computed<readonly SelectOption[]>(() => [
    { value: '', label: this.t('admin.organigram.noRole') },
    ...this.roles().map((role) => ({ value: role.role_id, label: role.role_name })),
  ]);

  protected readonly trackUnit = (unit: LogisticsView): number => unit.id;
  protected readonly trackMember = (member: LogisticsMemberView): number => member.user_id;
  protected readonly trackRole = (role: { role_id: string }): string => role.role_id;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.view.set(await firstValueFrom(this.api.get<OrganigramView>('api/admin/organigram')));
    } catch {
      this.toasts.error(this.t('admin.organigram.loadError'));
    } finally {
      this.loading.set(false);
    }
  }

  /* ---------------------------------------------------------- units */

  protected openCreate(): void {
    this.editing.set(null);
    this.draft.set(emptyDraft());
    this.editorOpen.set(true);
  }

  protected openEdit(unit: LogisticsView): void {
    this.editing.set(unit);
    this.draft.set(draftFromUnit(unit));
    this.editorOpen.set(true);
  }

  protected closeEditor(): void {
    this.editorOpen.set(false);
  }

  protected updateDraft(field: 'name' | 'description', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.draft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected async saveUnit(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const draft = this.draft();
    const name = draft.name.trim();
    if (!name) {
      return;
    }
    const unit = this.editing();
    const description = draft.description.trim();
    await this.mutate(
      () =>
        unit
          ? this.api.patch<OrganigramView>(`api/admin/organigram/logistics/${unit.id}`, {
              name,
              description,
            } satisfies UpdateLogisticsRequest)
          : this.api.post<OrganigramView>('api/admin/organigram/logistics', {
              name,
              description,
            } satisfies CreateLogisticsRequest),
      unit ? 'admin.organigram.saved' : 'admin.organigram.created',
      () => this.editorOpen.set(false),
    );
  }

  protected onUnitMenu(unit: LogisticsView, id: string): void {
    if (id === 'edit') {
      this.openEdit(unit);
    } else if (id === 'delete') {
      this.deleteTarget.set(unit);
    }
  }

  protected async confirmDelete(): Promise<void> {
    const unit = this.deleteTarget();
    this.deleteTarget.set(null);
    if (!unit) {
      return;
    }
    await this.mutate(
      () => this.api.delete<OrganigramView>(`api/admin/organigram/logistics/${unit.id}`),
      'admin.organigram.deleted',
    );
  }

  /** Moves a unit one place up or down and stores the whole resulting order. */
  protected async move(unit: LogisticsView, offset: -1 | 1): Promise<void> {
    const ids = this.units().map((candidate) => candidate.id);
    const from = ids.indexOf(unit.id);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= ids.length) {
      return;
    }
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await this.mutate(
      () =>
        this.api.put<OrganigramView>('api/admin/organigram/logistics/order', {
          ids,
        } satisfies ReorderLogisticsRequest),
      'admin.organigram.reordered',
    );
  }

  protected canMove(unit: LogisticsView, offset: -1 | 1): boolean {
    const index = this.units().findIndex((candidate) => candidate.id === unit.id);
    const target = index + offset;
    return index >= 0 && target >= 0 && target < this.units().length;
  }

  /* --------------------------------------------------------- members */

  protected openAddMember(unit: LogisticsView): void {
    this.memberTarget.set(unit);
    this.memberUserId.set('');
    this.memberRoleId.set('');
    this.memberOptions.set([]);
  }

  protected closeAddMember(): void {
    this.memberTarget.set(null);
  }

  /** Members whose name matches the search; later answers to an older search are dropped. */
  protected async onMemberSearch(query: string): Promise<void> {
    const request = ++this.memberSearchRequest;
    const term = query.trim();
    if (!term) {
      this.memberOptions.set([]);
      return;
    }
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { username: term, limit: 25 }),
      );
      if (request !== this.memberSearchRequest) {
        return;
      }
      const staffed = new Set(this.memberTarget()?.members.map((member) => member.user_id));
      this.memberOptions.set(
        page.items
          .filter((member) => !staffed.has(member.id))
          .map((member) => ({ id: String(member.id), label: member.username })),
      );
    } catch {
      if (request === this.memberSearchRequest) {
        this.memberOptions.set([]);
      }
    }
  }

  protected async addMember(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const unit = this.memberTarget();
    const userId = Number(this.memberUserId());
    if (!unit || !userId) {
      return;
    }
    const roleId = this.memberRoleId();
    await this.mutate(
      () =>
        this.api.post<OrganigramView>(`api/admin/organigram/logistics/${unit.id}/members`, {
          user_id: userId,
          role_id: roleId || null,
        } satisfies AddLogisticsMemberRequest),
      'admin.organigram.memberAdded',
      () => this.memberTarget.set(null),
    );
  }

  protected onMemberRole(unit: LogisticsView, member: LogisticsMemberView, value: string): void {
    if ((member.role_id ?? '') === value) {
      return;
    }
    void this.mutate(
      () =>
        this.api.patch<OrganigramView>(
          `api/admin/organigram/logistics/${unit.id}/members/${member.user_id}`,
          { role_id: value || null } satisfies UpdateLogisticsMemberRequest,
        ),
      'admin.organigram.memberUpdated',
    );
  }

  protected removeMember(unit: LogisticsView, member: LogisticsMemberView): void {
    void this.mutate(
      () =>
        this.api.delete<OrganigramView>(
          `api/admin/organigram/logistics/${unit.id}/members/${member.user_id}`,
        ),
      'admin.organigram.memberRemoved',
    );
  }

  /** Runs one write, replaces the page state with its answer and reports the outcome. */
  private async mutate(
    request: () => Observable<OrganigramView | void>,
    doneKey: TranslationKey,
    after?: () => void,
  ): Promise<void> {
    this.busy.set(true);
    try {
      const view = await firstValueFrom(request());
      if (view) {
        this.view.set(view);
      } else {
        await this.load();
      }
      after?.();
      this.toasts.success(this.t(doneKey));
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.busy.set(false);
    }
  }
}
