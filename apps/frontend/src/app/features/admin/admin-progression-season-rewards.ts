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

import type { DiscordRoleView, ProgressionSeasonView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { DataTable } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import type { DataTableColumn } from '../../shared/components/data-table/data-table-column';
import { Dialog } from '../../shared/components/dialog/dialog';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Loading } from '../../shared/components/loading/loading';
import { Menu, type MenuItem } from '../../shared/components/menu/menu';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import { KIND_LABELS } from './admin-progression-rewards';
import {
  AUTO_APPLY_KINDS,
  type BuffDefinition,
  defaultDelivery,
  type GrantSeasonRewards,
  ITEM_REWARD_KINDS,
  isItemId,
  isSnowflake,
  normalizeItemId,
  type RewardDelivery,
  SEASON_REWARD_KINDS,
  type SeasonReward,
  type SeasonRewardUpsert,
  toDelivery,
} from './progression-admin.models';
import { RewardDeliveryField } from './reward-delivery-field';

type TierMode = 'rank' | 'level';

/** Season-end reward being edited; numbers stay strings while typed. `id` is null while adding. */
interface SeasonRewardDialog {
  id: number | null;
  mode: TierMode;
  rank_from: string;
  rank_to: string;
  min_level: string;
  title: string;
  description: string;
  kind: string;
  /** Chosen delivery; sent only for the kinds that offer the choice. */
  delivery: RewardDelivery;
  /** The officer picked the delivery, so picking a role no longer changes it. */
  deliveryTouched: boolean;
  discord_role_id: string;
  item_identifier: string;
  quantity: string;
  silver_amount: string;
  buff_definition_id: string;
  buff_duration_days: string;
}

/** Dialog fields typed as text. */
type DialogTextField = Exclude<
  keyof SeasonRewardDialog,
  'id' | 'mode' | 'kind' | 'delivery' | 'deliveryTouched'
>;

/**
 * Season-end rewards of one season: paid by final rank range or to everyone at a minimum level.
 * Officers add, edit and delete them, then grant them once the season has ended; granting is
 * idempotent, so pressing it again only reaches members who did not get theirs yet.
 */
