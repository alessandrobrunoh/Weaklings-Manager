import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  DiscordChannelView,
  DiscordRoleView,
  PaginatedData,
  PassExemptUserView,
  ProgressionSeasonView,
  SeasonResetView,
  UserProfile,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { DataTable } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import type { DataTableColumn } from '../../shared/components/data-table/data-table-column';
import { DateTimeInput } from '../../shared/components/datetime-input/datetime-input';
import { Dialog } from '../../shared/components/dialog/dialog';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { channelSelectOptions } from '../../shared/discord/discord-options';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { type ActivityIconName, AdminActivityIcon } from './admin-activity-icon';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import { AdminProgressionDeliveries } from './admin-progression-deliveries';
import { AdminProgressionForecast } from './admin-progression-forecast';
import { AdminProgressionRewards } from './admin-progression-rewards';
import { AdminProgressionSeasonRewards } from './admin-progression-season-rewards';
import {
  type GuildRank,
  isSnowflake,
  levelCap,
  type ProgressionSettings,
  type ProgressionSettingsUpdate,
} from './progression-admin.models';
import {
  type ForecastCurve,
  type ForecastRank,
  type ForecastRates,
  threshold,
} from './progression-forecast';

interface ProgressionDraft {
  xp_base: number;
  xp_exponent: number;
  max_level: number;
  xp_message: number;
  xp_event_create: number;
  xp_fight_attendance: number;
  xp_event_complete: number;
  xp_vod: number;
  message_cooldown_secs: number;
  message_min_chars: number;
  warn_threshold: number;
  vod_forum_channel_id: string;
  discord_achievements_channel_id: string;
}

type DraftNumberField = {
  [K in keyof ProgressionDraft]: ProgressionDraft[K] extends number ? K : never;
}[keyof ProgressionDraft];

/** One "XP per action" row: the draft field it edits, its icon, title and help text. */
interface ActionRow {
  readonly field: DraftNumberField;
  readonly icon: ActivityIconName | 'swords';
  readonly title: TranslationKey;
  readonly help: TranslationKey;
}

const ACTION_ROWS: readonly ActionRow[] = [
  { field: 'xp_vod', icon: 'video', title: 'admin.progression.actionVod', help: 'admin.progression.helpXpVod' },
  {
    field: 'xp_event_create',
    icon: 'calendar-plus',
    title: 'admin.progression.actionEventCreate',
    help: 'admin.progression.helpXpEventCreate',
  },
  {
    field: 'xp_event_complete',
    icon: 'calendar-check',
    title: 'admin.progression.actionEventComplete',
    help: 'admin.progression.helpXpEventComplete',
  },
  {
    field: 'xp_fight_attendance',
    icon: 'swords',
    title: 'admin.progression.actionFightAttendance',
    help: 'admin.progression.helpXpFightAttendance',
  },
  {
    field: 'xp_message',
    icon: 'message-square',
    title: 'admin.progression.actionMessage',
    help: 'admin.progression.helpXpMessage',
  },
];

type SeasonState = 'live' | 'upcoming' | 'ended' | 'inactive';

interface SeasonRow {
  readonly season: ProgressionSeasonView;
  readonly state: SeasonState;
}

const SEASON_STATE_LABELS: Record<SeasonState, TranslationKey> = {
  live: 'admin.progression.live',
  upcoming: 'admin.progression.upcoming',
  ended: 'admin.progression.ended',
  inactive: 'admin.progression.inactive',
};

const SEASON_STATE_TONES: Record<SeasonState, string> = {
  live: 'act-tone-success',
  upcoming: 'act-tone-info',
  ended: 'act-tone-neutral',
  inactive: 'act-tone-neutral',
};

interface CurveBar {
  readonly level: number;
  readonly xp: number;
  /** Bar height as a percentage of the tallest bar. */
  readonly height: number;
  /** A guild rank starts at this level. */
  readonly rank: boolean;
}

/** More bars than this would be thinner than a pixel on a phone; levels are sampled instead. */
const MAX_CURVE_BARS = 50;
/** Levels the curve preview draws when the track has no last level. */
const UNLIMITED_PREVIEW_LEVELS = 50;

interface RankRow {
  readonly rank: GuildRank;
  readonly index: number;
  readonly level: number;
  /** XP of the rank's level under the draft curve. */
  readonly xp: number;
}

/** Rank being edited in the dialog. `index` is null while adding a new rank. */
interface RankDialog {
  index: number | null;
  name: string;
  min_level: number;
  discord_role_id: string;
}

/** Season being edited in the dialog. `id` is null while opening a new season. */
interface SeasonDialog {
  id: number | null;
  name: string;
  starts_at: string;
  ends_at: string;
  activate: boolean;
}

/** Season about to be reset; the admin types its name to confirm. */
interface SeasonResetDialog {
  season: ProgressionSeasonView;
  /** The season is under way, so the reset restarts it from now. */
  running: boolean;
  typed: string;
}

const EMPTY_PROGRESSION_DRAFT: ProgressionDraft = {
  xp_base: 100,
  xp_exponent: 1.5,
  max_level: 50,
  xp_message: 1,
  xp_event_create: 25,
  xp_fight_attendance: 10,
  xp_event_complete: 15,
  xp_vod: 40,
  message_cooldown_secs: 60,
  message_min_chars: 2,
  warn_threshold: 3,
  vod_forum_channel_id: '',
  discord_achievements_channel_id: '',
};

const MAX_GUILD_RANKS = 20;

/** Level a rank is anchored to; ranks saved before levels existed read as level 1. */
function rankLevel(rank: GuildRank): number {
  return rank.min_level && rank.min_level > 0 ? rank.min_level : 1;
}

/**
 * Season XP: seasons, XP per action, the level curve, message and Discord limits, level-anchored
 * guild ranks, the draft forecast, Guild Pass rewards and the delivery queue.
 */
