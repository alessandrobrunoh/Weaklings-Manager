import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AutoRoleSettingsView,
  DiscordChannelKind,
  DiscordChannelView,
  DiscordRoleView,
  GuildSettingsView,
  UpdateAutoRoleRequest,
  UpdateGuildSettingsRequest,
  VoiceHub,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { SearchableSelect } from '../../shared/components/searchable-select/searchable-select';
import { Select } from '../../shared/components/select/select';
import {
  channelSelectOptions,
  roleSelectOptions,
  tagSelectOptions,
} from '../../shared/discord/discord-options';
import { ADMIN_SETTINGS_STYLES } from './admin-settings.styles';

interface DiscordSettingsDraft {
  discord_events_channel_id: string;
  discord_battles_channel_id: string;
  discord_battles_cta_channel_id: string;
  discord_community_events_channel_id: string;
  discord_events_forum_channel_id: string;
  discord_event_delivery: 'calendar' | 'message' | 'forum';
  discord_event_scheduled_tag_id: string;
  discord_event_live_tag_id: string;
  discord_event_cta_tag_id: string;
  discord_event_flash_tag_id: string;
  discord_audit_log_channel_id: string;
  discord_transaction_spam_channel_id: string;
  discord_splits_forum_channel_id: string;
  discord_split_pending_tag_id: string;
  discord_split_completed_tag_id: string;
  discord_split_not_completed_tag_id: string;
  discord_split_lost_tag_id: string;
  discord_event_voice_category_id: string;
  discord_community_voice_category_id: string;
  discord_community_role_id: string;
  default_split_fee: string;
  market_tax_percent: string;
  city_split_fee: string;
  hideout_split_fee: string;
  discord_bank_log_channel_id: string;
  bank_log_seller_accounts: string;
}

type DraftKey = keyof DiscordSettingsDraft;

/** One hub being edited; `key` keeps a row's controls in place while rows are added and removed. */
interface VoiceHubDraft {
  readonly key: number;
  trigger_channel_id: string;
  category_id: string;
  name_template: string;
}

type VoiceHubField = Exclude<keyof VoiceHubDraft, 'key'>;

/** The backend's limit. */
const MAX_VOICE_HUBS = 10;
const DEFAULT_VOICE_HUB_NAME = '{user}';

/** Read-only reminder state of the Albion bank log, shown beside its fields and never sent back. */
interface BankLogStatus {
  remindedOn: string | null;
  reminderError: string | null;
}

/** Whether the bot could read the server's channels and roles on the last attempt. */
type ConnectionState = 'checking' | 'connected' | 'disconnected';

/** A setting row whose control is a Discord channel picker. */
interface ChannelField {
  readonly key: DraftKey;
  readonly label: TranslationKey;
  readonly hint?: TranslationKey;
  readonly kinds: DiscordChannelKind[];
}

/** A setting row whose control is a forum tag picker. */
interface TagField {
  readonly key: DraftKey;
  readonly label: TranslationKey;
}

/** A percentage setting of the split economics. */
interface FeeField {
  readonly key: DraftKey;
  readonly label: TranslationKey;
  readonly hint?: TranslationKey;
}

const EMPTY_GUILD_SETTINGS_DRAFT: DiscordSettingsDraft = {
  discord_events_channel_id: '',
  discord_battles_channel_id: '',
  discord_battles_cta_channel_id: '',
  discord_community_events_channel_id: '',
  discord_events_forum_channel_id: '',
  discord_event_delivery: 'calendar',
  discord_event_scheduled_tag_id: '',
  discord_event_live_tag_id: '',
  discord_event_cta_tag_id: '',
  discord_event_flash_tag_id: '',
  discord_audit_log_channel_id: '',
  discord_transaction_spam_channel_id: '',
  discord_splits_forum_channel_id: '',
  discord_split_pending_tag_id: '',
  discord_split_completed_tag_id: '',
  discord_split_not_completed_tag_id: '',
  discord_split_lost_tag_id: '',
  discord_event_voice_category_id: '',
  discord_community_voice_category_id: '',
  discord_community_role_id: '',
  default_split_fee: '15',
  market_tax_percent: '6',
  city_split_fee: '15',
  hideout_split_fee: '15',
  discord_bank_log_channel_id: '',
  bank_log_seller_accounts: '',
};

/** The design's "Channels" card: every text channel the bot posts to. */
const CHANNEL_FIELDS: readonly ChannelField[] = [
  {
    key: 'discord_events_channel_id',
    label: 'admin.discord.eventsChannel',
    hint: 'admin.discord.eventsChannelHint',
    kinds: ['text'],
  },
  {
    key: 'discord_battles_channel_id',
    label: 'admin.discord.battlesChannel',
    hint: 'admin.discord.battlesChannelHint',
    kinds: ['text'],
  },
  {
    key: 'discord_community_events_channel_id',
    label: 'admin.discord.communityEventsChannel',
    hint: 'admin.discord.communityEventsChannelHint',
    kinds: ['text'],
  },
  {
    key: 'discord_transaction_spam_channel_id',
    label: 'admin.discord.transactionSpamChannel',
    hint: 'admin.discord.transactionSpamChannelHint',
    kinds: ['text'],
  },
  {
    key: 'discord_audit_log_channel_id',
    label: 'admin.discord.auditLogChannel',
    hint: 'admin.discord.auditLogChannelHint',
    kinds: ['text'],
  },
];

