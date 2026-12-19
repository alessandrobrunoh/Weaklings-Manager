import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { ChoiceGroup, type ChoiceOption } from '../../shared/components/choice-group/choice-group';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import {
  ALWAYS_AUTOMATIC_KINDS,
  AUTO_APPLY_KINDS,
  type RewardDelivery,
} from './progression-admin.models';

/** What the system does on its own for each kind that can be automatic. */
const AUTOMATIC_HINTS: Readonly<Record<string, TranslationKey>> = {
  title: 'admin.progression.deliveryAutoTitle',
  discord_role: 'admin.progression.deliveryAutoRole',
  silver: 'admin.progression.deliveryAutoSilver',
};

/**
 * Delivery of a Guild Pass or season-end reward. Titles, Discord roles, regears and silver offer a
 * Manual / Automatic choice; buffs and achievements are always automatic and every other kind is
 * always manual, so those read as a fixed chip. The hint under it says what happens for the kind.
 */
@Component({
  selector: 'app-reward-delivery-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChoiceGroup, StatusChip],
  template: `
    <div class="grid content-start gap-1.5">
      <span [id]="fieldId() + '-label'" class="label">{{
        t('admin.progression.rewardDelivery')
      }}</span>
      @if (selectable()) {
        <app-choice-group
          [options]="options()"
          [value]="delivery()"
          [ariaLabel]="t('admin.progression.rewardDelivery')"
          (valueChange)="pick($event)"
        />
      } @else {
        <span>
          @if (effective() === 'automatic') {
            <app-status-chip
              value="automatic"
              toneOverride="info"
              [label]="t('admin.progression.rewardAutomatic')"
            />
          } @else {
            <app-status-chip value="manual" [label]="t('admin.progression.rewardManual')" />
          }
        </span>
      }
      <span [id]="fieldId() + '-hint'" class="hint">{{ hint() }}</span>
    </div>
  `,
})
export class RewardDeliveryField {
  private readonly translate = inject(TranslateService);

  /** Reward kind being edited. */
  readonly kind = input.required<string>();
  /** Chosen delivery; only meaningful for the kinds that offer the choice. */
  readonly delivery = input.required<RewardDelivery>();
  /** Number of regears a `regear` reward credits. */
  readonly quantity = input(1);
  /** Prefix of the label and hint ids. */
  readonly fieldId = input('reward-delivery');
  /** Hint when an officer hands the reward over. */
  readonly manualHint = input.required<TranslationKey>();
  /** Hint for the kinds that are always automatic (buffs, achievements). */
  readonly alwaysAutomaticHint = input.required<TranslationKey>();
  /** Hint overrides for manual delivery of one kind (silver is paid even when manual). */
  readonly manualHints = input<Readonly<Record<string, TranslationKey>>>({});

  readonly deliveryChange = output<RewardDelivery>();

  protected readonly selectable = computed(() => AUTO_APPLY_KINDS.includes(this.kind()));

  /** What the backend will store for the current kind. */
  protected readonly effective = computed<RewardDelivery>(() => {
    if (this.selectable()) {
      return this.delivery();
    }
    return ALWAYS_AUTOMATIC_KINDS.includes(this.kind()) ? 'automatic' : 'manual';
  });

  protected readonly options = computed<readonly ChoiceOption[]>(() => [
    { id: 'manual', label: this.t('admin.progression.rewardManual') },
    { id: 'automatic', label: this.t('admin.progression.rewardAutomatic') },
  ]);

  protected readonly hint = computed(() => {
    const kind = this.kind();
    if (!this.selectable()) {
      return this.t(
        this.effective() === 'automatic' ? this.alwaysAutomaticHint() : this.manualHint(),
      );
    }
    if (this.delivery() === 'manual') {
      return this.t(this.manualHints()[kind] ?? this.manualHint());
    }
    if (kind === 'regear') {
      const count = Math.max(1, Math.trunc(this.quantity()) || 1);
      return this.t(
        count === 1
          ? 'admin.progression.deliveryAutoRegear.one'
          : 'admin.progression.deliveryAutoRegear.other',
        { count },
      );
    }
    return this.t(AUTOMATIC_HINTS[kind] ?? this.manualHint());
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected pick(value: string): void {
    this.deliveryChange.emit(value === 'automatic' ? 'automatic' : 'manual');
  }
}