@Component({
  selector: 'app-admin-progression',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    COMPACT_FEATURE_STYLES,
    ADMIN_ACTIVITY_STYLES,
    `
      .curve {
        display: flex;
        align-items: flex-end;
        gap: clamp(1px, 0.35vw, 6px);
        height: 10rem;
        margin: 0;
        padding: 0.5rem 0 1.25rem;
        list-style: none;
      }
      .curve__bar {
        flex: 1 1 0;
        min-width: 1px;
        min-height: 3px;
        border-radius: var(--radius-sm) var(--radius-sm) 0 0;
        background: color-mix(in oklab, var(--color-warning) 27%, transparent);
      }
      .curve__bar--rank {
        background: var(--color-warning);
      }
      .curve-legend {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.25rem 1rem;
        margin: -0.75rem 0 0.75rem;
      }
      .curve-legend__key {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
      }
      .curve-legend__swatch {
        width: 0.625rem;
        height: 0.625rem;
        border-radius: var(--radius-xs);
        background: var(--color-warning);
      }
      .season-actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 0.5rem;
      }
      .reset-list {
        display: grid;
        gap: 0.25rem;
        margin: 0;
        padding-left: 1.25rem;
        list-style: disc;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
      }
      .reset-note {
        margin: 0;
        padding: 0.5rem 0.75rem;
        border: 1px solid var(--color-warning);
        border-radius: var(--radius-sm);
        background: color-mix(in oklab, var(--color-warning) 10%, transparent);
        font-size: 0.875rem;
      }
      .exempt-list {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin: 0.75rem 0 0;
        padding: 0;
        list-style: none;
      }
      .exempt-chip {
        gap: 0.25rem;
        padding-right: 0.25rem;
      }
      .exempt-chip__remove {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 1.5rem;
        height: 1.5rem;
        border: 0;
        border-radius: var(--radius-full);
        background: transparent;
        color: inherit;
        cursor: pointer;
      }
      .exempt-chip__remove:hover {
        background: var(--color-surface-3);
      }
      .exempt-chip__remove:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
      }
    `,
  ],
  imports: [
    AdminActivityIcon,
    AdminProgressionDeliveries,
    AdminProgressionForecast,
    AdminProgressionRewards,
    AdminProgressionSeasonRewards,
    Checkbox,
    DataTable,
    DataTableCell,
    DateTimeInput,
    Dialog,
    ErrorState,
    Icon,
    Loading,
    PageHeader,
    SearchableSelect,
    Select,
  ],
  template: `
    <app-page-header
      [title]="t('admin.progression.title')"
      [subtitle]="t('admin.progression.subtitle')"
    >
      @if (progressionSettings()) {
        <button type="submit" form="progression-settings-form" class="btn btn--primary"
          [disabled]="progressionSaving() || achievementsChannelInvalid()">
          <app-icon name="check" size="1.125rem" />
          {{ t('common.save') }}
        </button>
      }
    </app-page-header>

    @if (progressionLoading()) {
      <app-loading variant="detail" />
    } @else if (progressionSettings()) {
      <div class="act-stack">
        <section id="progression-seasons" class="act-panel" aria-labelledby="progression-seasons-title">
          <div class="act-panel__head">
            <div>
              <h2 id="progression-seasons-title" class="act-panel__title">{{ t('admin.progression.seasons') }}</h2>
              <p class="act-panel__hint">{{ t('admin.progression.seasonsHint') }}</p>
            </div>
            <button type="button" class="btn btn--soft btn--sm" (click)="openSeasonDialog(null)">
              <app-icon name="plus" size="1rem" />
              {{ t('admin.progression.createSeason') }}
            </button>
          </div>
          @for (row of seasonRows(); track row.season.id) {
            <div class="act-row">
              <div class="act-row__text">
                <p class="act-row__title">{{ row.season.name }}</p>
                <p class="act-row__hint">
                  {{ t('admin.progression.seasonRange', {
                    start: formatDate(row.season.starts_at),
                    end: formatDate(row.season.ends_at),
                  }) }}
                </p>
              </div>
              <div class="act-row__control">
                <span [class]="seasonTone(row.state)">{{ t(seasonLabel(row.state)) }}</span>
                <div class="season-actions">
                  @if (!row.season.is_active) {
                    <button type="button" class="btn btn--ghost btn--sm"
                      [attr.aria-label]="t('admin.progression.activateNamed', { name: row.season.name })"
                      (click)="activateSeason(row.season.id)">
                      {{ t('admin.progression.activate') }}
                    </button>
                  }
                  <button type="button" class="btn btn--soft btn--sm"
                    [attr.aria-label]="t('admin.progression.editNamed', { name: row.season.name })"
                    (click)="openSeasonDialog(row.season)">
                    {{ t('common.edit') }}
                  </button>
                  @if (canResetSeason()) {
                    <button type="button" class="btn btn--danger btn--sm"
                      [attr.aria-label]="t('admin.progression.seasonResetNamed', { name: row.season.name })"
                      (click)="openSeasonReset(row.season)">
                      <app-icon name="refresh" size="1rem" />
                      {{ t('admin.progression.seasonReset') }}
                    </button>
                  }
                </div>
              </div>
            </div>
          } @empty {
            <div class="act-row">
              <div class="act-row__text">
                <p class="act-row__title">{{ t('admin.progression.noSeason') }}</p>
                <p class="act-row__hint">{{ t('admin.progression.noSeasonHint') }}</p>
              </div>
            </div>
          }
        </section>

        <form id="progression-settings-form" class="act-stack" (submit)="saveProgressionSettings($event)">
          <p class="hint">{{ t('validation.requiredLegend') }}</p>

          <section class="act-panel" aria-labelledby="progression-actions-title">
            <div class="act-panel__head">
              <div>
                <h2 id="progression-actions-title" class="act-panel__title">{{ t('admin.progression.xpPerAction') }}</h2>
                <p class="act-panel__hint">{{ t('admin.progression.xpPerActionHint') }}</p>
              </div>
            </div>
            @for (row of actionRows; track row.field) {
              <label class="act-row">
                <span class="act-row__text">
                  <span class="act-row__title">
                    {{ t(row.title, { secs: progressionDraft().message_cooldown_secs }) }}
                    <span class="act-required" aria-hidden="true">*</span>
                  </span>
                  <span class="act-row__hint" [id]="'progression-help-' + row.field">{{ t(row.help) }}</span>
                </span>
                <span class="act-row__control">
                  @if (row.icon === 'swords') {
                    <app-icon class="act-row__icon" name="swords" size="1rem" />
                  } @else {
                    <app-admin-activity-icon class="act-row__icon" [name]="row.icon" />
                  }
                  <input class="act-field" type="number" min="0" required
                    [attr.aria-describedby]="'progression-help-' + row.field"
                    [value]="progressionDraft()[row.field]"
                    (input)="updateProgressionNumber(row.field, $event)" />
                  <span class="act-unit">{{ t('admin.progression.xpUnit') }}</span>
                </span>
              </label>
            }
          </section>

          <section class="act-panel" aria-labelledby="progression-curve-title">
            <div class="act-panel__head">
              <div>
                <h2 id="progression-curve-title" class="act-panel__title">{{ t('admin.progression.curve') }}</h2>
                <p class="act-panel__hint">{{ t('admin.progression.curveChartHint') }}</p>
              </div>
            </div>
            <ul class="curve" role="img" [attr.aria-label]="curveLabel()">
              @for (bar of curveBars(); track bar.level) {
                <li class="curve__bar" [class.curve__bar--rank]="bar.rank" [style.height.%]="bar.height"
                  [attr.title]="t('admin.progression.curveBar', { level: bar.level, xp: formatInt(bar.xp) })"></li>
              }
            </ul>
            <div class="curve-legend">
              <span class="hint curve-legend__key">
                <span class="curve-legend__swatch" aria-hidden="true"></span>
                {{ t('admin.progression.curveRankKey') }}
              </span>
              <span class="hint">{{ t('admin.progression.curveHint') }}</span>
            </div>
            <label class="act-row">
              <span class="act-row__text">
                <span class="act-row__title">
                  {{ t('admin.progression.maxLevel') }}
                  <span class="act-required" aria-hidden="true">*</span>
                </span>
                <span id="progression-help-max-level" class="act-row__hint">
                  {{ t('admin.progression.helpMaxLevel') }} {{ t('admin.progression.maxLevelZero') }}
                </span>
              </span>
              <span class="act-row__control">
                <input class="act-field" type="number" min="0" required
                  aria-describedby="progression-help-max-level"
                  [value]="progressionDraft().max_level"
                  (input)="updateProgressionNumber('max_level', $event)" />
              </span>
            </label>
            <label class="act-row">
              <span class="act-row__text">
                <span class="act-row__title">
                  {{ t('admin.progression.baseXp') }}
                  <span class="act-required" aria-hidden="true">*</span>
                </span>
                <span id="progression-help-xp-base" class="act-row__hint">{{ t('admin.progression.helpXpBase') }}</span>
              </span>
              <span class="act-row__control">
                <input class="act-field" type="number" min="1" required
                  aria-describedby="progression-help-xp-base"
                  [value]="progressionDraft().xp_base"
                  (input)="updateProgressionNumber('xp_base', $event)" />
                <span class="act-unit">{{ t('admin.progression.xpUnit') }}</span>
              </span>
            </label>
            <label class="act-row">
              <span class="act-row__text">
                <span class="act-row__title">
                  {{ t('admin.progression.growth') }}
                  <span class="act-required" aria-hidden="true">*</span>
                </span>
                <span id="progression-help-xp-exponent" class="act-row__hint">{{ t('admin.progression.helpXpExponent') }}</span>
              </span>
              <span class="act-row__control">
                <input class="act-field" type="number" min="1" step="0.1" required
                  aria-describedby="progression-help-xp-exponent"
                  [value]="progressionDraft().xp_exponent"
                  (input)="updateProgressionNumber('xp_exponent', $event)" />
              </span>
            </label>
          </section>

          <section class="act-panel" aria-labelledby="progression-messages-title">
            <div class="act-panel__head">
              <div>
                <h2 id="progression-messages-title" class="act-panel__title">{{ t('admin.progression.messageLimits') }}</h2>
                <p class="act-panel__hint">{{ t('admin.progression.messageLimitsHint') }}</p>
              </div>
            </div>
            <label class="act-row">
              <span class="act-row__text">
                <span class="act-row__title">
                  {{ t('admin.progression.cooldown') }}
                  <span class="act-required" aria-hidden="true">*</span>
                </span>
                <span id="progression-help-cooldown" class="act-row__hint">{{ t('admin.progression.helpCooldown') }}</span>
              </span>
              <span class="act-row__control">
                <input class="act-field" type="number" min="0" required
                  aria-describedby="progression-help-cooldown"
                  [value]="progressionDraft().message_cooldown_secs"
                  (input)="updateProgressionNumber('message_cooldown_secs', $event)" />
              </span>
            </label>
            <label class="act-row">
              <span class="act-row__text">
                <span class="act-row__title">
                  {{ t('admin.progression.minChars') }}
                  <span class="act-required" aria-hidden="true">*</span>
                </span>
                <span id="progression-help-min-chars" class="act-row__hint">{{ t('admin.progression.helpMinChars') }}</span>
              </span>
              <span class="act-row__control">
                <input class="act-field" type="number" min="0" required
                  aria-describedby="progression-help-min-chars"
                  [value]="progressionDraft().message_min_chars"
                  (input)="updateProgressionNumber('message_min_chars', $event)" />
              </span>
            </label>
          </section>

          <section class="act-panel" aria-labelledby="progression-moderation-title">
            <div class="act-panel__head">
              <div>
                <h2 id="progression-moderation-title" class="act-panel__title">{{ t('admin.progression.moderation') }}</h2>
                <p class="act-panel__hint">{{ t('admin.progression.moderationHint') }}</p>
              </div>
            </div>
            <label class="act-row">
              <span class="act-row__text">
                <span class="act-row__title">
                  {{ t('admin.progression.warnThreshold') }}
                  <span class="act-required" aria-hidden="true">*</span>
                </span>
                <span id="progression-help-warn-threshold" class="act-row__hint">{{ t('admin.progression.helpWarnThreshold') }}</span>
              </span>
              <span class="act-row__control">
                <input class="act-field" type="number" min="1" required
                  aria-describedby="progression-help-warn-threshold"
                  [value]="progressionDraft().warn_threshold"
                  (input)="updateProgressionNumber('warn_threshold', $event)" />
              </span>
            </label>
            <div class="act-row">
              <div class="act-row__text">
                <p id="progression-vod-forum-label" class="act-row__title">{{ t('admin.progression.vodForum') }}</p>
                <p class="act-row__hint">{{ t('admin.progression.helpVodForum') }}</p>
              </div>
              <div class="act-row__control">
                <app-searchable-select
                  class="act-field--wide block"
                  [options]="forumChannelOptions()"
                  [value]="progressionDraft().vod_forum_channel_id"
                  [emptyLabel]="t('admin.discord.placeholder')"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('picker.empty')"
                  [ariaLabel]="t('admin.progression.vodForum')"
                  (valueChange)="setVodForumChannel($event)"
                />
              </div>
            </div>
            <div class="act-row">
              <div class="act-row__text">
                <p class="act-row__title">{{ t('admin.progression.achievementsChannel') }}</p>
                <p class="act-row__hint">{{ t('admin.progression.helpAchievementsChannel') }}</p>
                @if (achievementsChannelInvalid()) {
                  <p class="act-row__hint" role="alert" style="color: var(--color-error)">
                    {{ t('admin.progression.snowflakeInvalid') }}
                  </p>
                }
              </div>
              <div class="act-row__control">
                <app-searchable-select
                  class="act-field--wide block"
                  [options]="achievementChannelOptions()"
                  [value]="progressionDraft().discord_achievements_channel_id"
                  [emptyLabel]="t('admin.discord.placeholder')"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('picker.empty')"
                  [ariaLabel]="t('admin.progression.achievementsChannel')"
                  (valueChange)="setAchievementsChannel($event)"
                />
              </div>
            </div>
          </section>
        </form>

        <section class="act-panel" aria-labelledby="progression-ranks-title">
          <form class="act-panel__body" (submit)="saveGuildRanks($event)">
            <div class="act-panel__head">
              <div>
                <h2 id="progression-ranks-title" class="act-panel__title">{{ t('admin.progression.ranksTitle') }}</h2>
                <p class="act-panel__hint">{{ t('admin.progression.ranksHint') }}</p>
              </div>
              <button type="button" class="btn btn--ghost btn--sm"
                [disabled]="guildRanks().length >= maxGuildRanks"
                (click)="openRankDialog(null)">
                <app-icon name="plus" size="1rem" />
                {{ t('admin.progression.rankAdd') }}
              </button>
            </div>
            <app-data-table
              [columns]="rankColumns"
              [rows]="rankRows()"
              [trackBy]="trackRank"
              [ariaLabel]="t('admin.progression.ranksTitle')"
              [hideSearch]="true"
              [hidePageSize]="true"
              [pageSize]="20"
              [syncUrl]="false"
              mobileLayout="stack"
              emptyIcon="sparkles"
            >
              <ng-template dataTableCell="xp" let-row>
                <span class="num">{{ formatInt(row.xp) }}</span>
              </ng-template>
              <ng-template dataTableCell="role" let-row>
                {{ roleLabel(row.rank.discord_role_id ?? null) }}
              </ng-template>
              <ng-template dataTableCell="actions" let-row>
                <div class="flex justify-end">
                  <button type="button" class="btn btn--ghost btn--sm"
                    [attr.aria-label]="t('admin.progression.editNamed', { name: row.rank.name })"
                    (click)="openRankDialog(row.index)">
                    <app-icon name="edit" size="1rem" />
                    {{ t('common.edit') }}
                  </button>
                </div>
              </ng-template>
            </app-data-table>
            @if (rankError(); as error) {
              <p id="rank-list-error" class="hint mt-3" role="alert" style="color: var(--color-error)">
                {{ t(error, { max: savedMaxLevel() }) }}
              </p>
            }
            <div class="mt-4 flex flex-wrap items-center justify-end gap-3">
              <button type="submit" class="btn btn--soft"
                [disabled]="rankSaving() || rankError() !== null"
                [attr.aria-describedby]="rankError() ? 'rank-list-error' : null">
                {{ t('admin.progression.rankSave') }}
              </button>
            </div>
          </form>
        </section>

        <section class="act-panel" aria-labelledby="progression-exempt-title">
          <form class="act-panel__body" (submit)="saveExemptions($event)">
            <div class="act-panel__head">
              <div>
                <h2 id="progression-exempt-title" class="act-panel__title">{{ t('admin.progression.exemptTitle') }}</h2>
                <p class="act-panel__hint">{{ t('admin.progression.exemptHint') }}</p>
              </div>
            </div>
            <div class="act-row">
              <div class="act-row__text">
                <p class="act-row__title">{{ t('admin.progression.exemptRoles') }}</p>
                <p class="act-row__hint">{{ t('admin.progression.exemptRolesHint') }}</p>
              </div>
              <div class="act-row__control">
                <app-searchable-select
                  class="act-field--wide block"
                  [multiple]="true"
                  [options]="exemptRoleOptions()"
                  [values]="exemptRoleIds()"
                  [emptyLabel]="t('admin.progression.exemptNoRoles')"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('picker.empty')"
                  [ariaLabel]="t('admin.progression.exemptRoles')"
                  (valuesChange)="exemptRoleIds.set($event)"
                />
              </div>
            </div>
            <div class="act-row">
              <div class="act-row__text">
                <p class="act-row__title">{{ t('admin.progression.exemptMembers') }}</p>
                <p class="act-row__hint">{{ t('admin.progression.exemptMembersHint') }}</p>
              </div>
              <div class="act-row__control">
                <app-searchable-select
                  class="act-field--wide block"
                  [remote]="true"
                  [options]="exemptMemberResults()"
                  value=""
                  [emptyLabel]="t('admin.progression.exemptAddMember')"
                  [searchPlaceholder]="t('admin.buffs.field.searchMembers')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('admin.buffs.field.typeToSearch')"
                  [ariaLabel]="t('admin.progression.exemptAddMember')"
                  (valueChange)="addExemptMember($event)"
                  (searchChange)="searchExemptMembers($event)"
                />
              </div>
            </div>
            @if (exemptUsers().length > 0) {
              <ul class="exempt-list" [attr.aria-label]="t('admin.progression.exemptMembers')">
                @for (user of exemptUsers(); track user.user_id) {
                  <li class="chip chip--neutral exempt-chip">
                    {{ user.display_name }}
                    <button type="button" class="exempt-chip__remove"
                      [attr.aria-label]="t('admin.progression.exemptRemove', { name: user.display_name })"
                      (click)="removeExemptMember(user.user_id)">
                      <app-icon name="close" size="0.75rem" />
                    </button>
                  </li>
                }
              </ul>
            } @else {
              <p class="hint">{{ t('admin.progression.exemptNoMembers') }}</p>
            }
            <div class="mt-4 flex flex-wrap items-center justify-end gap-3">
              <button type="submit" class="btn btn--soft" [disabled]="exemptSaving()">
                {{ t('admin.progression.exemptSave') }}
              </button>
            </div>
          </form>
        </section>

        <app-admin-progression-forecast
          [curve]="forecastCurve()"
          [rates]="forecastRates()"
          [ranks]="forecastRankList()"
          [seasons]="progressionSeasons()"
          (applyBase)="applySuggestedBase($event)"
        />

        <app-admin-progression-rewards
          [seasons]="progressionSeasons()"
          [seasonId]="passSeasonId()"
          [maxLevel]="savedMaxLevel()"
          [discordRoles]="discordRoles()"
          (seasonIdChange)="passSeasonId.set($event)"
          (changed)="refreshDeliveries()"
        />

        <app-admin-progression-season-rewards
          [seasons]="progressionSeasons()"
          [seasonId]="passSeasonId()"
          [discordRoles]="discordRoles()"
        />

        @if (canDeliver()) {
          <app-admin-progression-deliveries
            [seasonId]="passSeasonId()"
            [discordRoles]="discordRoles()"
          />
        }
      </div>

      @if (rankDialog(); as dialog) {
        <app-dialog
          [title]="t(dialog.index === null ? 'admin.progression.rankAdd' : 'admin.progression.rankEditTitle')"
          (closed)="closeRankDialog()"
        >
          <form id="rank-dialog-form" class="grid gap-4" (submit)="saveRankDialog($event)">
            <p class="text-xs" style="color: var(--color-text-secondary)">
              {{ t('validation.requiredLegend') }}
            </p>
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.progression.rankName') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input class="input" type="text" maxlength="40" required [value]="dialog.name"
                (input)="updateRankDialog('name', $event)" />
            </label>
            <div class="grid content-start gap-1.5">
              <label class="grid gap-1.5">
                <span class="label">
                  {{ t('admin.progression.rankMinLevel') }}
                  <span style="color: var(--color-error)" aria-hidden="true">*</span>
                </span>
                <input class="input mono" type="number" step="1" required
                  [min]="rankDialogBounds().min"
                  [max]="rankDialogBounds().max"
                  [readonly]="dialog.index === 0"
                  aria-describedby="rank-dialog-level-hint"
                  [value]="dialog.min_level"
                  (input)="updateRankDialog('min_level', $event)" />
              </label>
              <p id="rank-dialog-level-hint" class="hint">
                @if (dialog.index === 0) {
                  {{ t('admin.progression.rankFloorHint') }}
                } @else {
                  {{ t('admin.progression.rankLevelRange', rankDialogBounds()) }}
                }
                {{ t('admin.progression.rankXpAtLevel', { xp: formatInt(rankDialogXp()) }) }}
              </p>
            </div>
            <div class="grid gap-1.5">
              <label class="label" for="rank-dialog-role">{{ t('admin.progression.rankDiscordRole') }}</label>
              <app-select
                inputId="rank-dialog-role"
                [options]="rankRoleOptions()"
                [value]="dialog.discord_role_id"
                (valueChange)="updateRankDialogRole($event)"
              />
            </div>
          </form>
          <div dialogFooter class="flex w-full flex-wrap items-center justify-between gap-2">
            @if (dialog.index !== null && dialog.index > 0) {
              <button type="button" class="btn btn--danger" (click)="removeRankFromDialog()">
                {{ t('admin.progression.rankRemove', { name: dialog.name }) }}
              </button>
            } @else {
              <span></span>
            }
            <div class="flex gap-2">
              <button type="button" class="btn btn--ghost" (click)="closeRankDialog()">
                {{ t('common.cancel') }}
              </button>
              <button type="submit" form="rank-dialog-form" class="btn btn--primary">
                {{ t('common.save') }}
              </button>
            </div>
          </div>
        </app-dialog>
      }

      @if (seasonDialog(); as dialog) {
        <app-dialog
          [title]="t(dialog.id === null ? 'admin.progression.createSeason' : 'admin.progression.seasonEditTitle')"
          (closed)="closeSeasonDialog()"
        >
          <form id="season-dialog-form" class="grid gap-4" (submit)="saveSeasonDialog($event)">
            <p class="text-xs" style="color: var(--color-text-secondary)">
              {{ t('validation.requiredLegend') }}
            </p>
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.progression.seasonName') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input class="input" type="text" [value]="dialog.name" required
                (input)="updateSeasonDialog('name', $event)" />
            </label>
            <div class="grid gap-1.5">
              <label class="label" for="season-dialog-starts">
                {{ t('admin.progression.startsAt') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </label>
              <app-datetime-input
                inputId="season-dialog-starts"
                [required]="true"
                [value]="dialog.starts_at"
                (valueChange)="updateSeasonDialog('starts_at', $event)"
              />
            </div>
            <div class="grid gap-1.5">
              <label class="label" for="season-dialog-ends">
                {{ t('admin.progression.endsAt') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </label>
              <app-datetime-input
                inputId="season-dialog-ends"
                [required]="true"
                [value]="dialog.ends_at"
                (valueChange)="updateSeasonDialog('ends_at', $event)"
              />
            </div>
            @if (dialog.id === null) {
              <app-checkbox
                inputId="season-dialog-activate"
                [label]="t('admin.progression.activateOnCreate')"
                [checked]="dialog.activate"
                (checkedChange)="toggleSeasonDialogActivate($event)"
              />
            }
          </form>
          <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
            <button type="button" class="btn btn--ghost" (click)="closeSeasonDialog()">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" form="season-dialog-form" class="btn btn--primary">
              {{ t(dialog.id === null ? 'admin.progression.createSeason' : 'common.save') }}
            </button>
          </div>
        </app-dialog>
      }

      @if (seasonReset(); as reset) {
        <app-dialog
          [title]="t('admin.progression.seasonResetTitle', { name: reset.season.name })"
          tone="danger"
          (closed)="closeSeasonReset()"
        >
          <form id="season-reset-form" class="grid gap-4" (submit)="confirmSeasonReset($event)">
            <p>{{ t('admin.progression.seasonResetIntro') }}</p>
            <div class="grid gap-1.5">
              <p class="label">{{ t('admin.progression.seasonResetWipes') }}</p>
              <ul class="reset-list">
                <li>{{ t('admin.progression.seasonResetWipeXp') }}</li>
                <li>{{ t('admin.progression.seasonResetWipeClaims') }}</li>
                <li>{{ t('admin.progression.seasonResetWipeAchievements') }}</li>
                <li>{{ t('admin.progression.seasonResetWipeBuffs') }}</li>
              </ul>
            </div>
            <div class="grid gap-1.5">
              <p class="label">{{ t('admin.progression.seasonResetKeeps') }}</p>
              <ul class="reset-list">
                <li>{{ t('admin.progression.seasonResetKeepRewards') }}</li>
                <li>{{ t('admin.progression.seasonResetKeepSilver') }}</li>
              </ul>
            </div>
            @if (reset.running) {
              <p class="reset-note">{{ t('admin.progression.seasonResetRestart') }}</p>
            }
            <label class="grid gap-1.5">
              <span class="label">{{ t('admin.progression.seasonResetConfirmLabel', { name: reset.season.name }) }}</span>
              <input class="input" type="text" autocomplete="off" spellcheck="false" required
                [value]="reset.typed" (input)="updateSeasonResetTyped($event)" />
            </label>
          </form>
          <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
            <button type="button" class="btn btn--ghost" (click)="closeSeasonReset()">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" form="season-reset-form" class="btn btn--danger"
              [disabled]="!seasonResetMatches() || seasonResetting()">
              {{ t('admin.progression.seasonResetConfirm') }}
            </button>
          </div>
        </app-dialog>
      }
    } @else {
      <app-error-state
        [message]="t('common.error')"
        [retryLabel]="t('common.retry')"
        (retry)="loadProgression()"
      />
    }
  `,
})
export class AdminProgression {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  private readonly dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  private readonly deliveries = viewChild(AdminProgressionDeliveries);

