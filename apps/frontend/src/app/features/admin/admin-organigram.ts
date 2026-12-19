import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom, type Observable } from 'rxjs';

import type {
  AddLogisticsMemberRequest,
  CreateLogisticsRequest,
  LogisticsMemberView,
  LogisticsView,
  OrganigramMemberView,
  OrganigramRoleView,
  OrganigramVerifyView,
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
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import {
  LOGISTICS_ICONS,
  logisticsIcon,
  suggestLogisticsIcon,
  unitTone,
} from '../organigram/organigram-shared';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';

/** Editable fields of one logistics unit, shared by the create and edit dialog. */
interface UnitDraft {
  name: string;
  description: string;
  /** Picked icon; empty while none is picked (the name may still suggest one). */
  icon: string;
}

function emptyDraft(): UnitDraft {
  return { name: '', description: '', icon: '' };
}

function draftFromUnit(unit: LogisticsView): UnitDraft {
  return { name: unit.name, description: unit.description ?? '', icon: unit.icon ?? '' };
}

/** A staff role holder whose role is about to be removed. */
interface RoleRemoval {
  readonly role: OrganigramRoleView;
  readonly member: OrganigramMemberView;
}

/**
 * The organigram editor: the staff roles in rank order with the members holding each (a stale
 * role is removed right here, and "Check on Discord" drops everyone who left the server), then
 * the logistics units in the order the guild chose. A unit has an icon, leads and members with
 * the role they hold there; several members are added at once. Every write returns the whole
 * organigram, which replaces the page state. Members see the result on `/organigram`.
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
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
        gap: 1rem;
      }
      .org-units {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 26rem), 1fr));
        gap: 1rem;
      }
      .org-holders {
        display: grid;
        gap: 0.25rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .org-holder {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        min-width: 0;
        padding: 0.375rem 0;
      }
      .org-holder__name {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        font-size: 0.875rem;
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .org-unit {
        display: flex;
        flex-direction: column;
        min-width: 0;
        padding: 0.5rem 1.5rem 1rem;
        border-radius: var(--radius-panels);
        background:
          linear-gradient(
            160deg,
            color-mix(in oklab, var(--unit-tone) 10%, transparent) 0%,
            transparent 40%
          ),
          var(--color-surface);
      }
      .org-unit__title {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
      }
      .org-unit__icon {
        display: grid;
        flex: 0 0 auto;
        place-items: center;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: var(--radius-menu);
        background: color-mix(in oklab, var(--unit-tone) 20%, transparent);
        color: var(--unit-tone);
      }
      /* Name · lead · role · remove on one line, the duty underneath at full width. */
      .org-unit-member {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(6.5rem, 9rem) auto;
        align-items: center;
        gap: 0.5rem;
        padding: 0.625rem 0;
        border-top: 1px solid var(--color-border);
      }
      .org-unit-member--away {
        color: var(--color-text-secondary);
      }
      .org-unit-member__name {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.25rem 0.5rem;
        min-width: 0;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .org-unit-member__role {
        min-width: 0;
      }
      .org-unit-member__duty {
        grid-column: 1 / -1;
      }
      .org-lead[aria-pressed='true'] {
        background: color-mix(in oklab, var(--color-warning) 16%, transparent);
        color: var(--color-warning);
      }
      .org-add {
        padding-top: 0.75rem;
        border-top: 1px solid var(--color-border);
      }
      .org-banner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 1rem;
        padding: 1rem 1.25rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }
      .org-banner__text {
        flex: 1 1 18rem;
        margin: 0;
        font-size: 0.875rem;
      }
      .org-icons {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(2.75rem, 1fr));
        gap: 0.5rem;
      }
      .org-icon-option {
        display: grid;
        place-items: center;
        height: 2.75rem;
        border: 2px solid transparent;
        border-radius: var(--radius-md);
        background: var(--color-surface-2);
        color: var(--color-text-secondary);
        cursor: pointer;
      }
      .org-icon-option:hover {
        color: var(--color-text);
      }
      .org-icon-option[aria-checked='true'] {
        border-color: var(--color-primary);
        color: var(--color-text);
      }
      .org-icon-option:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      .org-picked {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .org-picked li {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.25rem 0.25rem 0.25rem 0.75rem;
        border-radius: var(--radius-pills);
        background: var(--color-surface-2);
        font-size: 0.875rem;
        font-weight: 600;
      }
    `,
  ],
  template: `
    <app-page-header
      [title]="t('nav.admin.organigram')"
      [subtitle]="t('admin.organigram.subtitle')"
    >
      <a routerLink="/organigram" class="btn btn--ghost">
        <app-icon name="users" size="1rem" />
        {{ t('admin.organigram.viewAsMember') }}
      </a>
      <button
        type="button"
        class="btn btn--soft"
        data-testid="verify"
        [disabled]="busy() || verifying()"
        (click)="verify()"
      >
        <app-icon name="refresh" size="1rem" />
        {{ verifying() ? t('admin.organigram.verifying') : t('admin.organigram.verify') }}
      </button>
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
        @if (verifyResult(); as result) {
          <div class="org-banner" role="status" data-testid="verify-result">
            <app-icon [name]="result.departed.length ? 'user-x' : 'circle-check'" size="1.25rem" />
            <p class="org-banner__text">
              @if (result.departed.length) {
                {{
                  t('admin.organigram.verifyDeparted', {
                    count: result.checked,
                    names: result.departed.join(', '),
                  })
                }}
              } @else {
                {{ t('admin.organigram.verifyClean', { count: result.checked }) }}
              }
            </p>
            <button type="button" class="btn btn--ghost btn--sm" (click)="verifyResult.set(null)">
              {{ t('common.close') }}
            </button>
          </div>
        }

        <section class="act-section" aria-labelledby="org-staff-title">
          <div class="act-section__head">
            <div>
              <h2 id="org-staff-title" class="act-panel__title">
                {{ t('admin.organigram.staffTitle') }}
              </h2>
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
              @for (role of roles(); track role.role_id) {
                <div class="act-panel" [attr.data-role]="role.role_id">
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
                      <ul class="org-holders">
                        @for (member of role.members; track member.user_id) {
                          <li class="org-holder">
                            <app-avatar
                              [userId]="member.user_id"
                              [username]="member.display_name"
                              size="sm"
                            />
                            <a class="org-holder__name" [routerLink]="['/users', member.user_id]">
                              {{ member.display_name }}
                            </a>
                            @if (member.blocked) {
                              <span class="act-tag" style="--act-tone: var(--color-error)">
                                {{ t('admin.organigram.blocked') }}
                              </span>
                            }
                            <button
                              type="button"
                              class="btn btn--ghost btn--icon btn--sm"
                              [disabled]="busy()"
                              [attr.aria-label]="
                                t('admin.organigram.removeRole', {
                                  name: member.display_name,
                                  role: role.role_name,
                                })
                              "
                              (click)="roleRemoval.set({ role, member })"
                            >
                              <app-icon name="user-x" size="1rem" />
                            </button>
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

        <section class="act-section" aria-labelledby="org-logistics-title">
          <div class="act-section__head">
            <div>
              <h2 id="org-logistics-title" class="act-panel__title">
                {{ t('admin.organigram.logisticsTitle') }}
              </h2>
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
          <div class="org-units">
            @for (unit of units(); track unit.id; let i = $index) {
              <article
                class="org-unit"
                [style.--unit-tone]="tone(i)"
                [attr.data-unit]="unit.id"
                [attr.aria-labelledby]="'org-unit-' + unit.id"
              >
                <div class="act-panel__head">
                  <div class="org-unit__title">
                    <span class="org-unit__icon" aria-hidden="true">
                      <app-icon [name]="icon(unit)" size="1.375rem" />
                    </span>
                    <div>
                      <h3 class="act-panel__title" [id]="'org-unit-' + unit.id">
                        {{ unit.name }}
                      </h3>
                      @if (unit.description) {
                        <p class="act-panel__hint">{{ unit.description }}</p>
                      }
                    </div>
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
                @if (unit.members.length === 0) {
                  <p class="act-row__hint org-unit-member">{{ t('admin.organigram.noMembers') }}</p>
                }
                @for (member of unit.members; track member.user_id) {
                  <div
                    class="org-unit-member"
                    [class.org-unit-member--away]="!member.active || member.blocked"
                  >
                    <span class="org-unit-member__name">
                      <app-avatar
                        [userId]="member.user_id"
                        [username]="member.display_name"
                        size="sm"
                      />
                      <span>{{ member.display_name }}</span>
                      @if (member.is_lead) {
                        <span class="act-tag" style="--act-tone: var(--color-warning)">
                          {{ t('admin.organigram.lead') }}
                        </span>
                      }
                      @if (!member.active) {
                        <span class="act-tag" style="--act-tone: var(--color-text-secondary)">
                          {{ t('admin.organigram.inactive') }}
                        </span>
                      } @else if (member.blocked) {
                        <span class="act-tag" style="--act-tone: var(--color-error)">
                          {{ t('admin.organigram.blocked') }}
                        </span>
                      }
                    </span>
                    <button
                      type="button"
                      class="btn btn--ghost btn--icon btn--sm org-lead"
                      [disabled]="busy()"
                      [attr.aria-pressed]="member.is_lead"
                      [attr.aria-label]="
                        t('admin.organigram.toggleLead', { name: member.display_name })
                      "
                      (click)="toggleLead(unit, member)"
                    >
                      <app-icon name="award" size="1rem" />
                    </button>
                    <app-select
                      class="org-unit-member__role"
                      size="sm"
                      [options]="roleOptions()"
                      [value]="member.role_id ?? ''"
                      [disabled]="busy()"
                      [ariaLabel]="t('admin.organigram.roleOf', { name: member.display_name })"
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
                    <input
                      class="input input--sm org-unit-member__duty"
                      type="text"
                      maxlength="60"
                      autocomplete="off"
                      [value]="member.duty ?? ''"
                      [disabled]="busy()"
                      [placeholder]="t('admin.organigram.dutyPlaceholder')"
                      [attr.aria-label]="
                        t('admin.organigram.dutyOf', { name: member.display_name })
                      "
                      (change)="onMemberDuty(unit, member, $event)"
                    />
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
                    {{ t('admin.organigram.addMembers') }}
                  </button>
                </div>
              </article>
            }
          </div>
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
          <div>
            <span class="label" id="organigram-icon-label">{{ t('admin.organigram.icon') }}</span>
            <div
              class="org-icons mt-1"
              role="radiogroup"
              aria-labelledby="organigram-icon-label"
              (keydown)="onIconKey($event)"
            >
              @for (name of iconChoices; track name) {
                <button
                  type="button"
                  role="radio"
                  class="org-icon-option"
                  [attr.aria-checked]="draftIcon() === name"
                  [attr.aria-label]="name"
                  [attr.tabindex]="draftIcon() === name ? 0 : -1"
                  [attr.data-icon]="name"
                  (click)="pickIcon(name)"
                >
                  <app-icon [name]="name" size="1.25rem" />
                </button>
              }
            </div>
            <span class="hint mt-1 block">{{ t('admin.organigram.iconHint') }}</span>
          </div>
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
        [title]="t('admin.organigram.addMembers')"
        [subtitle]="unit.name"
        (closed)="closeAddMember()"
      >
        <form id="organigram-member-form" class="grid gap-4" (submit)="addMembers($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>
          <div>
            <span class="label">
              {{ t('admin.organigram.members') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <app-searchable-select
              class="mt-1 block"
              [options]="memberOptions()"
              [value]="''"
              [remote]="true"
              [emptyLabel]="t('admin.organigram.pickMember')"
              [searchPlaceholder]="t('admin.organigram.searchMembers')"
              [noMatchesLabel]="t('picker.noMatches')"
              [emptyOptionsLabel]="t('admin.organigram.typeToSearch')"
              [ariaLabel]="t('admin.organigram.members')"
              (valueChange)="pickMember($event)"
              (searchChange)="onMemberSearch($event)"
            />
            <span class="hint mt-1 block">{{ t('admin.organigram.membersHint') }}</span>
            @if (picked().length > 0) {
              <ul class="org-picked mt-2" [attr.aria-label]="t('admin.organigram.picked')">
                @for (member of picked(); track member.id) {
                  <li>
                    {{ member.label }}
                    <button
                      type="button"
                      class="btn btn--ghost btn--icon btn--sm"
                      [attr.aria-label]="t('admin.organigram.unpick', { name: member.label })"
                      (click)="unpick(member.id)"
                    >
                      <app-icon name="close" size="0.875rem" />
                    </button>
                  </li>
                }
              </ul>
            }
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
          <app-checkbox
            inputId="organigram-member-lead"
            [label]="t('admin.organigram.addAsLead')"
            [hint]="t('admin.organigram.addAsLeadHint')"
            [checked]="memberLead()"
            (checkedChange)="memberLead.set($event)"
          />
        </form>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="closeAddMember()">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="btn btn--primary"
            form="organigram-member-form"
            [disabled]="busy() || picked().length === 0"
          >
            {{ t('admin.organigram.addCount', { count: picked().length }) }}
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

    @if (roleRemoval(); as removal) {
      <app-dialog
        [title]="t('admin.organigram.removeRoleTitle')"
        size="sm"
        (closed)="roleRemoval.set(null)"
      >
        <p>
          {{
            t('admin.organigram.removeRoleConfirm', {
              name: removal.member.display_name,
              role: removal.role.role_name,
            })
          }}
        </p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" (click)="roleRemoval.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            data-testid="confirm-remove-role"
            [disabled]="busy()"
            (click)="confirmRoleRemoval()"
          >
            {{ t('admin.organigram.removeRoleAction') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
  imports: [
    Avatar,
    Checkbox,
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
  protected readonly verifying = signal(false);
  protected readonly verifyResult = signal<OrganigramVerifyView | null>(null);

  protected readonly editorOpen = signal(false);
  /** Unit being edited, or `null` while the dialog creates a new one. */
  protected readonly editing = signal<LogisticsView | null>(null);
  protected readonly draft = signal<UnitDraft>(emptyDraft());
  protected readonly deleteTarget = signal<LogisticsView | null>(null);
  protected readonly roleRemoval = signal<RoleRemoval | null>(null);

  /** Unit the "Add members" dialog is adding to, or `null` while it is closed. */
  protected readonly memberTarget = signal<LogisticsView | null>(null);
  protected readonly memberOptions = signal<SearchableSelectOption[]>([]);
  protected readonly picked = signal<SearchableSelectOption[]>([]);
  protected readonly memberRoleId = signal('');
  protected readonly memberLead = signal(false);
  private memberSearchRequest = 0;

  protected readonly units = computed(() => this.view()?.logistics ?? []);
  protected readonly roles = computed(() => this.view()?.roles ?? []);

  protected readonly iconChoices = LOGISTICS_ICONS;
  /** The icon the dialog shows as picked: the chosen one, else the one the name suggests. */
  protected readonly draftIcon = computed(
    () => this.draft().icon || suggestLogisticsIcon(this.draft().name) || '',
  );

  /** The unit menu: rename, then the destructive delete. */
  protected readonly unitMenuItems = computed<readonly MenuItem[]>(() => [
    { id: 'edit', label: this.t('common.edit'), icon: 'edit' },
    { id: 'delete', label: this.t('common.delete'), danger: true, separatorBefore: true },
  ]);

  /** Role offered for a unit member: "No role", then every staff role in rank order. */
  protected readonly roleOptions = computed<readonly SelectOption[]>(() => [
    { value: '', label: this.t('admin.organigram.noRole') },
    ...this.roles().map((role) => ({ value: role.role_id, label: role.role_name })),
  ]);

  protected readonly icon = logisticsIcon;
  protected readonly tone = unitTone;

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

  /* --------------------------------------------------------- staff */

  /** Reads every staff holder and unit member from Discord; departed members are dropped. */
  protected async verify(): Promise<void> {
    this.verifying.set(true);
    try {
      const result = await firstValueFrom(
        this.api.post<OrganigramVerifyView>('api/admin/organigram/verify', {}),
      );
      this.view.set(result.organigram);
      this.verifyResult.set(result);
    } catch {
      this.toasts.error(this.t('admin.organigram.verifyFailed'));
    } finally {
      this.verifying.set(false);
    }
  }

  /** Removes the role on Discord (a member who left only loses it here), then reloads. */
  protected async confirmRoleRemoval(): Promise<void> {
    const removal = this.roleRemoval();
    this.roleRemoval.set(null);
    if (!removal) {
      return;
    }
    this.busy.set(true);
    try {
      await firstValueFrom(
        this.api.delete(
          `api/users/${removal.member.user_id}/roles/${encodeURIComponent(removal.role.role_id)}`,
        ),
      );
      this.toasts.success(
        this.t('admin.organigram.roleRemoved', {
          name: removal.member.display_name,
          role: removal.role.role_name,
        }),
      );
      await this.load();
    } catch {
      this.toasts.error(this.t('admin.organigram.roleRemoveFailed'));
    } finally {
      this.busy.set(false);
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

  protected pickIcon(name: IconName): void {
    this.draft.update((draft) => ({ ...draft, icon: name }));
  }

  /** Arrow keys move the pick through the icon grid (radio group pattern). */
  protected onIconKey(event: KeyboardEvent): void {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step) {
      return;
    }
    event.preventDefault();
    const icons = this.iconChoices;
    const current = icons.indexOf(this.draftIcon() as IconName);
    const next = icons[(current + step + icons.length) % icons.length];
    this.pickIcon(next);
    const group = event.currentTarget as HTMLElement;
    queueMicrotask(() => group.querySelector<HTMLButtonElement>(`[data-icon="${next}"]`)?.focus());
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
    const icon = this.draftIcon();
    await this.mutate(
      () =>
        unit
          ? this.api.patch<OrganigramView>(`api/admin/organigram/logistics/${unit.id}`, {
              name,
              description,
              icon,
            } satisfies UpdateLogisticsRequest)
          : this.api.post<OrganigramView>('api/admin/organigram/logistics', {
              name,
              description,
              icon: icon || null,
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
    this.picked.set([]);
    this.memberRoleId.set('');
    this.memberLead.set(false);
    this.memberOptions.set([]);
  }

  protected closeAddMember(): void {
    this.memberTarget.set(null);
  }

  /** Adds the chosen member to the picked list; the select stays ready for the next one. */
  protected pickMember(id: string): void {
    const option = this.memberOptions().find((candidate) => candidate.id === id);
    if (!option || this.picked().some((member) => member.id === id)) {
      return;
    }
    this.picked.update((list) => [...list, option]);
    this.memberOptions.update((list) => list.filter((candidate) => candidate.id !== id));
  }

  protected unpick(id: string): void {
    this.picked.update((list) => list.filter((member) => member.id !== id));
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
      const taken = new Set([
        ...(this.memberTarget()?.members.map((member) => String(member.user_id)) ?? []),
        ...this.picked().map((member) => member.id),
      ]);
      this.memberOptions.set(
        page.items
          .filter((member) => !taken.has(String(member.id)))
          .map((member) => ({ id: String(member.id), label: member.username })),
      );
    } catch {
      if (request === this.memberSearchRequest) {
        this.memberOptions.set([]);
      }
    }
  }

  protected async addMembers(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const unit = this.memberTarget();
    const userIds = this.picked().map((member) => Number(member.id));
    if (!unit || userIds.length === 0) {
      return;
    }
    const roleId = this.memberRoleId();
    await this.mutate(
      () =>
        this.api.post<OrganigramView>(`api/admin/organigram/logistics/${unit.id}/members`, {
          user_ids: userIds,
          role_id: roleId || null,
          is_lead: this.memberLead(),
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

  protected toggleLead(unit: LogisticsView, member: LogisticsMemberView): void {
    void this.mutate(
      () =>
        this.api.patch<OrganigramView>(
          `api/admin/organigram/logistics/${unit.id}/members/${member.user_id}`,
          {
            role_id: member.role_id,
            is_lead: !member.is_lead,
          } satisfies UpdateLogisticsMemberRequest,
        ),
      member.is_lead ? 'admin.organigram.leadRemoved' : 'admin.organigram.leadSet',
    );
  }

  /** Saves what the member handles when the field is left; an empty one clears it. */
  protected onMemberDuty(unit: LogisticsView, member: LogisticsMemberView, event: Event): void {
    const duty = (event.target as HTMLInputElement).value.trim();
    if (duty === (member.duty ?? '')) return;
    void this.mutate(
      () =>
        this.api.patch<OrganigramView>(
          `api/admin/organigram/logistics/${unit.id}/members/${member.user_id}`,
          { role_id: member.role_id, duty } satisfies UpdateLogisticsMemberRequest,
        ),
      'admin.organigram.dutySaved',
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