@Component({
  selector: 'app-admin-progression-season-rewards',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [COMPACT_FEATURE_STYLES, ADMIN_ACTIVITY_STYLES],
  imports: [
    DataTable,
    DataTableCell,
    Dialog,
    ErrorState,
    Loading,
    Menu,
    RewardDeliveryField,
    Select,
    StatusChip,
  ],
  template: `
    <section class="act-panel" aria-labelledby="progression-season-rewards-title">
      <div class="act-panel__head">
        <div>
          <h2 id="progression-season-rewards-title" class="act-panel__title">
            {{ t('admin.progression.seasonRewardsTitle') }}
          </h2>
          <p class="act-panel__hint">{{ t('admin.progression.seasonRewardsHint', { season: seasonName() }) }}</p>
        </div>
        <div class="flex flex-wrap items-end gap-2">
          <button type="button" class="btn btn--ghost btn--sm"
            [disabled]="seasonId() === null || rewards().length === 0 || !seasonEnded() || saving()"
            [attr.aria-describedby]="seasonEnded() ? null : 'season-rewards-grant-hint'"
            (click)="granting.set(true)">
            {{ t('admin.progression.seasonRewardsGrant') }}
          </button>
          <button type="button" class="btn btn--soft btn--sm" [disabled]="seasonId() === null" (click)="openDialog(null)">
            {{ t('admin.progression.seasonRewardAdd') }}
          </button>
        </div>
      </div>

      <div class="act-panel__body">
        @if (seasonId() !== null && !seasonEnded()) {
          <p id="season-rewards-grant-hint" class="hint mb-3">{{ t('admin.progression.seasonRewardsGrantLater') }}</p>
        }
        @if (seasonId() === null) {
          <p class="hint">{{ t('admin.progression.rewardsNoSeason') }}</p>
        } @else if (loading()) {
          <app-loading variant="table" />
        } @else if (loadFailed()) {
          <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
        } @else {
          <app-data-table
            [columns]="columns"
            [rows]="rewards()"
            [trackBy]="trackReward"
            [ariaLabel]="t('admin.progression.seasonRewardsTitle')"
            [hideSearch]="true"
            [hidePageSize]="true"
            [pageSize]="50"
            [syncUrl]="false"
            emptyLabel="admin.progression.seasonRewardsEmpty"
            mobileLayout="stack"
            emptyIcon="trophy"
          >
            <ng-template dataTableCell="tier" let-row>
              <span class="num font-semibold">{{ tierLabel(row) }}</span>
            </ng-template>
            <ng-template dataTableCell="kind" let-row>{{ kindLabel(row.kind) }}</ng-template>
            <ng-template dataTableCell="delivery" let-row>
              @if (row.delivery === 'automatic') {
                <app-status-chip value="automatic" toneOverride="info" [label]="t('admin.progression.rewardAutomatic')" />
              } @else {
                <app-status-chip value="manual" [label]="t('admin.progression.rewardManual')" />
              }
            </ng-template>
            <ng-template dataTableCell="holders" let-row>
              <span class="num">{{ row.holder_count }}</span>
            </ng-template>
            <ng-template dataTableCell="granted" let-row>
              <span class="num">{{ row.granted_count }}</span>
            </ng-template>
            <ng-template dataTableCell="actions" let-row>
              <div class="flex justify-end">
                <app-menu
                  [items]="rowMenu()"
                  [label]="t('admin.progression.rewardActions', { name: row.title })"
                  (itemSelect)="onRowAction(row, $event)"
                />
              </div>
            </ng-template>
          </app-data-table>
        }
      </div>
    </section>

    @if (dialog(); as d) {
      <app-dialog
        [title]="t(d.id === null ? 'admin.progression.seasonRewardAdd' : 'admin.progression.seasonRewardEdit')"
        (closed)="dialog.set(null)"
      >
        <form id="season-reward-form" class="grid gap-4" (submit)="save($event)">
          <p class="text-xs" style="color: var(--color-text-secondary)">{{ t('validation.requiredLegend') }}</p>
          <div class="grid content-start gap-1.5">
            <span id="season-reward-mode-label" class="label">{{ t('admin.progression.seasonRewardTier') }}</span>
            <app-select
              [options]="modeOptions()"
              [value]="d.mode"
              ariaLabelledBy="season-reward-mode-label"
              (valueChange)="setMode($event)"
            />
          </div>
          @if (d.mode === 'rank') {
            <div class="grid gap-4 sm:grid-cols-2">
              <label class="grid gap-1.5">
                <span class="label">
                  {{ t('admin.progression.seasonRewardRankFrom') }}
                  <span style="color: var(--color-error)" aria-hidden="true">*</span>
                </span>
                <input class="input mono" type="number" min="1" step="1" required
                  [value]="d.rank_from" (input)="patch('rank_from', $event)" />
              </label>
              <label class="grid gap-1.5">
                <span class="label">{{ t('admin.progression.seasonRewardRankTo') }}</span>
                <input class="input mono" type="number" min="1" step="1"
                  aria-describedby="season-reward-rank-to-hint"
                  [value]="d.rank_to" (input)="patch('rank_to', $event)" />
                <span id="season-reward-rank-to-hint" class="hint">{{ t('admin.progression.seasonRewardRankToHint') }}</span>
              </label>
            </div>
          } @else {
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.progression.seasonRewardMinLevel') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input class="input mono" type="number" min="1" step="1" required
                aria-describedby="season-reward-level-hint"
                [value]="d.min_level" (input)="patch('min_level', $event)" />
              <span id="season-reward-level-hint" class="hint">{{ t('admin.progression.seasonRewardMinLevelHint') }}</span>
            </label>
          }
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="grid content-start gap-1.5">
              <span class="label">
                {{ t('admin.progression.rewardTitle') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input class="input" type="text" maxlength="60" required [value]="d.title" (input)="patch('title', $event)" />
            </label>
            <div class="grid content-start gap-1.5">
              <span id="season-reward-kind-label" class="label">
                {{ t('admin.progression.rewardKind') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-select
                [options]="kindOptions()"
                [value]="d.kind"
                [required]="true"
                ariaLabelledBy="season-reward-kind-label"
                (valueChange)="setKind($event)"
              />
            </div>
          </div>
          <app-reward-delivery-field
            fieldId="season-reward-delivery"
            [kind]="d.kind"
            [delivery]="d.delivery"
            [quantity]="+d.quantity || 1"
            manualHint="admin.progression.seasonRewardManualHint"
            alwaysAutomaticHint="admin.progression.seasonRewardAutoHint"
            (deliveryChange)="setDelivery($event)"
          />
          <label class="grid gap-1.5">
            <span class="label">{{ t('admin.progression.rewardDescription') }}</span>
            <textarea class="input min-h-20" maxlength="280" [value]="d.description" (input)="patch('description', $event)"></textarea>
          </label>

          @if (isItemKind(d.kind)) {
            <div class="grid gap-4 sm:grid-cols-2">
              @if (d.kind === 'item') {
                <label class="grid content-start gap-1.5">
                  <span class="label">{{ t('admin.progression.rewardItemId') }}</span>
                  <input class="input mono" type="text" maxlength="80" autocomplete="off" spellcheck="false"
                    placeholder="T8_MOUNT_ARMORED_HORSE"
                    aria-describedby="season-reward-item-hint"
                    [value]="d.item_identifier" (input)="patch('item_identifier', $event)" />
                  <span id="season-reward-item-hint" class="hint">{{ t('admin.progression.rewardItemIdHint') }}</span>
                </label>
              }
              <label class="grid content-start gap-1.5">
                <span class="label">
                  {{ t(d.kind === 'regear' ? 'admin.progression.rewardRegearCount' : 'admin.progression.rewardQuantity') }}
                </span>
                <input class="input mono" type="number" min="1" max="9999" step="1"
                  [value]="d.quantity" (input)="patch('quantity', $event)" />
              </label>
            </div>
          }
          @if (d.kind === 'discord_role') {
            <div class="grid gap-1.5">
              <label class="label" for="season-reward-role">{{ t('admin.progression.rankDiscordRole') }}</label>
              <app-select
                inputId="season-reward-role"
                [options]="roleOptions()"
                [value]="d.discord_role_id"
                ariaDescribedBy="season-reward-role-hint"
                (valueChange)="setRole($event)"
              />
              <span id="season-reward-role-hint" class="hint">{{ t('admin.progression.rewardRoleHint') }}</span>
            </div>
          }
          @if (d.kind === 'silver') {
            <label class="grid gap-1.5">
              <span class="label">{{ t('admin.progression.rewardSilverAmount') }}</span>
              <input class="input mono" type="number" min="1" step="1"
                aria-describedby="season-reward-silver-hint"
                [value]="d.silver_amount" (input)="patch('silver_amount', $event)" />
              <span id="season-reward-silver-hint" class="hint">{{ t('admin.progression.rewardSilverAmountHint') }}</span>
            </label>
          }
          @if (d.kind === 'buff') {
            <div class="grid gap-4 sm:grid-cols-2">
              <div class="grid content-start gap-1.5">
                <span id="season-reward-buff-label" class="label">
                  {{ t('admin.progression.rewardBuff') }}
                  <span style="color: var(--color-error)" aria-hidden="true">*</span>
                </span>
                <app-select
                  [options]="buffOptions()"
                  [value]="d.buff_definition_id"
                  [required]="true"
                  [placeholder]="t('admin.progression.rewardPick')"
                  ariaLabelledBy="season-reward-buff-label"
                  (valueChange)="setValue('buff_definition_id', $event)"
                />
                @if (buffOptions().length === 0) {
                  <span class="hint">{{ t('admin.progression.rewardNoBuffs') }}</span>
                }
              </div>
              <label class="grid content-start gap-1.5">
                <span class="label">{{ t('admin.progression.rewardBuffDays') }}</span>
                <input class="input mono" type="number" min="1" max="365" step="1"
                  [value]="d.buff_duration_days" (input)="patch('buff_duration_days', $event)" />
              </label>
            </div>
          }
        </form>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="dialog.set(null)">{{ t('common.cancel') }}</button>
          <button type="submit" form="season-reward-form" class="btn btn--primary" [disabled]="saving()">
            {{ t('common.save') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (deleting(); as reward) {
      <app-dialog [title]="t('admin.progression.seasonRewardDeleteTitle')" tone="danger" (closed)="deleting.set(null)">
        <p>{{ t('admin.progression.seasonRewardDeleteBody', { name: reward.title }) }}</p>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="deleting.set(null)">{{ t('common.cancel') }}</button>
          <button type="button" class="btn btn--danger" [disabled]="saving()" (click)="confirmDelete(reward)">
            {{ t('admin.progression.rewardDeleteConfirm', { name: reward.title }) }}
          </button>
        </div>
      </app-dialog>
    }

    @if (granting()) {
      <app-dialog [title]="t('admin.progression.seasonRewardsGrant')" (closed)="granting.set(false)">
        <p>{{ t('admin.progression.seasonRewardsGrantBody', { season: seasonName() }) }}</p>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="granting.set(false)">{{ t('common.cancel') }}</button>
          <button type="button" class="btn btn--primary" [disabled]="saving()" (click)="grant()">
            {{ t('admin.progression.seasonRewardsGrantConfirm') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminProgressionSeasonRewards {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  readonly seasons = input<readonly ProgressionSeasonView[]>([]);
  /** Season shown; the parent shares it with the Guild Pass rewards. */
  readonly seasonId = input<number | null>(null);
  /** Discord roles a `discord_role` reward can assign. */
  readonly discordRoles = input<readonly DiscordRoleView[]>([]);

  protected readonly rewards = signal<SeasonReward[]>([]);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly dialog = signal<SeasonRewardDialog | null>(null);
  protected readonly deleting = signal<SeasonReward | null>(null);
  protected readonly granting = signal(false);
  private readonly buffs = signal<BuffDefinition[]>([]);
  private buffsLoaded = false;
  private loadToken = 0;

  private readonly season = computed(() => this.seasons().find((row) => row.id === this.seasonId()) ?? null);
  protected readonly seasonName = computed(() => this.season()?.name ?? '');
  protected readonly seasonEnded = computed(() => {
    const ends = this.season()?.ends_at;
    return !!ends && new Date(ends).getTime() < Date.now();
  });

  protected readonly columns: readonly DataTableColumn<SeasonReward>[] = [
    { key: 'tier', label: 'admin.progression.seasonRewardTier' },
    { key: 'title', label: 'admin.progression.rewardTitle', accessor: (row) => row.title },
    { key: 'kind', label: 'admin.progression.rewardKind' },
    { key: 'delivery', label: 'admin.progression.rewardDelivery' },
    { key: 'holders', label: 'admin.progression.seasonRewardHolders', align: 'right' },
    { key: 'granted', label: 'admin.progression.seasonRewardGranted', align: 'right' },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ];

  protected readonly trackReward = (row: SeasonReward) => row.id;

  protected readonly rowMenu = computed<MenuItem[]>(() => [
    { id: 'edit', label: this.t('common.edit') },
    { id: 'delete', label: this.t('common.delete'), danger: true, separatorBefore: true },
  ]);

  protected readonly modeOptions = computed<SelectOption[]>(() => [
    { value: 'rank', label: this.t('admin.progression.seasonRewardByRank') },
    { value: 'level', label: this.t('admin.progression.seasonRewardByLevel') },
  ]);

  protected readonly kindOptions = computed<SelectOption[]>(() =>
    SEASON_REWARD_KINDS.map((kind) => ({ value: kind, label: this.kindLabel(kind) })),
  );

  /** Discord role choices; a saved role that no longer exists stays listed and marked. */
  protected readonly roleOptions = computed<SelectOption[]>(() => {
    const current = this.dialog()?.discord_role_id ?? '';
    const roles = this.discordRoles();
    const options: SelectOption[] = [
      { value: '', label: this.t('admin.progression.rankUnmapped') },
      ...roles.map((role) => ({ value: role.id, label: `${role.name} (${role.id})` })),
    ];
    if (current && !roles.some((role) => role.id === current)) {
      options.push({ value: current, label: `${current} (${this.t('admin.progression.rankUnavailable')})` });
    }
    return options;
  });

  protected readonly buffOptions = computed<SelectOption[]>(() => {
    const current = this.dialog()?.buff_definition_id ?? '';
    return this.buffs()
      .filter((buff) => (!buff.archived_at && !buff.key) || String(buff.id) === current)
      .map((buff) => ({ value: String(buff.id), label: `${buff.name} (${buff.value_percent}%)` }));
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      const seasonId = this.seasonId();
      untracked(() => void this.load(seasonId));
    });
  }

  async load(seasonId: number | null = this.seasonId()): Promise<void> {
    const token = ++this.loadToken;
    if (seasonId === null) {
      this.rewards.set([]);
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const rows = await firstValueFrom(
        this.api.get<SeasonReward[]>(`api/progression/seasons/${seasonId}/season-rewards`),
      );
      if (token === this.loadToken) {
        this.rewards.set(Array.isArray(rows) ? rows : []);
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

  protected tierLabel(row: SeasonReward): string {
    if (row.min_level != null && row.min_level > 0) {
      return this.t('pass.seasonEnd.levelTier', { level: row.min_level });
    }
    const from = row.rank_from ?? 1;
    const to = row.rank_to ?? from;
    return to === from ? `#${from}` : `#${from}–${to}`;
  }

  protected kindLabel(kind: string): string {
    const key = KIND_LABELS[kind];
    return key ? this.t(key) : kind;
  }

  protected isItemKind(kind: string): boolean {
    return ITEM_REWARD_KINDS.includes(kind);
  }

  protected onRowAction(row: SeasonReward, action: string): void {
    if (action === 'edit') {
      this.openDialog(row);
    } else if (action === 'delete') {
      this.deleting.set(row);
    }
  }

  protected openDialog(reward: SeasonReward | null): void {
    void this.loadBuffs();
    if (reward) {
      const level = reward.min_level != null && reward.min_level > 0;
      this.dialog.set({
        id: reward.id,
        mode: level ? 'level' : 'rank',
        rank_from: reward.rank_from ? String(reward.rank_from) : '',
        rank_to: reward.rank_to ? String(reward.rank_to) : '',
        min_level: level ? String(reward.min_level) : '',
        title: reward.title,
        description: reward.description ?? '',
        kind: reward.kind,
        // A saved reward keeps its delivery until the officer changes it.
        delivery: toDelivery(reward.delivery),
        deliveryTouched: true,
        discord_role_id: reward.discord_role_id ?? '',
        item_identifier: reward.item_identifier ?? '',
        quantity: String(reward.quantity ?? 1),
        silver_amount: reward.silver_amount ? String(reward.silver_amount) : '',
        buff_definition_id: reward.buff_definition_id ? String(reward.buff_definition_id) : '',
        buff_duration_days: reward.buff_duration_days ? String(reward.buff_duration_days) : '',
      });
      return;
    }
    const lastRank = Math.max(0, ...this.rewards().map((row) => row.rank_to ?? row.rank_from ?? 0));
    this.dialog.set({
      id: null,
      mode: 'rank',
      rank_from: String(lastRank + 1),
      rank_to: '',
      min_level: '',
      title: '',
      description: '',
      kind: 'item',
      delivery: defaultDelivery('item'),
      deliveryTouched: false,
      discord_role_id: '',
      item_identifier: '',
      quantity: '1',
      silver_amount: '',
      buff_definition_id: '',
      buff_duration_days: '',
    });
  }

  protected patch(field: DialogTextField, event: Event): void {
    this.setValue(field, (event.target as HTMLInputElement | HTMLTextAreaElement).value);
  }

  protected setValue(field: DialogTextField, value: string): void {
    this.dialog.update((dialog) => (dialog ? { ...dialog, [field]: value } : dialog));
  }

  /** A new kind starts from its default delivery (regears automatic, titles manual). */
  protected setKind(kind: string): void {
    this.dialog.update((dialog) =>
      dialog && dialog.kind !== kind
        ? {
            ...dialog,
            kind,
            delivery: defaultDelivery(kind, dialog.discord_role_id),
            deliveryTouched: false,
          }
        : dialog,
    );
  }

  protected setDelivery(delivery: RewardDelivery): void {
    this.dialog.update((dialog) =>
      dialog ? { ...dialog, delivery, deliveryTouched: true } : dialog,
    );
  }

  /** Picking a role makes an untouched reward automatic; clearing it makes the reward manual. */
  protected setRole(roleId: string): void {
    this.dialog.update((dialog) => {
      if (!dialog) {
        return dialog;
      }
      const delivery: RewardDelivery = !roleId
        ? 'manual'
        : dialog.deliveryTouched
          ? dialog.delivery
          : 'automatic';
      return { ...dialog, discord_role_id: roleId, delivery };
    });
  }

  protected setMode(value: string): void {
    const mode: TierMode = value === 'level' ? 'level' : 'rank';
    this.dialog.update((dialog) => (dialog ? { ...dialog, mode } : dialog));
  }

  protected async save(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const dialog = this.dialog();
    const seasonId = this.seasonId();
    if (!dialog || seasonId === null) {
      return;
    }
    const itemId = this.isItemKind(dialog.kind) ? normalizeItemId(dialog.item_identifier) : '';
    if (itemId && !isItemId(itemId)) {
      this.toasts.error(this.t('admin.progression.rewardItemIdInvalid'));
      return;
    }
    const roleId = dialog.kind === 'discord_role' ? dialog.discord_role_id.trim() : '';
    if (roleId && !isSnowflake(roleId)) {
      this.toasts.error(this.t('admin.progression.snowflakeInvalid'));
      return;
    }
    const choosable = AUTO_APPLY_KINDS.includes(dialog.kind);
    if (choosable && dialog.kind === 'discord_role' && dialog.delivery === 'automatic' && !roleId) {
      this.toasts.error(this.t('admin.progression.deliveryRoleRequired'));
      return;
    }
    const byRank = dialog.mode === 'rank';
    const body: SeasonRewardUpsert = {
      rank_from: byRank ? Number(dialog.rank_from) : null,
      rank_to: byRank && dialog.rank_to ? Number(dialog.rank_to) : null,
      min_level: byRank ? null : Number(dialog.min_level),
      title: dialog.title.trim(),
      description: dialog.description.trim() || null,
      kind: dialog.kind,
      // Buffs are always automatic, items and builds always manual: the server decides.
      delivery: choosable ? dialog.delivery : null,
      discord_role_id: roleId || null,
      item_identifier: itemId || null,
      quantity: this.isItemKind(dialog.kind) && dialog.quantity ? Number(dialog.quantity) : 1,
      silver_amount: dialog.kind === 'silver' && dialog.silver_amount ? Number(dialog.silver_amount) : null,
      buff_definition_id: dialog.kind === 'buff' && dialog.buff_definition_id ? Number(dialog.buff_definition_id) : null,
      buff_duration_days: dialog.kind === 'buff' && dialog.buff_duration_days ? Number(dialog.buff_duration_days) : null,
    };
    this.saving.set(true);
    try {
      if (dialog.id === null) {
        await firstValueFrom(this.api.post<SeasonReward>(`api/progression/seasons/${seasonId}/season-rewards`, body));
      } else {
        await firstValueFrom(this.api.put<SeasonReward>(`api/progression/season-rewards/${dialog.id}`, body));
      }
      this.dialog.set(null);
      this.toasts.success(this.t('admin.progression.rewardSaved'));
      await this.load();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async confirmDelete(reward: SeasonReward): Promise<void> {
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.delete(`api/progression/season-rewards/${reward.id}`));
      this.deleting.set(null);
      this.rewards.update((rows) => rows.filter((row) => row.id !== reward.id));
      this.toasts.success(this.t('admin.progression.rewardDeleted'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async grant(): Promise<void> {
    const seasonId = this.seasonId();
    if (seasonId === null) {
      return;
    }
    this.saving.set(true);
    try {
      const result = await firstValueFrom(
        this.api.post<GrantSeasonRewards>(`api/progression/seasons/${seasonId}/season-rewards/grant`, {}),
      );
      this.granting.set(false);
      this.rewards.set(result.rewards);
      this.toasts.success(this.t('admin.progression.seasonRewardsGranted', {
        granted: result.granted,
        already: result.already_granted,
      }));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  private async loadBuffs(): Promise<void> {
    if (this.buffsLoaded) {
      return;
    }
    this.buffsLoaded = true;
    try {
      const rows = await firstValueFrom(this.api.get<BuffDefinition[]>('api/progression/buffs/definitions'));
      this.buffs.set(Array.isArray(rows) ? rows : []);
    } catch {
      // Without buffs.view the picker stays empty and says why.
    }
  }
}