  protected readonly maxGuildRanks = MAX_GUILD_RANKS;
  protected readonly actionRows = ACTION_ROWS;
  protected readonly progressionLoading = signal(true);
  protected readonly progressionSaving = signal(false);
  protected readonly progressionSettings = signal<ProgressionSettings | null>(null);
  protected readonly progressionDraft = signal<ProgressionDraft>({ ...EMPTY_PROGRESSION_DRAFT });
  protected readonly progressionSeasons = signal<ProgressionSeasonView[]>([]);
  protected readonly discordChannels = signal<DiscordChannelView[]>([]);
  protected readonly discordRoles = signal<DiscordRoleView[]>([]);
  protected readonly guildRanks = signal<GuildRank[]>([]);
  protected readonly rankSaving = signal(false);
  protected readonly rankDialog = signal<RankDialog | null>(null);
  protected readonly seasonDialog = signal<SeasonDialog | null>(null);
  protected readonly seasonReset = signal<SeasonResetDialog | null>(null);
  protected readonly seasonResetting = signal(false);
  /** Resetting a season takes the same grant as editing or activating it. */
  protected readonly canResetSeason = computed(() =>
    this.auth.hasPermission('progression.settings.edit'),
  );
  /** The confirm button unlocks once the typed text is the season's name. */
  protected readonly seasonResetMatches = computed(() => {
    const reset = this.seasonReset();
    return !!reset && reset.typed.trim() === reset.season.name.trim();
  });
  /** Discord role choices for the rank dialog; a mapped role that no longer exists stays listed. */
  protected readonly rankRoleOptions = computed<SelectOption[]>(() => {
    const current = this.rankDialog()?.discord_role_id ?? '';
    const options: SelectOption[] = [
      { value: '', label: this.t('admin.progression.rankUnmapped') },
      ...this.discordRoles().map((role) => ({ value: role.id, label: `${role.name} (${role.id})` })),
    ];
    if (current && !this.hasDiscordRole(current)) {
      options.push({ value: current, label: `${current} (${this.t('admin.progression.rankUnavailable')})` });
    }
    return options;
  });
  /** Season whose Guild Pass rewards and delivery queue are shown. */
  protected readonly passSeasonId = signal<number | null>(null);
  protected readonly canDeliver = computed(() => this.auth.hasPermission('progression.rewards.deliver'));