const EVENT_TAG_FIELDS: readonly TagField[] = [
  { key: 'discord_event_scheduled_tag_id', label: 'events.status.scheduled' },
  { key: 'discord_event_live_tag_id', label: 'events.status.live' },
  { key: 'discord_event_cta_tag_id', label: 'events.call_to_arms' },
  { key: 'discord_event_flash_tag_id', label: 'events.flashMass' },
];

const SPLIT_TAG_FIELDS: readonly TagField[] = [
  { key: 'discord_split_pending_tag_id', label: 'admin.discord.splitPendingTag' },
  { key: 'discord_split_completed_tag_id', label: 'admin.discord.splitCompletedTag' },
  { key: 'discord_split_not_completed_tag_id', label: 'admin.discord.splitNotCompletedTag' },
  { key: 'discord_split_lost_tag_id', label: 'admin.discord.splitLostTag' },
];

const FEE_FIELDS: readonly FeeField[] = [
  { key: 'default_split_fee', label: 'admin.split.defaultFee', hint: 'admin.split.defaultFeeHint' },
  { key: 'market_tax_percent', label: 'admin.split.marketTax', hint: 'admin.split.marketTaxHint' },
  { key: 'city_split_fee', label: 'admin.split.cityFee', hint: 'admin.split.locationFeeHint' },
  { key: 'hideout_split_fee', label: 'admin.split.hideoutFee', hint: 'admin.split.locationFeeHint' },
];

const BANK_LOG_REMINDER_ERROR_KEYS: Record<string, TranslationKey> = {
  missing_channel: 'admin.bankLog.reminderError.missingChannel',
  missing_staff_role: 'admin.bankLog.reminderError.missingStaffRole',
  missing_bot_token: 'admin.bankLog.reminderError.missingBotToken',
  discord_refused: 'admin.bankLog.reminderError.discordRefused',
};

/**
 * Discord settings: where the bot posts and which roles it uses.
 *
 * A connection banner, then cards of setting rows (label and hint on the left, picker on the
 * right): channels, event announcements, temporary voice channel hubs, loot splits, the Albion
 * bank log and roles. One form,
 * one Save in the header. The guild's message language and time zone live on the General page.
 */
