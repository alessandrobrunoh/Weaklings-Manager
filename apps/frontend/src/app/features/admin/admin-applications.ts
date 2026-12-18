import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  DiscordChannelKind,
  DiscordChannelView,
  DiscordRoleView,
  GuildSettingsView,
  PermissionMatrix,
  RolePermissionsView,
  UpdateGuildSettingsRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { SearchableSelect } from '../../shared/components/searchable-select/searchable-select';
import { channelSelectOptions, roleSelectOptions } from '../../shared/discord/discord-options';

interface ApplicationsDraft {
  discord_applications_channel_id: string;
  discord_tickets_archive_channel_id: string;
  discord_applications_manage_role_id: string;
  discord_applications_accepted_role_id: string;
  discord_applications_status_channel_id: string;
  discord_applications_status_role_id: string;
  discord_applications_open: string;
  discord_applications_panel_title: string;
  discord_applications_panel_message: string;
  discord_applications_welcome_title: string;
  discord_applications_welcome_message: string;
  discord_applications_status_open_message: string;
  discord_applications_status_closed_message: string;
  discord_applications_manage_title: string;
  discord_applications_manage_message: string;
  discord_applications_accept_title: string;
  discord_applications_accept_message: string;
  discord_applications_decline_title: string;
  discord_applications_decline_message: string;
  discord_applications_close_title: string;
  discord_applications_close_message: string;
  discord_applications_no_permission_title: string;
  discord_applications_no_permission_message: string;
  discord_applications_already_open_title: string;
  discord_applications_already_open_message: string;
  discord_applications_closed_title: string;
  discord_applications_closed_message: string;
  discord_applications_error_message: string;
  discord_applications_final_title: string;
  discord_applications_result_message: string;
  discord_applications_panel_message_id: string;
  discord_tickets_welcome_title: string;
  discord_tickets_welcome_message: string;
  discord_tickets_closed_title: string;
  discord_tickets_closed_message: string;
  trial_role_id: string;
  /** Days as typed; an empty or out-of-range value is not sent. */
  trial_duration_days: string;
  discord_trials_channel_id: string;
}

interface MessageField {
  readonly field: keyof ApplicationsDraft;
  readonly labelKey: TranslationKey;
  readonly kind: 'title' | 'message';
}

interface MessageGroup {
  readonly legendKey: TranslationKey;
  readonly fields: readonly MessageField[];
}

const EMPTY_DRAFT: ApplicationsDraft = {
  discord_applications_channel_id: '',
  discord_tickets_archive_channel_id: '',
  discord_applications_manage_role_id: '',
  discord_applications_accepted_role_id: '',
  discord_applications_status_channel_id: '',
  discord_applications_status_role_id: '',
  discord_applications_open: 'false',
  discord_applications_panel_title: 'Applications',
  discord_applications_panel_message: 'Clicca il pulsante per creare una application.',
  discord_applications_welcome_title: 'Benvenuto',
  discord_applications_welcome_message: 'Di cosa hai bisogno?',
  discord_applications_status_open_message: 'Le application sono aperte.',
  discord_applications_status_closed_message: 'Le application sono chiuse.',
  discord_applications_manage_title: 'Gestisci application',
  discord_applications_manage_message: 'Usa i pulsanti qui sotto per gestire questa application.',
  discord_applications_accept_title: 'Application accettata',
  discord_applications_accept_message: 'La tua application è stata accettata.',
  discord_applications_decline_title: 'Application rifiutata',
  discord_applications_decline_message: 'La tua application è stata rifiutata.',
  discord_applications_close_title: 'Application chiusa',
  discord_applications_close_message: 'Questa application è stata chiusa.',
  discord_applications_no_permission_title: 'Permessi insufficienti',
  discord_applications_no_permission_message: 'Non hai il permesso di gestire le application.',
  discord_applications_already_open_title: 'Application già aperta',
  discord_applications_already_open_message: 'Hai già un’application aperta.',
  discord_applications_closed_title: 'Application chiuse',
  discord_applications_closed_message: 'Le application sono attualmente chiuse.',
  discord_applications_error_message: 'Si è verificato un errore. Riprova più tardi.',
  discord_applications_final_title: 'Application conclusa',
  discord_applications_result_message: 'Grazie per aver inviato la tua application.',
  discord_applications_panel_message_id: '',
  discord_tickets_welcome_title: 'Ticket di supporto',
  discord_tickets_welcome_message: 'Descrivi qui il problema: un membro dello staff ti risponderà appena possibile.',
  discord_tickets_closed_title: 'Ticket chiuso',
  discord_tickets_closed_message: 'Questo ticket è stato chiuso.',
  trial_role_id: '',
  trial_duration_days: '',
  discord_trials_channel_id: '',
};