  /** The backend validates rank and reward levels against the saved cap, not the draft (`0` = none). */
  protected readonly savedMaxLevel = computed(() => this.progressionSettings()?.max_level ?? 50);
  /** Highest level a rank or reward may sit on under the saved cap. */
  private readonly savedCap = computed(() => levelCap(this.savedMaxLevel()));

  /** Gestionale roles and members left out of the Guild Pass, edited before saving. */
  protected readonly exemptRoleIds = signal<string[]>([]);
  protected readonly exemptUsers = signal<PassExemptUserView[]>([]);
  protected readonly exemptSaving = signal(false);
  protected readonly exemptMemberResults = signal<SearchableSelectOption[]>([]);
  private exemptSearchRequest = 0;

  /** Every role, plus any saved id whose role was deleted since, so it can be removed. */
  protected readonly exemptRoleOptions = computed<SearchableSelectOption[]>(() => {
    const roles = this.progressionSettings()?.pass_role_options ?? [];
    const options = roles.map((role) => ({ id: role.role_id, label: role.name }));
    for (const id of this.exemptRoleIds()) {
      if (!options.some((option) => option.id === id)) {
        options.push({ id, label: `${id} (${this.t('admin.progression.rankUnavailable')})` });
      }
    }
    return options;
  });

  /** The live season first, then upcoming seasons (soonest first), then the rest (newest first). */
  protected readonly seasonRows = computed<SeasonRow[]>(() => {
    const now = Date.now();
    const rows = this.progressionSeasons().map((season): SeasonRow => {
      const start = new Date(season.starts_at).getTime();
      const end = new Date(season.ends_at).getTime();
      const state: SeasonState = season.is_active
        ? 'live'
        : start > now
          ? 'upcoming'
          : end < now
            ? 'ended'
            : 'inactive';
      return { season, state };
    });
    const order: Record<SeasonState, number> = { live: 0, upcoming: 1, inactive: 2, ended: 3 };
    return rows.sort((a, b) => {
      const byState = order[a.state] - order[b.state];
      if (byState !== 0) {
        return byState;
      }
      const diff = new Date(a.season.starts_at).getTime() - new Date(b.season.starts_at).getTime();
      return a.state === 'upcoming' ? diff : -diff;
    });
  });