@Component({
  selector: 'app-admin-discord',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorState, Icon, Loading, PageHeader, PageStack, RouterLink, SearchableSelect, Select],
  styles: [
    ADMIN_SETTINGS_STYLES,
    `
      .discord-form {
        display: grid;
        gap: var(--page-gap, 2rem);
      }
      .fee-input {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
      .fee-input .input {
        font-variant-numeric: tabular-nums;
      }
      .fee-input__unit {
        color: var(--color-text-secondary);
        font-size: 0.875rem;
        font-weight: 600;
      }
      .reminder-warning {
        margin: 0;
        padding: 0.75rem 1rem;
        border: 1px solid color-mix(in srgb, var(--color-warning) 30%, transparent);
        border-radius: var(--radius-inputs);
        background: color-mix(in srgb, var(--color-warning) 7%, transparent);
        color: var(--color-text);
        font-size: 0.875rem;
      }
      .text-link {
        color: var(--color-primary);
        font-size: 0.875rem;
        font-weight: 600;
        text-decoration: none;
      }
      .text-link:hover {
        text-decoration: underline;
      }
      .hub-row {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
        align-items: end;
        gap: 0.75rem;
        padding: 1rem 0;
        border-top: 1px solid var(--color-border);
      }
      .set-head + .hub-row {
        border-top: 0;
      }
      .hub-field {
        display: grid;
        gap: 0.375rem;
        min-width: 0;
      }
      .hub-field__label {
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 600;
      }
      .hub-empty {
        margin: 0;
        padding: 0 0 1rem;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
      }
      @media (max-width: 640px) {
        .hub-row {
          grid-template-columns: minmax(0, 1fr);
          align-items: stretch;
        }
      }
    `,
  ],
  template: `
    <app-page-header [title]="t('admin.discord.title')" [subtitle]="t('admin.discord.hint')">
      @if (canManageDiscordSettings() || canManageAutoRole()) {
        <button
          type="submit"
          form="discord-form"
          class="btn btn--primary"
          [disabled]="saving() || pageLoading() || loadError()"
        >
          <app-icon name="check" size="1.125rem" />
          {{ t('admin.discord.save') }}
        </button>
      }
    </app-page-header>

    <app-page-stack>
      @if (pageLoading()) {
        <app-loading variant="detail" />
      } @else if (loadError()) {
        <app-error-state [message]="t('admin.discord.loadFailed')" [retryLabel]="t('common.retry')" (retry)="reload()" />
      } @else {
        @if (canManageDiscordSettings() || canManageAutoRole()) {
          <section
            class="banner"
            [class.banner--success]="connection() === 'connected'"
            [class.banner--warning]="connection() === 'disconnected'"
            aria-labelledby="discord-connection-title"
          >
            <h2 id="discord-connection-title" class="sr-only">{{ t('admin.discord.sectionConnection') }}</h2>
            <app-icon class="banner__icon" [name]="connectionIcon()" size="1.375rem" />
            <div class="banner__body" role="status" aria-live="polite">
              <p class="banner__title">{{ connectionLabel() }}</p>
              <p class="banner__text">{{ connectionText() }}</p>
            </div>
            @if (connection() === 'disconnected') {
              <button type="button" class="btn btn--soft" [disabled]="catalogLoading()" (click)="retryConnection()">
                <app-icon name="refresh" size="1rem" />
                {{ t('common.retry') }}
              </button>
            }
          </section>
        }

        <form id="discord-form" class="discord-form" (submit)="save($event)">
          @if (canManageDiscordSettings()) {
            <section class="set-card" aria-labelledby="discord-channels-title">
              <div class="set-head">
                <h2 id="discord-channels-title" class="set-head__title">{{ t('admin.discord.sectionChannels') }}</h2>
              </div>
              @for (field of channelFields; track field.key) {
                <div class="set-row">
                  <div class="set-row__text">
                    <span class="set-row__label">{{ t(field.label) }}</span>
                    @if (field.hint) {
                      <p class="set-row__hint">{{ t(field.hint) }}</p>
                    }
                  </div>
                  <div class="set-row__control">
                    <app-searchable-select
                      [options]="channelOptions(field.kinds, draft()[field.key])"
                      [value]="draft()[field.key]"
                      [emptyLabel]="t('admin.discord.placeholder')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t(field.label)"
                      (valueChange)="setDraftValue(field.key, $event)"
                    />
                  </div>
                </div>
              }
            </section>

            <section class="set-card" aria-labelledby="discord-events-title">
              <div class="set-head">
                <div>
                  <h2 id="discord-events-title" class="set-head__title">{{ t('admin.discord.sectionEvents') }}</h2>
                  <p class="set-head__hint">{{ t('admin.discord.sectionEventsHint') }}</p>
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span id="discord-delivery-label" class="set-row__label">{{ t('events.discordDelivery.label') }}</span>
                </div>
                <div class="set-row__control">
                  <app-select
                    [options]="eventDeliveryOptions()"
                    [value]="draft().discord_event_delivery"
                    [ariaLabelledBy]="'discord-delivery-label'"
                    (valueChange)="setEventDelivery($event)"
                  />
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('events.discordDelivery.forum') }}</span>
                </div>
                <div class="set-row__control">
                  <app-searchable-select
                    [options]="channelOptions(['forum'], draft().discord_events_forum_channel_id)"
                    [value]="draft().discord_events_forum_channel_id"
                    [emptyLabel]="t('admin.discord.placeholder')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [loading]="catalogLoading()"
                    [ariaLabel]="t('events.discordDelivery.forum')"
                    (valueChange)="setDraftValue('discord_events_forum_channel_id', $event)"
                  />
                </div>
              </div>
              @for (field of eventTagFields; track field.key) {
                <div class="set-row">
                  <div class="set-row__text">
                    <span class="set-row__label">{{ t(field.label) }}</span>
                  </div>
                  <div class="set-row__control">
                    <app-searchable-select
                      [options]="tagOptions(draft().discord_events_forum_channel_id, draft()[field.key])"
                      [value]="draft()[field.key]"
                      [emptyLabel]="t('admin.discord.placeholder')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [disabled]="!draft().discord_events_forum_channel_id"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t(field.label)"
                      (valueChange)="setDraftValue(field.key, $event)"
                    />
                  </div>
                </div>
              }
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('admin.discord.eventVoiceCategory') }}</span>
                  <p class="set-row__hint">{{ t('admin.discord.eventVoiceCategoryHint') }}</p>
                </div>
                <div class="set-row__control">
                  <app-searchable-select
                    [options]="channelOptions(['category'], draft().discord_event_voice_category_id)"
                    [value]="draft().discord_event_voice_category_id"
                    [emptyLabel]="t('admin.discord.placeholder')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [loading]="catalogLoading()"
                    [ariaLabel]="t('admin.discord.eventVoiceCategory')"
                    (valueChange)="setDraftValue('discord_event_voice_category_id', $event)"
                  />
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('admin.discord.communityVoiceCategory') }}</span>
                  <p class="set-row__hint">{{ t('admin.discord.communityVoiceCategoryHint') }}</p>
                </div>
                <div class="set-row__control">
                  <app-searchable-select
                    [options]="channelOptions(['category'], draft().discord_community_voice_category_id)"
                    [value]="draft().discord_community_voice_category_id"
                    [emptyLabel]="t('admin.discord.placeholder')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [loading]="catalogLoading()"
                    [ariaLabel]="t('admin.discord.communityVoiceCategory')"
                    (valueChange)="setDraftValue('discord_community_voice_category_id', $event)"
                  />
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('admin.discord.communityRole') }}</span>
                  <p class="set-row__hint">{{ t('admin.discord.communityRoleHint') }}</p>
                </div>
                <div class="set-row__control">
                  <app-searchable-select
                    [options]="roleOptions(draft().discord_community_role_id)"
                    [value]="draft().discord_community_role_id"
                    [emptyLabel]="t('admin.discord.placeholder')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [loading]="catalogLoading()"
                    [ariaLabel]="t('admin.discord.communityRole')"
                    (valueChange)="setDraftValue('discord_community_role_id', $event)"
                  />
                </div>
              </div>
            </section>

            <section class="set-card" aria-labelledby="discord-voice-hubs-title">
              <div class="set-head">
                <div>
                  <h2 id="discord-voice-hubs-title" class="set-head__title">{{ t('admin.discord.sectionVoiceHubs') }}</h2>
                  <p class="set-head__hint">{{ t('admin.discord.sectionVoiceHubsHint') }}</p>
                </div>
                <button
                  type="button"
                  class="btn btn--soft btn--sm"
                  [disabled]="voiceHubs().length >= maxVoiceHubs"
                  (click)="addVoiceHub()"
                >
                  <app-icon name="plus" size="1rem" />
                  {{ t('admin.discord.voiceHubAdd') }}
                </button>
              </div>
              @for (hub of voiceHubs(); track hub.key; let index = $index) {
                <div class="hub-row" role="group" [attr.aria-label]="t('admin.discord.voiceHubLabel', { n: index + 1 })">
                  <div class="hub-field">
                    <span class="hub-field__label" aria-hidden="true">{{ t('admin.discord.voiceHubTrigger') }}</span>
                    <app-searchable-select
                      [options]="channelOptions(['voice'], hub.trigger_channel_id)"
                      [value]="hub.trigger_channel_id"
                      [emptyLabel]="t('admin.discord.placeholder')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t('admin.discord.voiceHubTrigger')"
                      (valueChange)="setVoiceHub(hub.key, 'trigger_channel_id', $event)"
                    />
                  </div>
                  <div class="hub-field">
                    <span class="hub-field__label" aria-hidden="true">{{ t('admin.discord.voiceHubCategory') }}</span>
                    <app-searchable-select
                      [options]="channelOptions(['category'], hub.category_id)"
                      [value]="hub.category_id"
                      [emptyLabel]="t('admin.discord.placeholder')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t('admin.discord.voiceHubCategory')"
                      (valueChange)="setVoiceHub(hub.key, 'category_id', $event)"
                    />
                  </div>
                  <div class="hub-field">
                    <label class="hub-field__label" [attr.for]="'voice-hub-name-' + hub.key">{{ t('admin.discord.voiceHubName') }}</label>
                    <input
                      class="input"
                      type="text"
                      maxlength="100"
                      autocomplete="off"
                      [placeholder]="defaultVoiceHubName"
                      [id]="'voice-hub-name-' + hub.key"
                      [value]="hub.name_template"
                      [title]="t('admin.discord.voiceHubNameHint')"
                      (input)="setVoiceHubName(hub.key, $event)"
                    />
                  </div>
                  <button
                    type="button"
                    class="btn btn--ghost btn--icon btn--sm"
                    [attr.aria-label]="t('admin.discord.voiceHubRemove')"
                    [title]="t('admin.discord.voiceHubRemove')"
                    (click)="removeVoiceHub(hub.key)"
                  >
                    <app-icon name="trash" size="1rem" />
                  </button>
                </div>
              } @empty {
                <p class="hub-empty">{{ t('admin.discord.voiceHubEmpty') }}</p>
              }
            </section>

            <section class="set-card" aria-labelledby="discord-splits-title">
              <div class="set-head">
                <div>
                  <h2 id="discord-splits-title" class="set-head__title">{{ t('admin.discord.sectionSplits') }}</h2>
                  <p class="set-head__hint">{{ t('admin.discord.sectionSplitsHint') }}</p>
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('admin.discord.splitsForumChannel') }}</span>
                  <p class="set-row__hint">{{ t('admin.discord.splitsForumChannelHint') }}</p>
                </div>
                <div class="set-row__control">
                  <app-searchable-select
                    [options]="channelOptions(['forum'], draft().discord_splits_forum_channel_id)"
                    [value]="draft().discord_splits_forum_channel_id"
                    [emptyLabel]="t('admin.discord.placeholder')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [loading]="catalogLoading()"
                    [ariaLabel]="t('admin.discord.splitsForumChannel')"
                    (valueChange)="setDraftValue('discord_splits_forum_channel_id', $event)"
                  />
                </div>
              </div>
              @for (field of splitTagFields; track field.key) {
                <div class="set-row">
                  <div class="set-row__text">
                    <span class="set-row__label">{{ t(field.label) }}</span>
                    <p class="set-row__hint">{{ t('admin.discord.splitTagHint') }}</p>
                  </div>
                  <div class="set-row__control">
                    <app-searchable-select
                      [options]="tagOptions(draft().discord_splits_forum_channel_id, draft()[field.key])"
                      [value]="draft()[field.key]"
                      [emptyLabel]="t('admin.discord.placeholder')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [disabled]="!draft().discord_splits_forum_channel_id"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t(field.label)"
                      (valueChange)="setDraftValue(field.key, $event)"
                    />
                  </div>
                </div>
              }
              @for (field of feeFields; track field.key) {
                <div class="set-row">
                  <div class="set-row__text">
                    <label class="set-row__label" [attr.for]="'discord-fee-' + field.key">{{ t(field.label) }}</label>
                    @if (field.hint) {
                      <p class="set-row__hint" [id]="'discord-fee-' + field.key + '-hint'">{{ t(field.hint) }}</p>
                    }
                  </div>
                  <div class="set-row__control">
                    <div class="fee-input">
                      <input
                        class="input"
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        inputmode="decimal"
                        [id]="'discord-fee-' + field.key"
                        [value]="draft()[field.key]"
                        [attr.aria-describedby]="field.hint ? 'discord-fee-' + field.key + '-hint' : null"
                        (input)="updateDraftField(field.key, $event)"
                      />
                      <span class="fee-input__unit" aria-hidden="true">%</span>
                    </div>
                  </div>
                </div>
              }
            </section>

            <section class="set-card" aria-labelledby="discord-bank-log-title">
              <div class="set-head">
                <h2 id="discord-bank-log-title" class="set-head__title">{{ t('admin.bankLog.title') }}</h2>
                <a class="text-link" [routerLink]="'/admin/bank-log'">{{ t('admin.bankLog.openLog') }}</a>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('admin.bankLog.reminderChannel') }}</span>
                  <p class="set-row__hint">{{ t('admin.bankLog.reminderChannelHint') }}</p>
                  @if (bankLogStatus().reminderError; as code) {
                    <p class="reminder-warning mt-2" role="status">{{ reminderErrorText(code) }}</p>
                  } @else if (bankLogStatus().remindedOn; as day) {
                    <p class="set-row__hint" role="status">{{ lastReminderText(day) }}</p>
                  }
                </div>
                <div class="set-row__control">
                  <app-searchable-select
                    [options]="channelOptions(['text'], draft().discord_bank_log_channel_id)"
                    [value]="draft().discord_bank_log_channel_id"
                    [emptyLabel]="t('admin.discord.placeholder')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [loading]="catalogLoading()"
                    [ariaLabel]="t('admin.bankLog.reminderChannel')"
                    (valueChange)="setDraftValue('discord_bank_log_channel_id', $event)"
                  />
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <label class="set-row__label" for="discord-bank-log-sellers">{{ t('admin.bankLog.sellerAccounts') }}</label>
                  <p id="admin-bank-log-sellers-hint" class="set-row__hint">{{ t('admin.bankLog.sellerAccountsHint') }}</p>
                </div>
                <div class="set-row__control set-row__control--wide">
                  <input
                    id="discord-bank-log-sellers"
                    class="input"
                    type="text"
                    maxlength="500"
                    autocomplete="off"
                    placeholder="WeaklingsGM"
                    [value]="draft().bank_log_seller_accounts"
                    aria-describedby="admin-bank-log-sellers-hint"
                    (input)="updateDraftField('bank_log_seller_accounts', $event)"
                  />
                </div>
              </div>
            </section>
          }

          @if (canManageDiscordSettings() || canManageAutoRole()) {
            <section class="set-card" aria-labelledby="discord-roles-title">
              <div class="set-head">
                <div>
                  <h2 id="discord-roles-title" class="set-head__title">{{ t('admin.discord.sectionRoles') }}</h2>
                  <p class="set-head__hint">{{ t('admin.discord.sectionRolesHint') }}</p>
                </div>
              </div>
              @if (canManageAutoRole()) {
                <div class="set-row">
                  <div class="set-row__text">
                    <span class="set-row__label">{{ t('admin.autorole.title') }}</span>
                    <p class="set-row__hint">{{ t('admin.autorole.hint') }}</p>
                  </div>
                  <div class="set-row__control">
                    <app-searchable-select
                      [options]="roleOptions(autoRoleDraft())"
                      [value]="autoRoleDraft()"
                      [emptyLabel]="t('admin.autorole.disabled')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t('admin.autorole.role')"
                      (valueChange)="autoRoleDraft.set($event)"
                    />
                  </div>
                </div>
              }
              @if (canManageDiscordSettings()) {
                <div class="set-row">
                  <div class="set-row__text">
                    <span class="set-row__label">{{ t('admin.allianceRole.role') }}</span>
                    <p class="set-row__hint">{{ t(isAlliance() ? 'admin.allianceRole.hintAlliance' : 'admin.allianceRole.hintGuild') }}</p>
                  </div>
                  <div class="set-row__control">
                    <app-searchable-select
                      [options]="roleOptions(allianceRoleDraft())"
                      [value]="allianceRoleDraft()"
                      [emptyLabel]="t('admin.allianceRole.disabled')"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [loading]="catalogLoading()"
                      [ariaLabel]="t('admin.allianceRole.role')"
                      (valueChange)="allianceRoleDraft.set($event)"
                    />
                  </div>
                </div>
              }
            </section>
          }
        </form>
      }
    </app-page-stack>
  `,
})
export class AdminDiscord {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly channelFields = CHANNEL_FIELDS;
  protected readonly eventTagFields = EVENT_TAG_FIELDS;
  protected readonly splitTagFields = SPLIT_TAG_FIELDS;
  protected readonly feeFields = FEE_FIELDS;
  protected readonly maxVoiceHubs = MAX_VOICE_HUBS;
  protected readonly defaultVoiceHubName = DEFAULT_VOICE_HUB_NAME;
  protected readonly voiceHubs = signal<VoiceHubDraft[]>([]);
  private nextVoiceHubKey = 0;

