import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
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
import type { MenuItem } from '../../shared/components/menu/menu';
import { Menu } from '../../shared/components/menu/menu';
import type { SelectOption } from '../../shared/components/select/select';
import { Select } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ADMIN_ACTIVITY_STYLES } from './admin-activity.styles';
import {
  type AchievementDefinition,
  AUTO_APPLY_KINDS,
  type BuffDefinition,
  defaultDelivery,
  ITEM_REWARD_KINDS,
  isItemId,
  normalizeItemId,
  PASS_REWARD_KINDS,
  type PassReward,
  type PassRewardKind,
  type PassRewardUpsert,
  type RewardDelivery,
  SNOWFLAKE_PATTERN,
  toDelivery,
} from './progression-admin.models';
import { RewardDeliveryField } from './reward-delivery-field';

/** Reward being edited. `id` is null while adding. Numbers are strings while typed. */
interface RewardDialog {
  id: number | null;
  level: string;
  title: string;
  description: string;
  kind: PassRewardKind;
  /** Chosen delivery; sent only for the kinds that offer the choice. */
  delivery: RewardDelivery;
  /** The officer picked the delivery, so picking a role no longer changes it. */
  deliveryTouched: boolean;
  discord_role_id: string;
  buff_definition_id: string;
  buff_duration_days: string;
  achievement_definition_id: string;
  item_identifier: string;
  quantity: string;
  silver_amount: string;
}

/** Dialog fields typed as text. */
type DialogTextField = Exclude<keyof RewardDialog, 'id' | 'kind' | 'delivery' | 'deliveryTouched'>;

export const KIND_LABELS: Record<string, TranslationKey> = {
  title: 'admin.progression.rewardKindTitle',
  discord_role: 'admin.progression.rewardKindDiscordRole',
  silver: 'admin.progression.rewardKindSilver',
  item: 'admin.progression.rewardKindItem',
  regear: 'admin.progression.rewardKindRegear',
  build: 'admin.progression.rewardKindBuild',
  buff: 'admin.progression.rewardKindBuff',
  achievement: 'admin.progression.rewardKindAchievement',
  other: 'admin.progression.rewardKindOther',
};

function isKind(value: string): value is PassRewardKind {
  return (PASS_REWARD_KINDS as readonly string[]).includes(value);
}

/**
 * Guild Pass rewards of one season: list, create, edit, delete and copy from another season.
 * `buff` and `achievement` rewards are granted by the system at the level; titles, Discord roles,
 * regears and silver can be applied automatically on claim; the rest go to the officer delivery
 * queue.
 */