  protected readonly rankRows = computed<RankRow[]>(() => {
    const draft = this.progressionDraft();
    return this.guildRanks().map((rank, index) => {
      const level = rankLevel(rank);
      return { rank, index, level, xp: threshold(level, draft.xp_base, draft.xp_exponent) };
    });
  });

  /** XP needed for each level under the draft curve; rank start levels are highlighted. */
  protected readonly curveBars = computed<CurveBar[]>(() => {
    const draft = this.progressionDraft();
    // Without a last level, preview the first 50 levels.
    const drawn = Math.trunc(draft.max_level) > 0 ? Math.trunc(draft.max_level) : UNLIMITED_PREVIEW_LEVELS;
    const maxLevel = Math.max(1, Math.min(drawn, 1000));
    const step = Math.max(1, Math.ceil(maxLevel / MAX_CURVE_BARS));
    const rankLevels = new Set(this.guildRanks().map(rankLevel));
    const levels: number[] = [];
    for (let level = 1; level <= maxLevel; level += step) {
      levels.push(level);
    }
    if (levels.at(-1) !== maxLevel) {
      levels.push(maxLevel);
    }
    const xps = levels.map((level) => threshold(level, draft.xp_base, draft.xp_exponent));
    const top = Math.max(1, ...xps);
    return levels.map((level, i) => ({
      level,
      xp: xps[i],
      height: (xps[i] / top) * 100,
      rank: step === 1
        ? rankLevels.has(level)
        : [...rankLevels].some((rank) => rank >= level && rank < level + step),
    }));
  });