  protected readonly canManageDiscordSettings = computed(() =>
    this.auth.hasPermission('admin.settings.manage'),
  );
  protected readonly canManageAutoRole = computed(() => this.auth.hasPermission('autorole.manage'));
  protected readonly guildSettingsLoading = signal(true);
  protected readonly autoRoleLoading = signal(true);
  protected readonly catalogLoading = signal(false);
  protected readonly connection = signal<ConnectionState>('checking');
  /** Set when settings the form is built from could not be read; the form is hidden so a save cannot overwrite them with blanks. */
  protected readonly loadError = signal(false);
  protected readonly saving = signal(false);
  protected readonly draft = signal<DiscordSettingsDraft>({ ...EMPTY_GUILD_SETTINGS_DRAFT });
  protected readonly bankLogStatus = signal<BankLogStatus>({ remindedOn: null, reminderError: null });
  protected readonly discordRoles = signal<DiscordRoleView[]>([]);
  protected readonly discordChannels = signal<DiscordChannelView[]>([]);
  protected readonly autoRoleDraft = signal('');
  protected readonly allianceRoleDraft = signal('');
  protected readonly isAlliance = computed(() => this.auth.profile()?.tenant_kind === 'alliance');
  protected readonly pageLoading = computed(
    () =>
      (this.canManageDiscordSettings() && this.guildSettingsLoading()) ||
      (this.canManageAutoRole() && this.autoRoleLoading()),
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly connectionIcon = computed<IconName>(() => {
    switch (this.connection()) {
      case 'connected':
        return 'discord';
      case 'disconnected':
        return 'alert';
      default:
        return 'loader';
    }
  });

  protected readonly connectionLabel = computed(() => {
    switch (this.connection()) {
      case 'connected':
        return this.t('admin.discord.connected');
      case 'disconnected':
        return this.t('admin.discord.notConnected');
      default:
        return this.t('admin.discord.checking');
    }
  });

  /** What the bot can see is the only connection fact the API gives, so the banner says that. */
  protected readonly connectionText = computed(() => {
    switch (this.connection()) {
      case 'connected':
        return this.t('admin.discord.catalogCount', {
          channels: this.discordChannels().length,
          roles: this.discordRoles().length,
        });
      case 'disconnected':
        return this.t('admin.discord.connectionFailed');
      default:
        return this.t('admin.discord.connectionHint');
    }
  });

  protected readonly eventDeliveryOptions = computed(() => [
    { value: 'calendar', label: this.t('events.discordDelivery.calendar') },
    { value: 'message', label: this.t('events.discordDelivery.message') },
    { value: 'forum', label: this.t('events.discordDelivery.forum') },
  ]);

  constructor() {
    void this.loadAll();
  }

  protected reload(): void {
    void this.loadAll();
  }

  protected retryConnection(): void {
    void this.loadCatalog();
  }

  protected channelOptions(kinds: DiscordChannelKind[], selectedId: string) {
    return channelSelectOptions(this.discordChannels(), kinds, selectedId);
  }

  protected roleOptions(selectedId: string) {
    return roleSelectOptions(this.discordRoles(), selectedId);
  }

  /** Tags of the given forum channel; event tags come from the events forum, split tags from the split forum. */
  protected tagOptions(forumId: string, selectedId: string) {
    return tagSelectOptions(this.discordChannels(), forumId, selectedId);
  }

  protected reminderErrorText(code: string): string {
    const key = BANK_LOG_REMINDER_ERROR_KEYS[code];
    return key ? this.t(key) : this.t('admin.bankLog.reminderError.generic');
  }

  protected lastReminderText(day: string): string {
    // The backend sends the UTC day; format it as a calendar date without shifting it by the viewer's zone.
    const date = new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString(
      this.translate.locale(),
      { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' },
    );
    return this.translate.t('admin.bankLog.lastReminder', { date });
  }

  protected setEventDelivery(value: string): void {
    if (value !== 'calendar' && value !== 'message' && value !== 'forum') return;
    this.draft.update((draft) => ({ ...draft, discord_event_delivery: value }));
  }

  protected setDraftValue(field: DraftKey, value: string): void {
    this.draft.update((draft) => ({ ...draft, [field]: value }));
    if (field === 'discord_splits_forum_channel_id') {
      this.clearInvalidTags(SPLIT_TAG_FIELDS, value);
    } else if (field === 'discord_events_forum_channel_id') {
      this.clearInvalidTags(EVENT_TAG_FIELDS, value);
    }
  }

  protected updateDraftField(field: DraftKey, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.draft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected addVoiceHub(): void {
    if (this.voiceHubs().length >= MAX_VOICE_HUBS) return;
    this.voiceHubs.update((hubs) => [
      ...hubs,
      { key: this.nextVoiceHubKey++, trigger_channel_id: '', category_id: '', name_template: '' },
    ]);
  }

  protected removeVoiceHub(key: number): void {
    this.voiceHubs.update((hubs) => hubs.filter((hub) => hub.key !== key));
  }

  protected setVoiceHub(key: number, field: VoiceHubField, value: string): void {
    this.voiceHubs.update((hubs) =>
      hubs.map((hub) => (hub.key === key ? { ...hub, [field]: value } : hub)),
    );
  }

  protected setVoiceHubName(key: number, event: Event): void {
    this.setVoiceHub(key, 'name_template', (event.target as HTMLInputElement).value);
  }

  private setVoiceHubsFrom(settings: GuildSettingsView): void {
    this.voiceHubs.set(
      (settings.discord_voice_hubs ?? []).map((hub) => ({
        key: this.nextVoiceHubKey++,
        trigger_channel_id: hub.trigger_channel_id,
        category_id: hub.category_id,
        name_template: hub.name_template === DEFAULT_VOICE_HUB_NAME ? '' : hub.name_template,
      })),
    );
  }

  /**
   * The hubs to send: rows left entirely blank are dropped, a blank name means `{user}`.
   * `null` when a row has only one of its two channels, which the backend would refuse.
   */
  private voiceHubsToSave(): VoiceHub[] | null {
    const hubs: VoiceHub[] = [];
    for (const hub of this.voiceHubs()) {
      const trigger = hub.trigger_channel_id.trim();
      const category = hub.category_id.trim();
      if (!trigger && !category) continue;
      if (!trigger || !category) return null;
      hubs.push({
        trigger_channel_id: trigger,
        category_id: category,
        name_template: hub.name_template.trim() || DEFAULT_VOICE_HUB_NAME,
      });
    }
    return hubs;
  }

  /** A tag only exists on its forum, so changing the forum drops tags the new one does not have. */
  private clearInvalidTags(fields: readonly TagField[], forumId: string): void {
    const valid = new Set(
      this.discordChannels()
        .find((channel) => channel.id === forumId)
        ?.available_tags.map((tag) => tag.id) ?? [],
    );
    this.draft.update((draft) => {
      const next = { ...draft };
      for (const { key } of fields) {
        if (next[key] && !valid.has(next[key])) {
          (next as Record<DraftKey, string>)[key] = '';
        }
      }
      return next;
    });
  }

  private async loadAll(): Promise<void> {
    this.loadError.set(false);
    this.guildSettingsLoading.set(this.canManageDiscordSettings());
    this.autoRoleLoading.set(this.canManageAutoRole());
    const tasks: Promise<void>[] = [];
    if (this.canManageDiscordSettings() || this.canManageAutoRole()) {
      tasks.push(this.loadCatalog());
    }
    if (this.canManageDiscordSettings()) {
      tasks.push(this.loadGuildSettings());
    }
    if (this.canManageAutoRole()) {
      tasks.push(this.loadAutoRole());
    }
    await Promise.all(tasks);
  }

  private async loadCatalog(): Promise<void> {
    this.catalogLoading.set(true);
    this.connection.set('checking');
    try {
      const [roles, channels] = await Promise.all([
        firstValueFrom(this.api.get<DiscordRoleView[]>('api/admin/discord/roles')).catch(() =>
          firstValueFrom(this.api.get<DiscordRoleView[]>('api/admin/autorole/roles')),
        ),
        this.canManageDiscordSettings()
          ? firstValueFrom(this.api.get<DiscordChannelView[]>('api/admin/discord/channels'))
          : Promise.resolve([] as DiscordChannelView[]),
      ]);
      this.discordRoles.set(roles);
      this.discordChannels.set(channels);
      this.connection.set('connected');
    } catch {
      // The banner explains the failure and offers a retry; the raw error stays out of the UI.
      this.connection.set('disconnected');
    } finally {
      this.catalogLoading.set(false);
    }
  }

  private async loadGuildSettings(): Promise<void> {
    this.guildSettingsLoading.set(true);
    try {
      const settings = await firstValueFrom(this.api.get<GuildSettingsView>('api/admin/settings'));
      this.draft.set(toDraft(settings));
      this.setVoiceHubsFrom(settings);
      this.bankLogStatus.set(toBankLogStatus(settings));
      this.allianceRoleDraft.set(settings.discord_alliance_role_id ?? '');
      if (this.autoRoleLoading() && settings.discord_auto_role_id) {
        this.autoRoleDraft.set(settings.discord_auto_role_id);
      }
    } catch {
      this.loadError.set(true);
    } finally {
      this.guildSettingsLoading.set(false);
    }
  }

  protected async save(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    if (this.saving()) {
      return;
    }
    if (this.canManageDiscordSettings() && this.voiceHubsToSave() === null) {
      this.toasts.error(this.t('admin.discord.voiceHubIncomplete'));
      return;
    }
    this.saving.set(true);
    try {
      const tasks: Promise<void>[] = [];
      if (this.canManageDiscordSettings()) {
        tasks.push(this.persistGuildSettings());
      }
      if (this.canManageAutoRole()) {
        tasks.push(this.persistAutoRole());
      }
      await Promise.all(tasks);
      this.toasts.success(
        this.canManageDiscordSettings() ? this.t('admin.discord.saved') : this.t('admin.autorole.saved'),
      );
    } catch {
      this.toasts.error(this.t('admin.discord.saveFailed'));
      if (this.canManageAutoRole()) {
        await this.loadAutoRole();
      }
    } finally {
      this.saving.set(false);
    }
  }

  private async persistGuildSettings(): Promise<void> {
    const draft = this.draft();
    // Language and time zone are edited on the General page; omitting them leaves them unchanged.
    const body: UpdateGuildSettingsRequest = {
      discord_events_channel_id: draft.discord_events_channel_id.trim(),
      discord_battles_channel_id: draft.discord_battles_channel_id.trim(),
      discord_battles_cta_channel_id: draft.discord_battles_cta_channel_id.trim(),
      discord_community_events_channel_id: draft.discord_community_events_channel_id.trim(),
      discord_events_forum_channel_id: draft.discord_events_forum_channel_id.trim(),
      discord_event_delivery: draft.discord_event_delivery,
      discord_event_scheduled_tag_id: draft.discord_event_scheduled_tag_id.trim(),
      discord_event_live_tag_id: draft.discord_event_live_tag_id.trim(),
      discord_event_cta_tag_id: draft.discord_event_cta_tag_id.trim(),
      discord_event_flash_tag_id: draft.discord_event_flash_tag_id.trim(),
      discord_audit_log_channel_id: draft.discord_audit_log_channel_id.trim(),
      discord_transaction_spam_channel_id: draft.discord_transaction_spam_channel_id.trim(),
      discord_splits_forum_channel_id: draft.discord_splits_forum_channel_id.trim(),
      discord_split_pending_tag_id: draft.discord_split_pending_tag_id.trim(),
      discord_split_completed_tag_id: draft.discord_split_completed_tag_id.trim(),
      discord_split_not_completed_tag_id: draft.discord_split_not_completed_tag_id.trim(),
      discord_split_lost_tag_id: draft.discord_split_lost_tag_id.trim(),
      discord_event_voice_category_id: draft.discord_event_voice_category_id.trim(),
      discord_community_voice_category_id: draft.discord_community_voice_category_id.trim(),
      discord_community_role_id: draft.discord_community_role_id.trim(),
      discord_voice_hubs: this.voiceHubsToSave() ?? [],
      discord_bank_log_channel_id: draft.discord_bank_log_channel_id.trim(),
      bank_log_seller_accounts: draft.bank_log_seller_accounts.trim(),
      default_split_fee: Number(draft.default_split_fee),
      market_tax_percent: Number(draft.market_tax_percent),
      city_split_fee: Number(draft.city_split_fee),
      hideout_split_fee: Number(draft.hideout_split_fee),
      discord_alliance_role_id: this.allianceRoleDraft(),
      ...(this.canManageAutoRole() ? { discord_auto_role_id: this.autoRoleDraft() } : {}),
    };
    const updated = await firstValueFrom(this.api.put<GuildSettingsView>('api/admin/settings', body));
    this.draft.set(toDraft(updated));
    this.setVoiceHubsFrom(updated);
    this.bankLogStatus.set(toBankLogStatus(updated));
  }

  private async loadAutoRole(): Promise<void> {
    this.autoRoleLoading.set(true);
    try {
      const settings = await firstValueFrom(this.api.get<AutoRoleSettingsView>('api/admin/autorole'));
      this.autoRoleDraft.set(settings.discord_auto_role_id ?? '');
      if (this.discordRoles().length === 0) {
        try {
          const roles = await firstValueFrom(
            this.api.get<DiscordRoleView[]>('api/admin/autorole/roles'),
          );
          this.discordRoles.set(roles);
        } catch {
          // Catalog load already reports Discord role failures.
        }
      }
    } catch {
      this.loadError.set(true);
    } finally {
      this.autoRoleLoading.set(false);
    }
  }

  private async persistAutoRole(): Promise<void> {
    const body: UpdateAutoRoleRequest = { discord_auto_role_id: this.autoRoleDraft() };
    const updated = await firstValueFrom(this.api.put<AutoRoleSettingsView>('api/admin/autorole', body));
    this.autoRoleDraft.set(updated.discord_auto_role_id ?? '');
  }
}

function toDraft(settings: GuildSettingsView): DiscordSettingsDraft {
  return {
    discord_events_channel_id: settings.discord_events_channel_id ?? '',
    discord_battles_channel_id: settings.discord_battles_channel_id ?? '',
    discord_battles_cta_channel_id: settings.discord_battles_cta_channel_id ?? '',
    discord_community_events_channel_id: settings.discord_community_events_channel_id ?? '',
    discord_events_forum_channel_id: settings.discord_events_forum_channel_id ?? '',
    discord_event_delivery: settings.discord_event_delivery ?? 'calendar',
    discord_event_scheduled_tag_id: settings.discord_event_scheduled_tag_id ?? '',
    discord_event_live_tag_id: settings.discord_event_live_tag_id ?? '',
    discord_event_cta_tag_id: settings.discord_event_cta_tag_id ?? '',
    discord_event_flash_tag_id: settings.discord_event_flash_tag_id ?? '',
    discord_audit_log_channel_id: settings.discord_audit_log_channel_id ?? '',
    discord_transaction_spam_channel_id: settings.discord_transaction_spam_channel_id ?? '',
    discord_splits_forum_channel_id: settings.discord_splits_forum_channel_id ?? '',
    discord_split_pending_tag_id: settings.discord_split_pending_tag_id ?? '',
    discord_split_completed_tag_id: settings.discord_split_completed_tag_id ?? '',
    discord_split_not_completed_tag_id: settings.discord_split_not_completed_tag_id ?? '',
    discord_split_lost_tag_id: settings.discord_split_lost_tag_id ?? '',
    discord_event_voice_category_id: settings.discord_event_voice_category_id ?? '',
    discord_community_voice_category_id: settings.discord_community_voice_category_id ?? '',
    discord_community_role_id: settings.discord_community_role_id ?? '',
    default_split_fee: String(settings.default_split_fee ?? 15),
    market_tax_percent: String(settings.market_tax_percent ?? 6),
    city_split_fee: String(settings.city_split_fee ?? settings.default_split_fee ?? 15),
    hideout_split_fee: String(settings.hideout_split_fee ?? settings.default_split_fee ?? 15),
    discord_bank_log_channel_id: settings.discord_bank_log_channel_id ?? '',
    bank_log_seller_accounts: settings.bank_log_seller_accounts ?? '',
  };
}

function toBankLogStatus(settings: GuildSettingsView): BankLogStatus {
  return {
    remindedOn: settings.bank_log_reminded_on ?? null,
    reminderError: settings.bank_log_reminder_error ?? null,
  };
}