@Component({
  selector: 'app-admin-progression-rewards',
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
    <section class="act-panel" aria-labelledby="progression-rewards-title">
      <div class="act-panel__head">
        <div>
          <h2 id="progression-rewards-title" class="act-panel__title">
            {{ t('admin.progression.rewardsTitle') }}
          </h2>
          <p class="act-panel__hint">{{ t('admin.progression.rewardsHint') }}</p>
        </div>
        <div class="flex flex-wrap items-end gap-2">
          <div class="grid gap-1.5">
            <span id="progression-rewards-season" class="label">{{ t('admin.progression.rewardsSeason') }}</span>
            <app-select
              size="sm"
              [options]="seasonOptions()"
              [value]="seasonId() === null ? '' : '' + seasonId()"
              [placeholder]="t('admin.progression.rewardsNoSeason')"
              ariaLabelledBy="progression-rewards-season"
              (valueChange)="selectSeason($event)"
            />
          </div>
          <button type="button" class="btn btn--ghost btn--sm"
            [disabled]="seasonId() === null || copySources().length === 0"
            (click)="openCopyDialog()">
            {{ t('admin.progression.rewardsCopy') }}
          </button>
          <button type="button" class="btn btn--soft btn--sm"
            [disabled]="seasonId() === null"
            (click)="openRewardDialog(null)">
            {{ t('admin.progression.rewardAdd') }}
          </button>
        </div>
      </div>

      <div class="act-panel__body">
      @if (seasonId() === null) {
        <p class="hint">{{ t('admin.progression.rewardsNoSeason') }}</p>
      } @else if (loading()) {
        <app-loading variant="table" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="loadRewards()"
        />
      } @else {
        <app-data-table
          [columns]="columns"
          [rows]="rewards()"
          [trackBy]="trackReward"
          [ariaLabel]="t('admin.progression.rewardsTitle')"
          [hideSearch]="true"
          [hidePageSize]="true"
          [pageSize]="50"
          [syncUrl]="false"
          emptyLabel="admin.progression.rewardsEmpty"
          mobileLayout="stack"
          emptyIcon="trophy"
        >
          <ng-template dataTableCell="kind" let-row>
            {{ kindLabel(row.kind) }}
          </ng-template>
          <ng-template dataTableCell="delivery" let-row>
            @if (row.delivery === 'automatic') {
              <app-status-chip value="automatic" toneOverride="info" [label]="t('admin.progression.rewardAutomatic')" />
            } @else {
              <app-status-chip value="manual" [label]="t('admin.progression.rewardManual')" />
            }
          </ng-template>
          <ng-template dataTableCell="details" let-row>
            <span class="text-xs" style="color: var(--color-text-secondary)">{{ details(row) }}</span>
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
        [title]="t(d.id === null ? 'admin.progression.rewardAdd' : 'admin.progression.rewardEditTitle')"
        (closed)="closeRewardDialog()"
      >
        <form id="reward-dialog-form" class="grid gap-4" (submit)="saveReward($event)">
          <p class="text-xs" style="color: var(--color-text-secondary)">{{ t('validation.requiredLegend') }}</p>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="grid gap-1.5">
              <span class="label">
                {{ t('admin.progression.level') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <input class="input mono" type="number" min="1" [attr.max]="maxLevel() > 0 ? maxLevel() : null" step="1" required
                aria-describedby="reward-level-hint"
                [value]="d.level" (input)="patchDialog('level', $event)" />
              <span id="reward-level-hint" class="hint">
                {{ maxLevel() > 0
                  ? t('admin.progression.rewardLevelHint', { max: maxLevel() })
                  : t('admin.progression.rewardLevelHintUnlimited') }}
              </span>
            </label>
            <div class="grid content-start gap-1.5">
              <span id="reward-kind-label" class="label">
                {{ t('admin.progression.rewardKind') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-select
                [options]="kindOptions()"
                [value]="d.kind"
                [required]="true"
                ariaLabelledBy="reward-kind-label"
                (valueChange)="setKind($event)"
              />
            </div>
          </div>
          <app-reward-delivery-field
            fieldId="reward-delivery"
            [kind]="d.kind"
            [delivery]="d.delivery"
            [quantity]="+d.quantity || 1"
            manualHint="admin.progression.rewardClaimHint"
            alwaysAutomaticHint="admin.progression.rewardAutomaticHint"
            [manualHints]="manualHints"
            (deliveryChange)="setDelivery($event)"
          />
          <label class="grid gap-1.5">
            <span class="label">
              {{ t('admin.progression.rewardTitle') }}
              <span style="color: var(--color-error)" aria-hidden="true">*</span>
            </span>
            <input class="input" type="text" maxlength="60" required
              [value]="d.title" (input)="patchDialog('title', $event)" />
          </label>
          <label class="grid gap-1.5">
            <span class="label">{{ t('admin.progression.rewardDescription') }}</span>
            <textarea class="input min-h-20" maxlength="280"
              [value]="d.description" (input)="patchDialog('description', $event)"></textarea>
          </label>

          @if (isItemKind(d.kind)) {
            <div class="grid gap-4 sm:grid-cols-2">
              @if (d.kind === 'item') {
                <label class="grid content-start gap-1.5">
                  <span class="label">{{ t('admin.progression.rewardItemId') }}</span>
                  <input class="input mono" type="text" maxlength="80" autocomplete="off" spellcheck="false"
                    placeholder="T8_CAPEITEM_MORGANA@1"
                    aria-describedby="reward-item-hint"
                    [attr.aria-invalid]="itemIdInvalid(d.item_identifier) ? 'true' : null"
                    [value]="d.item_identifier" (input)="patchDialog('item_identifier', $event)" />
                  <span id="reward-item-hint" class="hint">{{ t('admin.progression.rewardItemIdHint') }}</span>
                </label>
              }
              <label class="grid content-start gap-1.5">
                <span class="label">
                  {{ t(d.kind === 'regear' ? 'admin.progression.rewardRegearCount' : 'admin.progression.rewardQuantity') }}
                </span>
                <input class="input mono" type="number" min="1" max="9999" step="1"
                  [value]="d.quantity" (input)="patchDialog('quantity', $event)" />
              </label>
            </div>
          }

          @if (d.kind === 'silver') {
            <label class="grid gap-1.5">
              <span class="label">{{ t('admin.progression.rewardSilverAmount') }}</span>
              <input class="input mono" type="number" min="1" step="1"
                aria-describedby="reward-silver-hint"
                [value]="d.silver_amount" (input)="patchDialog('silver_amount', $event)" />
              <span id="reward-silver-hint" class="hint">{{ t('admin.progression.rewardSilverAmountHint') }}</span>
            </label>
          }

          @if (d.kind === 'discord_role') {
            <div class="grid gap-1.5">
              <label class="label" for="reward-role">{{ t('admin.progression.rankDiscordRole') }}</label>
              <app-select
                inputId="reward-role"
                [options]="roleOptions()"
                [value]="d.discord_role_id"
                ariaDescribedBy="reward-role-hint"
                (valueChange)="setRole($event)"
              />
              <span id="reward-role-hint" class="hint">{{ t('admin.progression.rewardRoleHint') }}</span>
            </div>
          }

          @if (d.kind === 'buff') {
            <div class="grid gap-4 sm:grid-cols-2">
              <div class="grid content-start gap-1.5">
                <span id="reward-buff-label" class="label">
                  {{ t('admin.progression.rewardBuff') }}
                  <span style="color: var(--color-error)" aria-hidden="true">*</span>
                </span>
                <app-select
                  [options]="buffOptions()"
                  [value]="d.buff_definition_id"
                  [required]="true"
                  [placeholder]="t('admin.progression.rewardPick')"
                  ariaLabelledBy="reward-buff-label"
                  (valueChange)="setDialogValue('buff_definition_id', $event)"
                />
                @if (buffOptions().length === 0) {
                  <span class="hint">{{ t('admin.progression.rewardNoBuffs') }}</span>
                }
              </div>
              <label class="grid content-start gap-1.5">
                <span class="label">{{ t('admin.progression.rewardBuffDays') }}</span>
                <input class="input mono" type="number" min="1" max="365" step="1"
                  aria-describedby="reward-buff-days-hint"
                  [value]="d.buff_duration_days" (input)="patchDialog('buff_duration_days', $event)" />
                <span id="reward-buff-days-hint" class="hint">{{ t('admin.progression.rewardBuffDaysHint') }}</span>
              </label>
            </div>
          }

          @if (d.kind === 'achievement') {
            <div class="grid content-start gap-1.5">
              <span id="reward-achievement-label" class="label">
                {{ t('admin.progression.rewardAchievement') }}
                <span style="color: var(--color-error)" aria-hidden="true">*</span>
              </span>
              <app-select
                [options]="achievementOptions()"
                [value]="d.achievement_definition_id"
                [required]="true"
                [placeholder]="t('admin.progression.rewardPick')"
                ariaLabelledBy="reward-achievement-label"
                ariaDescribedBy="reward-achievement-hint"
                (valueChange)="setDialogValue('achievement_definition_id', $event)"
              />
              <span id="reward-achievement-hint" class="hint">
                {{ t(achievementOptions().length === 0 ? 'admin.progression.rewardNoAchievements' : 'admin.progression.rewardAchievementHint') }}
              </span>
            </div>
          }
        </form>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="closeRewardDialog()">{{ t('common.cancel') }}</button>
          <button type="submit" form="reward-dialog-form" class="btn btn--primary" [disabled]="saving()">
            {{ t('common.save') }}
          </button>
        </div>
      </app-dialog>
    }

    @if (deleting(); as reward) {
      <app-dialog [title]="t('admin.progression.rewardDeleteTitle')" tone="danger" (closed)="deleting.set(null)">
        <p>{{ t('admin.progression.rewardDeleteBody', { name: reward.title, level: reward.level }) }}</p>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="deleting.set(null)">{{ t('common.cancel') }}</button>
          <button type="button" class="btn btn--danger" [disabled]="saving()" (click)="confirmDelete(reward)">
            {{ t('admin.progression.rewardDeleteConfirm', { name: reward.title }) }}
          </button>
        </div>
      </app-dialog>
    }

    @if (copyFrom() !== null) {
      <app-dialog [title]="t('admin.progression.rewardsCopy')" (closed)="copyFrom.set(null)">
        <form id="reward-copy-form" class="grid gap-3" (submit)="confirmCopy($event)">
          <div class="grid gap-1.5">
            <span id="reward-copy-label" class="label">{{ t('admin.progression.rewardsCopyFrom') }}</span>
            <app-select
              [options]="copySources()"
              [value]="copyFrom() ?? ''"
              [required]="true"
              [placeholder]="t('admin.progression.rewardPick')"
              ariaLabelledBy="reward-copy-label"
              ariaDescribedBy="reward-copy-hint"
              (valueChange)="copyFrom.set($event)"
            />
            <span id="reward-copy-hint" class="hint">{{ t('admin.progression.rewardsCopyHint') }}</span>
          </div>
        </form>
        <div dialogFooter class="flex w-full flex-wrap justify-end gap-2">
          <button type="button" class="btn btn--ghost" (click)="copyFrom.set(null)">{{ t('common.cancel') }}</button>
          <button type="submit" form="reward-copy-form" class="btn btn--primary" [disabled]="saving() || !copyFrom()">
            {{ t('admin.progression.rewardsCopyConfirm') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class AdminProgressionRewards {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  readonly seasons = input<readonly ProgressionSeasonView[]>([]);
  /** Season whose rewards are shown; the parent owns it so the delivery queue can follow. */
  readonly seasonId = input<number | null>(null);
  readonly seasonIdChange = output<number>();
  /** Saved max level: the backend rejects reward levels above it. `0` = no last level. */
  readonly maxLevel = input(50);
  readonly discordRoles = input<readonly DiscordRoleView[]>([]);
  /** Emitted after any change that can move the delivery queue. */
  readonly changed = output<void>();

  protected readonly rewards = signal<PassReward[]>([]);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly dialog = signal<RewardDialog | null>(null);
  protected readonly deleting = signal<PassReward | null>(null);
  /** Source season id while the copy dialog is open (`''` until one is picked). */
  protected readonly copyFrom = signal<string | null>(null);
  private readonly buffs = signal<BuffDefinition[]>([]);
  private readonly achievements = signal<AchievementDefinition[]>([]);
  private definitionsLoaded = false;
  private loadToken = 0;

  protected readonly columns: readonly DataTableColumn<PassReward>[] = [
    { key: 'level', label: 'admin.progression.level', align: 'right', accessor: (row) => row.level },
    { key: 'title', label: 'admin.progression.rewardTitle', accessor: (row) => row.title },
    { key: 'kind', label: 'admin.progression.rewardKind' },
    { key: 'delivery', label: 'admin.progression.rewardDelivery' },
    { key: 'details', label: 'admin.progression.rewardDetails' },
    { key: 'actions', label: 'common.actions', align: 'right' },
  ];

  protected readonly trackReward = (row: PassReward) => row.id;

  /** Claimed silver with an amount reaches the wallet even when delivery is manual. */
  protected readonly manualHints: Readonly<Record<string, TranslationKey>> = {
    silver: 'admin.progression.rewardSilverHint',
  };

  protected readonly rowMenu = computed<MenuItem[]>(() => [
    { id: 'edit', label: this.t('common.edit') },
    { id: 'delete', label: this.t('common.delete'), danger: true, separatorBefore: true },
  ]);

  protected readonly seasonOptions = computed<SelectOption[]>(() =>
    this.seasons().map((season) => ({
      value: String(season.id),
      label: season.is_active ? `${season.name} (${this.t('admin.progression.active')})` : season.name,
    })),
  );

  protected readonly copySources = computed<SelectOption[]>(() =>
    this.seasonOptions().filter((option) => option.value !== String(this.seasonId())),
  );

  protected readonly kindOptions = computed<SelectOption[]>(() =>
    PASS_REWARD_KINDS.map((kind) => ({ value: kind, label: this.t(KIND_LABELS[kind]) })),
  );

  /** Discord role choices; a mapped role that no longer exists stays listed and marked. */
  protected readonly roleOptions = computed<SelectOption[]>(() => {
    const current = this.dialog()?.discord_role_id ?? '';
    const options: SelectOption[] = [
      { value: '', label: this.t('admin.progression.rankUnmapped') },
      ...this.discordRoles().map((role) => ({ value: role.id, label: `${role.name} (${role.id})` })),
    ];
    if (current && !this.hasRole(current)) {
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

  protected readonly achievementOptions = computed<SelectOption[]>(() => {
    const current = this.dialog()?.achievement_definition_id ?? '';
    return this.achievements()
      .filter((row) => (row.kind === 'manual' && !row.archived_at) || String(row.id) === current)
      .map((row) => ({ value: String(row.id), label: row.name }));
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      const seasonId = this.seasonId();
      untracked(() => void this.loadRewards(seasonId));
    });
  }

  protected selectSeason(value: string): void {
    const id = Number(value);
    if (value && Number.isFinite(id) && id !== this.seasonId()) {
      this.seasonIdChange.emit(id);
    }
  }

  async loadRewards(seasonId: number | null = this.seasonId()): Promise<void> {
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
        this.api.get<PassReward[]>(`api/progression/seasons/${seasonId}/rewards`),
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

  /** Buff and achievement catalogs, read once when a dialog first needs them. */
  private async loadDefinitions(): Promise<void> {
    if (this.definitionsLoaded) {
      return;
    }
    this.definitionsLoaded = true;
    const [buffs, achievements] = await Promise.allSettled([
      firstValueFrom(this.api.get<BuffDefinition[]>('api/progression/buffs/definitions')),
      firstValueFrom(this.api.get<AchievementDefinition[]>('api/progression/achievements/definitions')),
    ]);
    // A missing `buffs.view` grant leaves the buff picker empty with a hint.
    if (buffs.status === 'fulfilled' && Array.isArray(buffs.value)) {
      this.buffs.set(buffs.value);
    }
    if (achievements.status === 'fulfilled' && Array.isArray(achievements.value)) {
      this.achievements.set(achievements.value);
    }
  }

  protected kindLabel(kind: string): string {
    return isKind(kind) ? this.t(KIND_LABELS[kind]) : kind;
  }

  protected isItemKind(kind: string): boolean {
    return ITEM_REWARD_KINDS.includes(kind);
  }

  protected itemIdInvalid(value: string): boolean {
    const id = normalizeItemId(value);
    return id !== '' && !isItemId(id);
  }

  protected hasRole(roleId: string): boolean {
    return this.discordRoles().some((role) => role.id === roleId);
  }

  protected details(row: PassReward): string {
    if (row.kind === 'buff') {
      const name = row.buff_name ?? `#${row.buff_definition_id ?? '?'}`;
      return row.buff_duration_days
        ? this.t('admin.progression.rewardBuffFor', { name, count: row.buff_duration_days })
        : name;
    }
    if (row.kind === 'achievement') {
      return row.achievement_name ?? `#${row.achievement_definition_id ?? '?'}`;
    }
    if (row.kind === 'silver' && row.silver_amount) {
      return this.t('pass.pop.silver', { amount: row.silver_amount.toLocaleString() });
    }
    if (row.item_identifier) {
      return `${row.item_identifier} ×${row.quantity}`;
    }
    if (row.kind === 'regear') {
      return `${this.t('admin.progression.rewardRegearCount')}: ${row.quantity}`;
    }
    if (row.discord_role_id) {
      return this.discordRoles().find((role) => role.id === row.discord_role_id)?.name ?? row.discord_role_id;
    }
    return row.description ?? '';
  }

  protected onRowAction(row: PassReward, action: string): void {
    if (action === 'edit') {
      this.openRewardDialog(row);
    } else if (action === 'delete') {
      this.deleting.set(row);
    }
  }

  protected openRewardDialog(reward: PassReward | null): void {
    void this.loadDefinitions();
    if (reward) {
      this.dialog.set({
        id: reward.id,
        level: String(reward.level),
        title: reward.title,
        description: reward.description ?? '',
        kind: isKind(reward.kind) ? reward.kind : 'other',
        // A saved reward keeps its delivery until the officer changes it.
        delivery: toDelivery(reward.delivery),
        deliveryTouched: true,
        discord_role_id: reward.discord_role_id ?? '',
        buff_definition_id: reward.buff_definition_id ? String(reward.buff_definition_id) : '',
        buff_duration_days: reward.buff_duration_days ? String(reward.buff_duration_days) : '',
        achievement_definition_id: reward.achievement_definition_id
          ? String(reward.achievement_definition_id)
          : '',
        item_identifier: reward.item_identifier ?? '',
        quantity: String(reward.quantity ?? 1),
        silver_amount: reward.silver_amount ? String(reward.silver_amount) : '',
      });
      return;
    }
    const lastLevel = this.rewards().at(-1)?.level ?? 0;
    const next = lastLevel + 1;
    this.dialog.set({
      id: null,
      level: String(this.maxLevel() > 0 ? Math.min(this.maxLevel(), next) : next),
      title: '',
      description: '',
      kind: 'item',
      delivery: defaultDelivery('item'),
      deliveryTouched: false,
      discord_role_id: '',
      buff_definition_id: '',
      buff_duration_days: '',
      achievement_definition_id: '',
      item_identifier: '',
      quantity: '1',
      silver_amount: '',
    });
  }

  protected closeRewardDialog(): void {
    this.dialog.set(null);
  }

  protected patchDialog(field: DialogTextField, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
    this.setDialogValue(field, value);
  }

  protected setDialogValue(field: DialogTextField, value: string): void {
    this.dialog.update((dialog) => (dialog ? { ...dialog, [field]: value } : dialog));
  }

  /** A new kind starts from its default delivery (regears automatic, titles manual). */
  protected setKind(value: string): void {
    if (isKind(value)) {
      this.dialog.update((dialog) =>
        dialog && dialog.kind !== value
          ? {
              ...dialog,
              kind: value,
              delivery: defaultDelivery(value, dialog.discord_role_id),
              deliveryTouched: false,
            }
          : dialog,
      );
    }
  }

  protected setDelivery(delivery: RewardDelivery): void {
    this.dialog.update((dialog) =>
      dialog ? { ...dialog, delivery, deliveryTouched: true } : dialog,
    );
  }

  /**
   * Picking a role makes an untouched role reward automatic; clearing it makes the reward manual,
   * since the system cannot assign a role it does not know.
   */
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

  protected async saveReward(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const dialog = this.dialog();
    const seasonId = this.seasonId();
    if (!dialog || seasonId === null) {
      return;
    }
    const roleId = dialog.discord_role_id.trim();
    if (dialog.kind === 'discord_role' && roleId && !new RegExp(SNOWFLAKE_PATTERN).test(roleId)) {
      this.toasts.error(this.t('admin.progression.snowflakeInvalid'));
      return;
    }
    const choosable = AUTO_APPLY_KINDS.includes(dialog.kind);
    if (choosable && dialog.kind === 'discord_role' && dialog.delivery === 'automatic' && !roleId) {
      this.toasts.error(this.t('admin.progression.deliveryRoleRequired'));
      return;
    }
    const itemId = this.isItemKind(dialog.kind) ? normalizeItemId(dialog.item_identifier) : '';
    if (itemId && !isItemId(itemId)) {
      this.toasts.error(this.t('admin.progression.rewardItemIdInvalid'));
      return;
    }
    const body: PassRewardUpsert = {
      level: Number(dialog.level),
      title: dialog.title.trim(),
      description: dialog.description.trim() || null,
      kind: dialog.kind,
      // Buffs and achievements are always automatic, other kinds always manual: the server decides.
      delivery: choosable ? dialog.delivery : null,
      discord_role_id: dialog.kind === 'discord_role' && roleId ? roleId : null,
      buff_definition_id: dialog.kind === 'buff' && dialog.buff_definition_id
        ? Number(dialog.buff_definition_id)
        : null,
      buff_duration_days: dialog.kind === 'buff' && dialog.buff_duration_days
        ? Number(dialog.buff_duration_days)
        : null,
      achievement_definition_id: dialog.kind === 'achievement' && dialog.achievement_definition_id
        ? Number(dialog.achievement_definition_id)
        : null,
      item_identifier: itemId || null,
      quantity: this.isItemKind(dialog.kind) && dialog.quantity ? Number(dialog.quantity) : 1,
      silver_amount: dialog.kind === 'silver' && dialog.silver_amount ? Number(dialog.silver_amount) : null,
    };
    this.saving.set(true);
    try {
      if (dialog.id === null) {
        await firstValueFrom(this.api.post<PassReward>(`api/progression/seasons/${seasonId}/rewards`, body));
      } else {
        await firstValueFrom(this.api.put<PassReward>(`api/progression/rewards/${dialog.id}`, body));
      }
      this.dialog.set(null);
      this.toasts.success(this.t('admin.progression.rewardSaved'));
      await this.loadRewards();
      this.changed.emit();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async confirmDelete(reward: PassReward): Promise<void> {
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.delete(`api/progression/rewards/${reward.id}`));
      this.deleting.set(null);
      this.rewards.update((rows) => rows.filter((row) => row.id !== reward.id));
      this.toasts.success(this.t('admin.progression.rewardDeleted'));
      this.changed.emit();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected openCopyDialog(): void {
    this.copyFrom.set('');
  }

  protected async confirmCopy(submit: SubmitEvent): Promise<void> {
    submit.preventDefault();
    const from = Number(this.copyFrom());
    const seasonId = this.seasonId();
    if (!from || seasonId === null) {
      return;
    }
    this.saving.set(true);
    try {
      const rows = await firstValueFrom(
        this.api.post<PassReward[]>(`api/progression/seasons/${seasonId}/rewards/copy`, {
          from_season_id: from,
        }),
      );
      this.copyFrom.set(null);
      if (Array.isArray(rows)) {
        this.rewards.set(rows);
      } else {
        await this.loadRewards();
      }
      this.toasts.success(this.t('admin.progression.rewardsCopied'));
      this.changed.emit();
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }
}