  protected readonly curveLabel = computed(() => {
    const bars = this.curveBars();
    const last = bars.at(-1);
    return this.t('admin.progression.curveChartLabel', {
      max: last?.level ?? 1,
      xp: this.formatInt(last?.xp ?? 0),
    });
  });

  /** First problem with the rank list, or null when it can be saved. */
  protected readonly rankError = computed<TranslationKey | null>(() => {
    const levels = this.guildRanks().map(rankLevel);
    if (levels.length === 0 || levels[0] !== 1) {
      return 'admin.progression.rankErrorFirst';
    }
    if (levels.some((level, i) => i > 0 && level <= levels[i - 1])) {
      return 'admin.progression.rankErrorOrder';
    }
    if (levels.some((level) => level > this.savedCap())) {
      return 'admin.progression.rankErrorMax';
    }
    return null;
  });

  /** Allowed level range for the rank in the dialog: above the previous rank, below the next. */
  protected readonly rankDialogBounds = computed<{ min: number; max: number }>(() => {
    const dialog = this.rankDialog();
    const ranks = this.guildRanks();
    if (!dialog || dialog.index === 0) {
      return { min: 1, max: 1 };
    }
    const index = dialog.index ?? ranks.length;
    const previous = ranks[index - 1];
    const next = dialog.index === null ? undefined : ranks[index + 1];
    return {
      min: previous ? rankLevel(previous) + 1 : 1,
      max: next ? rankLevel(next) - 1 : this.savedCap(),
    };
  });

  protected readonly rankDialogXp = computed(() => {
    const draft = this.progressionDraft();
    return threshold(this.rankDialog()?.min_level ?? 1, draft.xp_base, draft.xp_exponent);
  });

  protected readonly forecastCurve = computed<ForecastCurve>(() => {
    const draft = this.progressionDraft();
    return { base: draft.xp_base, exponent: draft.xp_exponent, maxLevel: levelCap(draft.max_level) };
  });

  protected readonly forecastRates = computed<ForecastRates>(() => {
    const draft = this.progressionDraft();
    return {
      message: draft.xp_message,
      event_create: draft.xp_event_create,
      fight_attendance: draft.xp_fight_attendance,
      event_complete: draft.xp_event_complete,
      vod: draft.xp_vod,
    };
  });

  protected readonly forecastRankList = computed<ForecastRank[]>(() =>
    this.guildRanks().map((rank) => ({ name: rank.name, min_level: rankLevel(rank) })),
  );

  protected readonly achievementsChannelInvalid = computed(() => {
    const value = this.progressionDraft().discord_achievements_channel_id.trim();
    return value !== '' && !isSnowflake(value);
  });

  protected readonly rankColumns: readonly DataTableColumn<RankRow>[] = [
    { key: 'name', label: 'admin.progression.rankName', accessor: (row) => row.rank.name },
    { key: 'min_level', label: 'admin.progression.rankMinLevel', align: 'right', accessor: (row) => row.level },
    { key: 'xp', label: 'admin.progression.rankMinXp', align: 'right', accessor: (row) => row.xp },
    { key: 'role', label: 'admin.progression.rankDiscordRole' },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ];