/** Shortest and longest trial the backend accepts, in days. */
const TRIAL_DAYS_MIN = 1;
const TRIAL_DAYS_MAX = 365;

/** Parses the typed trial length; `null` when it is not a whole number of days in range. */
function trialDays(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days >= TRIAL_DAYS_MIN && days <= TRIAL_DAYS_MAX ? days : null;
}

const MESSAGE_GROUPS: readonly MessageGroup[] = [
  {
    legendKey: 'admin.applications.welcomeGroup',
    fields: [
      {
        field: 'discord_applications_welcome_title',
        labelKey: 'admin.applications.welcomeTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_welcome_message',
        labelKey: 'admin.applications.welcomeMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.statusGroup',
    fields: [
      {
        field: 'discord_applications_status_open_message',
        labelKey: 'admin.applications.statusOpenMessage',
        kind: 'message',
      },
      {
        field: 'discord_applications_status_closed_message',
        labelKey: 'admin.applications.statusClosedMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.manageGroup',
    fields: [
      {
        field: 'discord_applications_manage_title',
        labelKey: 'admin.applications.manageTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_manage_message',
        labelKey: 'admin.applications.manageMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.acceptGroup',
    fields: [
      {
        field: 'discord_applications_accept_title',
        labelKey: 'admin.applications.acceptTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_accept_message',
        labelKey: 'admin.applications.acceptMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.declineGroup',
    fields: [
      {
        field: 'discord_applications_decline_title',
        labelKey: 'admin.applications.declineTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_decline_message',
        labelKey: 'admin.applications.declineMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.closeGroup',
    fields: [
      {
        field: 'discord_applications_close_title',
        labelKey: 'admin.applications.closeTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_close_message',
        labelKey: 'admin.applications.closeMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.noPermissionGroup',
    fields: [
      {
        field: 'discord_applications_no_permission_title',
        labelKey: 'admin.applications.noPermissionTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_no_permission_message',
        labelKey: 'admin.applications.noPermissionMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.alreadyOpenGroup',
    fields: [
      {
        field: 'discord_applications_already_open_title',
        labelKey: 'admin.applications.alreadyOpenTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_already_open_message',
        labelKey: 'admin.applications.alreadyOpenMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.closedGroup',
    fields: [
      {
        field: 'discord_applications_closed_title',
        labelKey: 'admin.applications.closedTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_closed_message',
        labelKey: 'admin.applications.closedMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.errorGroup',
    fields: [
      {
        field: 'discord_applications_error_message',
        labelKey: 'admin.applications.errorMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.finalGroup',
    fields: [
      {
        field: 'discord_applications_final_title',
        labelKey: 'admin.applications.finalTitle',
        kind: 'title',
      },
      {
        field: 'discord_applications_result_message',
        labelKey: 'admin.applications.finalMessage',
        kind: 'message',
      },
    ],
  },
  {
    legendKey: 'admin.applications.ticketGroup',
    fields: [
      {
        field: 'discord_tickets_welcome_title',
        labelKey: 'admin.applications.ticketWelcomeTitle',
        kind: 'title',
      },
      {
        field: 'discord_tickets_welcome_message',
        labelKey: 'admin.applications.ticketWelcomeMessage',
        kind: 'message',
      },
      {
        field: 'discord_tickets_closed_title',
        labelKey: 'admin.applications.ticketClosedTitle',
        kind: 'title',
      },
      {
        field: 'discord_tickets_closed_message',
        labelKey: 'admin.applications.ticketClosedMessage',
        kind: 'message',
      },
    ],
  },
];

/** One Discord channel or role picker in the Recruitment card. */
interface PickerRow {
  readonly field: keyof ApplicationsDraft;
  readonly kind: 'channel' | 'role';
  readonly labelKey: TranslationKey;
  readonly hintKey: TranslationKey;
  /** Label of the empty choice; the status role's empty choice pings @everyone. */
  readonly emptyKey: TranslationKey;
}

/** Recruitment pickers, in the order an admin sets the flow up. */
const PICKER_ROWS: readonly PickerRow[] = [
  {
    field: 'discord_applications_channel_id',
    kind: 'channel',
    labelKey: 'admin.applications.panelChannel',
    hintKey: 'admin.applications.panelChannelHint',
    emptyKey: 'admin.applications.placeholder',
  },
  {
    field: 'discord_applications_manage_role_id',
    kind: 'role',
    labelKey: 'admin.applications.manageRole',
    hintKey: 'admin.applications.manageRoleHint',
    emptyKey: 'admin.applications.placeholder',
  },
  {
    field: 'discord_applications_accepted_role_id',
    kind: 'role',
    labelKey: 'admin.applications.acceptedRole',
    hintKey: 'admin.applications.acceptedRoleHint',
    emptyKey: 'admin.applications.placeholder',
  },
  {
    field: 'discord_tickets_archive_channel_id',
    kind: 'channel',
    labelKey: 'admin.applications.archiveCategory',
    hintKey: 'admin.applications.archiveHint',
    emptyKey: 'admin.applications.placeholder',
  },
  {
    field: 'discord_applications_status_channel_id',
    kind: 'channel',
    labelKey: 'admin.applications.statusChannel',
    hintKey: 'admin.applications.statusChannelHint',
    emptyKey: 'admin.applications.placeholder',
  },
  {
    field: 'discord_applications_status_role_id',
    kind: 'role',
    labelKey: 'admin.applications.statusRole',
    hintKey: 'admin.applications.statusRoleHint',
    emptyKey: 'admin.applications.statusRoleEveryone',
  },
];

/** Trial pickers: the role a trial member holds and where the "trial is over" notice goes. */
const TRIAL_PICKER_ROWS: readonly PickerRow[] = [
  {
    field: 'trial_role_id',
    kind: 'role',
    labelKey: 'admin.applications.trialRole',
    hintKey: 'admin.applications.trialRoleHint',
    emptyKey: 'admin.applications.placeholder',
  },
  {
    field: 'discord_trials_channel_id',
    kind: 'channel',
    labelKey: 'admin.applications.trialsChannel',
    hintKey: 'admin.applications.trialsChannelHint',
    emptyKey: 'admin.applications.trialsChannelNone',
  },
];

/**
 * Discord applications: whether recruitment is open, where the panel lives and who reviews, the
 * public panel card, and the bot's copy (one collapsible group per message). Everything saves
 * with the one primary action. There is no applicant queue or question editor: the backend has
 * no list endpoint for applications. The shell draws the admin sidebar around this page.
 */
@Component({
  selector: 'app-admin-applications',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Loading, PageHeader, PageStack, RouterLink, SearchableSelect],
  styles: `
    :host {
      display: block;
      min-width: 0;
    }

    .apps-card {
      display: grid;
      gap: 0.25rem;
      padding: 1.5rem;
      border-radius: var(--radius-2xl);
      background: var(--color-surface);
    }
    @media (max-width: 40rem) {
      .apps-card {
        padding: 1.125rem;
      }
    }
    .apps-card__title {
      margin: 0;
      color: var(--color-text);
      font-size: var(--ui-text-lg, 18px);
      font-weight: 700;
    }
    .apps-card__hint {
      margin: 0 0 0.75rem;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm, 14px);
    }

    .setting-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(12rem, 16rem);
      align-items: center;
      gap: 0.5rem 1.5rem;
      padding: 1rem 0;
      border-top: 1px solid var(--color-border);
    }
    .setting-row:first-of-type {
      border-top: 0;
    }
    .setting-row--switch {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    @media (max-width: 40rem) {
      .setting-row {
        grid-template-columns: minmax(0, 1fr);
      }
      .setting-row--switch {
        grid-template-columns: minmax(0, 1fr) auto;
      }
    }
    .setting-row__label {
      display: block;
      color: var(--color-text);
      font-size: var(--ui-text-md, 15px);
      font-weight: 600;
    }
    .setting-row__hint {
      display: block;
      margin-top: 0.125rem;
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
    }
    .setting-row__warning {
      grid-column: 1 / -1;
      margin: 0;
      padding: 0.75rem;
      border-radius: var(--radius-lg);
      background: color-mix(in srgb, var(--color-warning) 14%, transparent);
      color: var(--color-text);
      font-size: var(--ui-text-sm, 14px);
    }

    .switch {
      position: relative;
      display: inline-flex;
      width: 2.75rem;
      height: 1.5rem;
      flex-shrink: 0;
    }
    .switch input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      margin: 0;
      opacity: 0;
      cursor: pointer;
    }
    .switch__track {
      width: 100%;
      height: 100%;
      border-radius: var(--radius-pills);
      background: var(--color-surface-3, var(--color-border));
      transition: background-color 150ms ease;
    }
    .switch__track::after {
      content: '';
      position: absolute;
      top: 0.1875rem;
      left: 0.1875rem;
      width: 1.125rem;
      height: 1.125rem;
      border-radius: 50%;
      background: var(--color-text);
      transition: transform 150ms ease;
    }
    .switch input:checked + .switch__track {
      background: var(--color-primary);
    }
    .switch input:checked + .switch__track::after {
      transform: translateX(1.25rem);
    }
    .switch input:focus-visible + .switch__track {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      .switch__track,
      .switch__track::after {
        transition: none;
      }
    }

    .message-group {
      border-top: 1px solid var(--color-border);
    }
    .message-group:first-of-type {
      border-top: 0;
    }
    .message-group summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      padding: 0.875rem 0;
      color: var(--color-text);
      font-size: var(--ui-text-md, 15px);
      font-weight: 600;
      cursor: pointer;
      list-style: none;
    }
    .message-group summary::-webkit-details-marker {
      display: none;
    }
    .message-group summary::after {
      content: '+';
      color: var(--color-text-secondary);
      font-weight: 500;
    }
    .message-group[open] summary::after {
      content: '−';
    }
    .message-group summary:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .message-group__fields {
      display: grid;
      gap: 1rem;
      padding-bottom: 1rem;
    }
  `,
  template: `
    <form (submit)="save($event)">
      <app-page-header
        [title]="t('admin.applications.title')"
        [subtitle]="t('admin.applications.subtitle')"
      >
        @if (loaded()) {
          <button type="submit" class="btn btn--primary" [disabled]="saving()">
            {{ t('admin.applications.save') }}
          </button>
        }
      </app-page-header>

      <app-page-stack>
        @if (loading()) {
          <app-loading variant="detail" [label]="t('common.loading')" />
        } @else {
          <section class="apps-card" aria-labelledby="apps-recruitment">
            <h2 id="apps-recruitment" class="apps-card__title">{{ t('admin.applications.recruitmentTitle') }}</h2>
            <p class="apps-card__hint">{{ t('admin.applications.hint') }}</p>

            <div class="setting-row setting-row--switch">
              <label for="applications-open">
                <span class="setting-row__label">{{ t('admin.applications.openLabel') }}</span>
                <span class="setting-row__hint" id="applications-open-hint">
                  {{ isOpen() ? t('admin.applications.openHint') : t('admin.applications.closedHint') }}
                  {{ t('admin.applications.saveStatusHint') }}
                </span>
              </label>
              <span class="switch">
                <input
                  id="applications-open"
                  type="checkbox"
                  role="switch"
                  aria-describedby="applications-open-hint"
                  [checked]="isOpen()"
                  (change)="onOpenChange($event)"
                />
                <span class="switch__track" aria-hidden="true"></span>
              </span>
            </div>

            @for (row of pickerRows; track row.field) {
              <div class="setting-row">
                <div>
                  <span class="setting-row__label" [id]="fieldId(row.field) + '-label'">{{ t(row.labelKey) }}</span>
                  <span class="setting-row__hint">{{ t(row.hintKey) }}</span>
                </div>
                <app-searchable-select
                  [options]="row.kind === 'channel' ? channelOptions(['text'], draft()[row.field]) : roleOptions(draft()[row.field])"
                  [value]="draft()[row.field]"
                  [emptyLabel]="t(row.emptyKey)"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('picker.empty')"
                  [loading]="catalogLoading()"
                  [ariaLabel]="t(row.labelKey)"
                  (valueChange)="setDraft(row.field, $event)"
                />
                @if (row.field === 'discord_applications_manage_role_id' && manageRoleUnlinked()) {
                  <p class="setting-row__warning" role="status" data-testid="manage-role-unlinked">
                    {{ t('admin.applications.manageRoleUnlinked') }}
                  </p>
                }
              </div>
            }
          </section>

          <section class="apps-card" aria-labelledby="apps-trials">
            <h2 id="apps-trials" class="apps-card__title">{{ t('admin.applications.trialsTitle') }}</h2>
            <p class="apps-card__hint">
              {{ t('admin.applications.trialsHint') }}
              <a routerLink="/admin/trials">{{ t('admin.applications.trialsLink') }}</a>
            </p>

            <div class="setting-row">
              <label for="applications-trial-days">
                <span class="setting-row__label">{{ t('admin.applications.trialDuration') }}</span>
                <span class="setting-row__hint" id="applications-trial-days-hint">
                  {{ t('admin.applications.trialDurationHint') }}
                </span>
              </label>
              <input
                id="applications-trial-days"
                name="applications-trial-days"
                class="input"
                type="text"
                inputmode="numeric"
                maxlength="3"
                autocomplete="off"
                aria-describedby="applications-trial-days-hint"
                [attr.aria-invalid]="trialDaysInvalid() ? 'true' : null"
                [value]="draft().trial_duration_days"
                (input)="updateField('trial_duration_days', $event)"
              />
              @if (trialDaysInvalid()) {
                <p class="setting-row__warning" role="status" data-testid="trial-days-invalid">
                  {{ t('admin.applications.trialDurationInvalid') }}
                </p>
              }
            </div>

            @for (row of trialPickerRows; track row.field) {
              <div class="setting-row">
                <div>
                  <span class="setting-row__label">{{ t(row.labelKey) }}</span>
                  <span class="setting-row__hint">{{ t(row.hintKey) }}</span>
                </div>
                <app-searchable-select
                  [options]="row.kind === 'channel' ? channelOptions(['text'], draft()[row.field]) : roleOptions(draft()[row.field])"
                  [value]="draft()[row.field]"
                  [emptyLabel]="t(row.emptyKey)"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('picker.empty')"
                  [loading]="catalogLoading()"
                  [ariaLabel]="t(row.labelKey)"
                  (valueChange)="setDraft(row.field, $event)"
                />
              </div>
            }
          </section>

          <section class="apps-card" aria-labelledby="apps-panel">
            <h2 id="apps-panel" class="apps-card__title">{{ t('admin.applications.panelCardTitle') }}</h2>
            <p class="apps-card__hint">
              {{ t('admin.applications.panelCardHint') }}
            </p>
            <div class="grid gap-4">
              <label>
                <span class="label">{{ t('admin.applications.panelTitle') }}</span>
                <input
                  id="applications-panel-title"
                  name="applications-panel-title"
                  class="input"
                  type="text"
                  maxlength="256"
                  [value]="draft().discord_applications_panel_title"
                  aria-describedby="applications-panel-title-hint"
                  (input)="updateField('discord_applications_panel_title', $event)"
                />
                <span id="applications-panel-title-hint" class="hint mt-1 block">
                  {{ t('admin.applications.panelTitleHint') }}
                </span>
              </label>
              <label>
                <span class="label">{{ t('admin.applications.panelMessage') }}</span>
                <textarea
                  id="applications-panel-message"
                  name="applications-panel-message"
                  class="input min-h-28"
                  maxlength="4000"
                  [value]="draft().discord_applications_panel_message"
                  aria-describedby="applications-panel-message-hint"
                  (input)="updateField('discord_applications_panel_message', $event)"
                ></textarea>
                <span id="applications-panel-message-hint" class="hint mt-1 block">
                  {{ t('admin.applications.panelMessageHint') }}
                </span>
              </label>
            </div>
          </section>

          <section class="apps-card" aria-labelledby="apps-messages">
            <h2 id="apps-messages" class="apps-card__title">{{ t('admin.applications.messagesTitle') }}</h2>
            <p class="apps-card__hint">
              {{ t('admin.applications.messagesHint') }}
            </p>
            <div>
              @for (group of messageGroups; track group.legendKey) {
                <details class="message-group">
                  <summary>{{ t(group.legendKey) }}</summary>
                  <div class="message-group__fields">
                    @for (field of group.fields; track field.field) {
                      <label>
                        <span class="label">{{ t(field.labelKey) }}</span>
                        @if (field.kind === 'title') {
                          <input
                            class="input"
                            type="text"
                            maxlength="256"
                            [id]="fieldId(field.field)"
                            [name]="field.field"
                            [value]="draft()[field.field]"
                            [attr.aria-describedby]="fieldId(field.field) + '-hint'"
                            (input)="updateField(field.field, $event)"
                          />
                        } @else {
                          <textarea
                            class="input min-h-24"
                            maxlength="4000"
                            [id]="fieldId(field.field)"
                            [name]="field.field"
                            [value]="draft()[field.field]"
                            [attr.aria-describedby]="fieldId(field.field) + '-hint'"
                            (input)="updateField(field.field, $event)"
                          ></textarea>
                        }
                        <span class="hint mt-1 block" [id]="fieldId(field.field) + '-hint'">
                          {{ field.kind === 'title' ? t('admin.applications.titleHint') : t('admin.applications.textHint') }}
                        </span>
                      </label>
                    }
                  </div>
                </details>
              }
            </div>
          </section>
        }
      </app-page-stack>
    </form>
  `,
})
export class AdminApplications {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly messageGroups = MESSAGE_GROUPS;
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly catalogLoading = signal(false);
  protected readonly draft = signal<ApplicationsDraft>({ ...EMPTY_DRAFT });
  protected readonly discordRoles = signal<DiscordRoleView[]>([]);
  protected readonly discordChannels = signal<DiscordChannelView[]>([]);
  /** Site roles with their permissions; `null` when the reader cannot see the permission matrix. */
  protected readonly siteRoles = signal<RolePermissionsView[] | null>(null);
  /**
   * The Discord manager role decides nothing on its own: only `applications.manage` does. Warn when
   * the chosen role is not the Discord role of any site role that grants that permission.
   */
  protected readonly manageRoleUnlinked = computed(() => {
    const roleId = this.draft().discord_applications_manage_role_id.trim();
    const roles = this.siteRoles();
    if (!roleId || roles === null) return false;
    return !roles.some(
      (role) => role.discord_role_id === roleId && role.permissions.includes('applications.manage'),
    );
  });

  protected readonly loaded = computed(() => !this.loading());
  protected readonly isOpen = computed(() => this.draft().discord_applications_open === 'true');
  protected readonly pickerRows = PICKER_ROWS;
  protected readonly trialPickerRows = TRIAL_PICKER_ROWS;
  /** A typed length that is not 1–365 whole days; saving keeps the stored one instead. */
  protected readonly trialDaysInvalid = computed(() => {
    const typed = this.draft().trial_duration_days.trim();
    return typed !== '' && trialDays(typed) === null;
  });
  protected readonly canManage = computed(() => this.auth.hasPermission('admin.settings.manage'));

  protected t = (key: TranslationKey) => this.translate.t(key);

  constructor() {
    if (this.canManage()) {
      void this.load();
    } else {
      this.loading.set(false);
    }
  }

  protected fieldId(field: keyof ApplicationsDraft): string {
    return `applications-${field}`;
  }

  protected channelOptions(kinds: DiscordChannelKind[], selectedId: string) {
    return channelSelectOptions(this.discordChannels(), kinds, selectedId);
  }

  protected roleOptions(selectedId: string) {
    return roleSelectOptions(this.discordRoles(), selectedId);
  }

  protected setDraft(field: keyof ApplicationsDraft, value: string): void {
    this.draft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected onOpenChange(event: Event): void {
    const open = (event.target as HTMLInputElement).checked;
    this.setDraft('discord_applications_open', open ? 'true' : 'false');
  }

  protected updateField(field: keyof ApplicationsDraft, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.setDraft(field, value);
  }

  protected async save(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    if (this.trialDaysInvalid()) {
      this.toasts.error(this.t('admin.applications.trialDurationInvalid'));
      return;
    }
    this.saving.set(true);
    try {
      const draft = this.draft();
      const body: UpdateGuildSettingsRequest = {
        discord_applications_channel_id: draft.discord_applications_channel_id.trim(),
        discord_tickets_archive_channel_id: draft.discord_tickets_archive_channel_id.trim(),
        discord_applications_manage_role_id: draft.discord_applications_manage_role_id.trim(),
        discord_applications_accepted_role_id: draft.discord_applications_accepted_role_id.trim(),
        discord_applications_status_channel_id: draft.discord_applications_status_channel_id.trim(),
        discord_applications_status_role_id: draft.discord_applications_status_role_id.trim(),
        discord_applications_open: draft.discord_applications_open === 'true',
        discord_applications_panel_title: draft.discord_applications_panel_title.trim(),
        discord_applications_panel_message: draft.discord_applications_panel_message.trim(),
        discord_applications_welcome_title: draft.discord_applications_welcome_title.trim(),
        discord_applications_welcome_message: draft.discord_applications_welcome_message.trim(),
        discord_applications_status_open_message: draft.discord_applications_status_open_message.trim(),
        discord_applications_status_closed_message: draft.discord_applications_status_closed_message.trim(),
        discord_applications_manage_title: draft.discord_applications_manage_title.trim(),
        discord_applications_manage_message: draft.discord_applications_manage_message.trim(),
        discord_applications_accept_title: draft.discord_applications_accept_title.trim(),
        discord_applications_accept_message: draft.discord_applications_accept_message.trim(),
        discord_applications_decline_title: draft.discord_applications_decline_title.trim(),
        discord_applications_decline_message: draft.discord_applications_decline_message.trim(),
        discord_applications_close_title: draft.discord_applications_close_title.trim(),
        discord_applications_close_message: draft.discord_applications_close_message.trim(),
        discord_applications_no_permission_title: draft.discord_applications_no_permission_title.trim(),
        discord_applications_no_permission_message: draft.discord_applications_no_permission_message.trim(),
        discord_applications_already_open_title: draft.discord_applications_already_open_title.trim(),
        discord_applications_already_open_message: draft.discord_applications_already_open_message.trim(),
        discord_applications_closed_title: draft.discord_applications_closed_title.trim(),
        discord_applications_closed_message: draft.discord_applications_closed_message.trim(),
        discord_applications_error_message: draft.discord_applications_error_message.trim(),
        discord_applications_final_title: draft.discord_applications_final_title.trim(),
        discord_applications_result_message: draft.discord_applications_result_message.trim(),
        discord_applications_panel_message_id: draft.discord_applications_panel_message_id.trim(),
        discord_tickets_welcome_title: draft.discord_tickets_welcome_title.trim(),
        discord_tickets_welcome_message: draft.discord_tickets_welcome_message.trim(),
        discord_tickets_closed_title: draft.discord_tickets_closed_title.trim(),
        discord_tickets_closed_message: draft.discord_tickets_closed_message.trim(),
        trial_role_id: draft.trial_role_id.trim(),
        discord_trials_channel_id: draft.discord_trials_channel_id.trim(),
      };
      const days = trialDays(draft.trial_duration_days);
      if (days !== null) body.trial_duration_days = days;
      const updated = await firstValueFrom(
        this.api.put<GuildSettingsView>('api/admin/settings', body),
      );
      this.draft.set(toDraft(updated));
      this.toasts.success(this.t('admin.applications.saved'));
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    await Promise.all([this.loadSettings(), this.loadCatalog(), this.loadSiteRoles()]);
    this.loading.set(false);
  }

  /** Best effort: the matrix needs `permissions.reload`; without it the warning stays hidden. */
  private async loadSiteRoles(): Promise<void> {
    try {
      const matrix = await firstValueFrom(this.api.get<PermissionMatrix>('api/admin/permissions'));
      this.siteRoles.set(matrix.roles);
    } catch {
      this.siteRoles.set(null);
    }
  }

  private async loadSettings(): Promise<void> {
    try {
      const settings = await firstValueFrom(this.api.get<GuildSettingsView>('api/admin/settings'));
      this.draft.set(toDraft(settings));
    } catch {
      this.toasts.error(this.t('common.error'));
    }
  }

  private async loadCatalog(): Promise<void> {
    this.catalogLoading.set(true);
    try {
      const [roles, channels] = await Promise.all([
        firstValueFrom(this.api.get<DiscordRoleView[]>('api/admin/discord/roles')).catch(() =>
          firstValueFrom(this.api.get<DiscordRoleView[]>('api/admin/autorole/roles')),
        ),
        firstValueFrom(this.api.get<DiscordChannelView[]>('api/admin/discord/channels')),
      ]);
      this.discordRoles.set(roles);
      this.discordChannels.set(channels);
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.catalogLoading.set(false);
    }
  }
}

function toDraft(settings: GuildSettingsView): ApplicationsDraft {
  return {
    discord_applications_channel_id: settings.discord_applications_channel_id ?? '',
    discord_tickets_archive_channel_id: settings.discord_tickets_archive_channel_id ?? '',
    discord_applications_manage_role_id: settings.discord_applications_manage_role_id ?? '',
    discord_applications_accepted_role_id: settings.discord_applications_accepted_role_id ?? '',
    discord_applications_status_channel_id: settings.discord_applications_status_channel_id ?? '',
    discord_applications_status_role_id: settings.discord_applications_status_role_id ?? '',
    discord_applications_open: String(settings.discord_applications_open),
    discord_applications_panel_title: settings.discord_applications_panel_title ?? 'Applications',
    discord_applications_panel_message:
      settings.discord_applications_panel_message ?? 'Clicca il pulsante per creare una application.',
    discord_applications_welcome_title: settings.discord_applications_welcome_title ?? 'Benvenuto',
    discord_applications_welcome_message:
      settings.discord_applications_welcome_message ?? 'Di cosa hai bisogno?',
    discord_applications_status_open_message:
      settings.discord_applications_status_open_message ?? 'Le application sono aperte.',
    discord_applications_status_closed_message:
      settings.discord_applications_status_closed_message ?? 'Le application sono chiuse.',
    discord_applications_manage_title:
      settings.discord_applications_manage_title ?? 'Gestisci application',
    discord_applications_manage_message:
      settings.discord_applications_manage_message ??
      'Usa i pulsanti qui sotto per gestire questa application.',
    discord_applications_accept_title:
      settings.discord_applications_accept_title ?? 'Application accettata',
    discord_applications_accept_message:
      settings.discord_applications_accept_message ?? 'La tua application è stata accettata.',
    discord_applications_decline_title:
      settings.discord_applications_decline_title ?? 'Application rifiutata',
    discord_applications_decline_message:
      settings.discord_applications_decline_message ?? 'La tua application è stata rifiutata.',
    discord_applications_close_title:
      settings.discord_applications_close_title ?? 'Application chiusa',
    discord_applications_close_message:
      settings.discord_applications_close_message ?? 'Questa application è stata chiusa.',
    discord_applications_no_permission_title:
      settings.discord_applications_no_permission_title ?? 'Permessi insufficienti',
    discord_applications_no_permission_message:
      settings.discord_applications_no_permission_message ??
      'Non hai il permesso di gestire le application.',
    discord_applications_already_open_title:
      settings.discord_applications_already_open_title ?? 'Application già aperta',
    discord_applications_already_open_message:
      settings.discord_applications_already_open_message ?? 'Hai già un’application aperta.',
    discord_applications_closed_title:
      settings.discord_applications_closed_title ?? 'Application chiuse',
    discord_applications_closed_message:
      settings.discord_applications_closed_message ?? 'Le application sono attualmente chiuse.',
    discord_applications_error_message:
      settings.discord_applications_error_message ?? 'Si è verificato un errore. Riprova più tardi.',
    discord_applications_final_title:
      settings.discord_applications_final_title ?? 'Application conclusa',
    discord_applications_result_message:
      settings.discord_applications_result_message ?? 'Grazie per aver inviato la tua application.',
    discord_applications_panel_message_id: settings.discord_applications_panel_message_id ?? '',
    discord_tickets_welcome_title: settings.discord_tickets_welcome_title ?? 'Ticket di supporto',
    discord_tickets_welcome_message:
      settings.discord_tickets_welcome_message ??
      'Descrivi qui il problema: un membro dello staff ti risponderà appena possibile.',
    discord_tickets_closed_title: settings.discord_tickets_closed_title ?? 'Ticket chiuso',
    discord_tickets_closed_message: settings.discord_tickets_closed_message ?? 'Questo ticket è stato chiuso.',
    trial_role_id: settings.trial_role_id ?? '',
    trial_duration_days:
      settings.trial_duration_days == null ? '' : String(settings.trial_duration_days),
    discord_trials_channel_id: settings.discord_trials_channel_id ?? '',
  };
}