  protected readonly trackRank = (row: RankRow) => row.index;

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.loadProgression();
  }

  protected async loadProgression(): Promise<void> {
    this.progressionLoading.set(true);
    try {
      const [settings, seasons] = await Promise.all([
        firstValueFrom(this.api.get<ProgressionSettings>('api/progression/settings')),
        firstValueFrom(this.api.get<ProgressionSeasonView[]>('api/progression/seasons')),
      ]);
      this.progressionSettings.set(settings);
      this.progressionDraft.set(toProgressionDraft(settings));
      this.guildRanks.set(settings.guild_ranks);
      this.exemptRoleIds.set([...(settings.pass_exempt_role_ids ?? [])]);
      this.exemptUsers.set([...(settings.pass_exempt_users ?? [])]);
      this.progressionSeasons.set(seasons);
      const passSeason = this.passSeasonId();
      if (passSeason === null || !seasons.some((season) => season.id === passSeason)) {
        this.passSeasonId.set(seasons.find((season) => season.is_active)?.id ?? seasons[0]?.id ?? null);
      }
      void this.loadDiscordChannels();
      void this.loadDiscordRoles();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.progressionLoading.set(false);
    }
  }

  protected updateProgressionNumber(field: DraftNumberField, event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.progressionDraft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected seasonLabel(state: SeasonState): TranslationKey {
    return SEASON_STATE_LABELS[state];
  }

  protected seasonTone(state: SeasonState): string {
    return `act-tag ${SEASON_STATE_TONES[state]}`;
  }

  protected forumChannelOptions() {
    return channelSelectOptions(
      this.discordChannels(),
      ['forum'],
      this.progressionDraft().vod_forum_channel_id,
    );
  }

  protected setVodForumChannel(channelId: string): void {
    this.progressionDraft.update((draft) => ({ ...draft, vod_forum_channel_id: channelId }));
  }

  protected achievementChannelOptions() {
    return channelSelectOptions(
      this.discordChannels(),
      ['text'],
      this.progressionDraft().discord_achievements_channel_id,
    );
  }

  protected setAchievementsChannel(channelId: string): void {
    this.progressionDraft.update((draft) => ({ ...draft, discord_achievements_channel_id: channelId }));
  }

  /** Puts the forecast's suggested base into the draft; the admin still saves it. */
  protected applySuggestedBase(base: number): void {
    this.progressionDraft.update((draft) => ({ ...draft, xp_base: base }));
    this.toasts.info(this.t('admin.progression.forecastApplied', { base }));
  }

  protected refreshDeliveries(): void {
    void this.deliveries()?.load();
  }

  protected formatInt(value: number): string {
    return this.numberFormat.format(value);
  }

  private async loadDiscordChannels(): Promise<void> {
    try {
      const channels = await firstValueFrom(
        this.api.get<DiscordChannelView[]>('api/admin/discord/channels'),
      );
      this.discordChannels.set(channels);
    } catch {
      // The VOD picker stays empty until Discord listing is available.
    }
  }

  private async loadDiscordRoles(): Promise<void> {
    try {
      this.discordRoles.set(await firstValueFrom(
        this.api.get<DiscordRoleView[]>('api/admin/discord/roles'),
      ));
    } catch {
      // Existing mappings remain visible as unavailable options.
    }
  }

  protected hasDiscordRole(roleId: string): boolean {
    return this.discordRoles().some((role) => role.id === roleId);
  }

  protected roleLabel(roleId: string | null): string {
    if (!roleId) {
      return this.t('admin.progression.rankUnmapped');
    }
    const role = this.discordRoles().find((row) => row.id === roleId);
    return role
      ? role.name
      : `${roleId} (${this.t('admin.progression.rankUnavailable')})`;
  }

  protected openRankDialog(index: number | null): void {
    if (index === null) {
      const ranks = this.guildRanks();
      if (ranks.length >= MAX_GUILD_RANKS) {
        return;
      }
      const last = ranks.at(-1);
      this.rankDialog.set({
        index: null,
        name: this.t('admin.progression.rankNewName'),
        min_level: last ? rankLevel(last) + 1 : 1,
        discord_role_id: '',
      });
      return;
    }
    const rank = this.guildRanks()[index];
    if (!rank) {
      return;
    }
    this.rankDialog.set({
      index,
      name: rank.name,
      min_level: index === 0 ? 1 : rankLevel(rank),
      discord_role_id: rank.discord_role_id ?? '',
    });
  }

  protected closeRankDialog(): void {
    this.rankDialog.set(null);
  }

  protected updateRankDialog(field: 'name' | 'min_level', event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = field === 'name' ? input.value : Number(input.value);
    this.rankDialog.update((dialog) => (dialog ? { ...dialog, [field]: value } : dialog));
  }

  protected updateRankDialogRole(roleId: string): void {
    this.rankDialog.update((dialog) => (dialog ? { ...dialog, discord_role_id: roleId } : dialog));
  }

  protected saveRankDialog(submit: SubmitEvent): void {
    submit.preventDefault();
    const dialog = this.rankDialog();
    if (!dialog) {
      return;
    }
    const rank: GuildRank = {
      name: dialog.name.trim(),
      min_level: dialog.index === 0 ? 1 : Math.trunc(dialog.min_level),
      discord_role_id: dialog.discord_role_id || null,
    };
    this.guildRanks.update((ranks) => dialog.index === null
      ? [...ranks, rank]
      : ranks.map((row, i) => (i === dialog.index ? rank : row)));
    this.rankDialog.set(null);
  }

  protected removeRankFromDialog(): void {
    const index = this.rankDialog()?.index ?? null;
    if (index === null || index === 0) {
      return;
    }
    this.guildRanks.update((ranks) => ranks.filter((_, i) => i !== index));
    this.rankDialog.set(null);
  }

  protected async saveGuildRanks(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    if (this.rankError() !== null) {
      return;
    }
    this.rankSaving.set(true);
    try {
      // Ranks are anchored to levels; the backend derives `min_xp` from the curve.
      const body: ProgressionSettingsUpdate = {
        guild_ranks: this.guildRanks().map((rank) => ({
          name: rank.name,
          min_level: rankLevel(rank),
          discord_role_id: rank.discord_role_id ?? null,
        })),
      };
      const updated = await firstValueFrom(
        this.api.put<ProgressionSettings>('api/progression/settings', body),
      );
      this.guildRanks.set(updated.guild_ranks);
      this.progressionSettings.set(updated);
      this.toasts.success(this.t('admin.progression.saved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.rankSaving.set(false);
    }
  }

  protected async searchExemptMembers(query: string): Promise<void> {
    const request = ++this.exemptSearchRequest;
    const term = query.trim();
    if (!term) {
      this.exemptMemberResults.set([]);
      return;
    }
    try {
      const page = await firstValueFrom(
        this.api.get<PaginatedData<UserProfile>>('api/users', { username: term, limit: 25 }),
      );
      if (request === this.exemptSearchRequest) {
        const taken = new Set(this.exemptUsers().map((user) => user.user_id));
        this.exemptMemberResults.set(
          page.items
            .filter((member) => !taken.has(member.id))
            .map((member) => ({ id: String(member.id), label: member.username })),
        );
      }
    } catch {
      if (request === this.exemptSearchRequest) {
        this.exemptMemberResults.set([]);
      }
    }
  }

  protected addExemptMember(id: string): void {
    const userId = Number(id);
    const option = this.exemptMemberResults().find((row) => row.id === id);
    if (!option || !Number.isFinite(userId) || this.exemptUsers().some((user) => user.user_id === userId)) {
      return;
    }
    this.exemptUsers.update((users) => [...users, { user_id: userId, display_name: option.label }]);
    this.exemptMemberResults.update((rows) => rows.filter((row) => row.id !== id));
  }

  protected removeExemptMember(userId: number): void {
    this.exemptUsers.update((users) => users.filter((user) => user.user_id !== userId));
  }

  protected async saveExemptions(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    if (this.exemptSaving()) {
      return;
    }
    this.exemptSaving.set(true);
    try {
      const body: ProgressionSettingsUpdate = {
        pass_exempt_role_ids: this.exemptRoleIds(),
        pass_exempt_user_ids: this.exemptUsers().map((user) => user.user_id),
      };
      const updated = await firstValueFrom(
        this.api.put<ProgressionSettings>('api/progression/settings', body),
      );
      this.progressionSettings.set(updated);
      this.exemptRoleIds.set([...updated.pass_exempt_role_ids]);
      this.exemptUsers.set([...updated.pass_exempt_users]);
      this.toasts.success(this.t('admin.progression.exemptSaved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.exemptSaving.set(false);
    }
  }

  protected async saveProgressionSettings(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    if (this.progressionSaving() || this.achievementsChannelInvalid()) {
      return;
    }
    this.progressionSaving.set(true);
    try {
      const draft = this.progressionDraft();
      const body: ProgressionSettingsUpdate = {
        xp_base: draft.xp_base,
        xp_exponent: draft.xp_exponent,
        max_level: draft.max_level,
        xp_message: draft.xp_message,
        xp_event_create: draft.xp_event_create,
        xp_fight_attendance: draft.xp_fight_attendance,
        xp_event_complete: draft.xp_event_complete,
        xp_vod: draft.xp_vod,
        message_cooldown_secs: draft.message_cooldown_secs,
        message_min_chars: draft.message_min_chars,
        warn_threshold: draft.warn_threshold,
        vod_forum_channel_id: draft.vod_forum_channel_id.trim(),
        discord_achievements_channel_id: draft.discord_achievements_channel_id.trim(),
      };
      const updated = await firstValueFrom(
        this.api.put<ProgressionSettings>('api/progression/settings', body),
      );
      this.progressionSettings.set(updated);
      this.progressionDraft.set(toProgressionDraft(updated));
      this.toasts.success(this.t('admin.progression.saved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.progressionSaving.set(false);
    }
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : this.dateFormat.format(date);
  }

  protected openSeasonDialog(season: ProgressionSeasonView | null): void {
    this.seasonDialog.set(season
      ? {
          id: season.id,
          name: season.name,
          starts_at: toLocalInput(season.starts_at),
          ends_at: toLocalInput(season.ends_at),
          activate: false,
        }
      : { id: null, name: '', starts_at: '', ends_at: '', activate: true });
  }

  protected closeSeasonDialog(): void {
    this.seasonDialog.set(null);
  }

  protected updateSeasonDialog(field: 'name' | 'starts_at' | 'ends_at', eventOrValue: Event | string): void {
    const value =
      typeof eventOrValue === 'string' ? eventOrValue : (eventOrValue.target as HTMLInputElement).value;
    this.seasonDialog.update((dialog) => (dialog ? { ...dialog, [field]: value } : dialog));
  }

  protected toggleSeasonDialogActivate(checked: boolean): void {
    this.seasonDialog.update((dialog) => (dialog ? { ...dialog, activate: checked } : dialog));
  }

  protected async saveSeasonDialog(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const dialog = this.seasonDialog();
    if (!dialog) {
      return;
    }
    try {
      const body = {
        name: dialog.name.trim(),
        starts_at: fromLocalInput(dialog.starts_at),
        ends_at: fromLocalInput(dialog.ends_at),
      };
      if (dialog.id === null) {
        await firstValueFrom(
          this.api.post<ProgressionSeasonView>('api/progression/seasons', {
            ...body,
            activate: dialog.activate,
          }),
        );
        this.seasonDialog.set(null);
        await this.loadProgression();
        this.toasts.success(this.t('admin.progression.seasonCreated'));
        return;
      }
      const updated = await firstValueFrom(
        this.api.put<ProgressionSeasonView>(`api/progression/seasons/${dialog.id}`, body),
      );
      this.progressionSeasons.update((rows) =>
        rows.map((row) => (row.id === dialog.id ? updated : row)),
      );
      this.seasonDialog.set(null);
      this.toasts.success(this.t('admin.progression.seasonSaved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected async activateSeason(id: number): Promise<void> {
    try {
      await firstValueFrom(
        this.api.put<ProgressionSeasonView>(`api/progression/seasons/${id}/activate`, {}),
      );
      await this.loadProgression();
      this.toasts.success(this.t('admin.progression.seasonActivated'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    }
  }

  protected openSeasonReset(season: ProgressionSeasonView): void {
    const now = Date.now();
    const running =
      new Date(season.starts_at).getTime() <= now && now < new Date(season.ends_at).getTime();
    this.seasonReset.set({ season, running, typed: '' });
  }

  protected closeSeasonReset(): void {
    this.seasonReset.set(null);
  }

  protected updateSeasonResetTyped(event: Event): void {
    const typed = (event.target as HTMLInputElement).value;
    this.seasonReset.update((reset) => (reset ? { ...reset, typed } : reset));
  }

  /** Wipes what members earned in the season, then reloads the seasons (a running one restarts). */
  protected async confirmSeasonReset(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const reset = this.seasonReset();
    if (!reset || !this.seasonResetMatches() || this.seasonResetting()) {
      return;
    }
    this.seasonResetting.set(true);
    try {
      const result = await firstValueFrom(
        this.api.post<SeasonResetView>(`api/progression/seasons/${reset.season.id}/reset`, {}),
      );
      this.seasonReset.set(null);
      const message = result.restarted
        ? 'admin.progression.seasonResetRestarted'
        : 'admin.progression.seasonResetDone';
      this.toasts.success(
        this.t(message, {
          name: reset.season.name,
          accounts: this.formatInt(result.accounts),
          xp: this.formatInt(result.xp_entries),
          items: this.formatInt(result.inventory_items),
        }),
      );
      await this.loadProgression();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.seasonResetting.set(false);
    }
  }
}

function toProgressionDraft(settings: ProgressionSettings): ProgressionDraft {
  return {
    xp_base: settings.xp_base,
    xp_exponent: Number(settings.xp_exponent),
    max_level: settings.max_level,
    xp_message: settings.xp_message,
    xp_event_create: settings.xp_event_create,
    xp_fight_attendance: settings.xp_fight_attendance,
    xp_event_complete: settings.xp_event_complete,
    xp_vod: settings.xp_vod,
    message_cooldown_secs: settings.message_cooldown_secs,
    message_min_chars: settings.message_min_chars,
    warn_threshold: settings.warn_threshold,
    vod_forum_channel_id: settings.vod_forum_channel_id ?? '',
    discord_achievements_channel_id: settings.discord_achievements_channel_id ?? '',
  };
}

function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string {
  return new Date(value).toISOString();
}
