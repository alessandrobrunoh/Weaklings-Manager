import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { RegearSettingsView, UpdateRegearSettingsRequest } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { albionEquipmentIconUrl } from '../../shared/data/albion-equipment-catalog';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import { Select, type SelectOption } from '../../shared/components/select/select';
import { ECONOMY_PAGE_STYLES } from './economy-page.styles';

const PRICING_LOCATIONS = [
  'Caerleon',
  'Bridgewatch',
  'Fort Sterling',
  'Lymhurst',
  'Martlock',
  'Thetford',
  'Brecilien',
] as const;

interface SlotBit {
  readonly key: string;
  readonly bit: number;
  readonly labelKey: TranslationKey;
  /** A representative item, only for the tile's picture. */
  readonly sample: string;
}

/** AlbionBB Equipment JSON keys that map to a BuildSlot. */
const SLOT_BITS: readonly SlotBit[] = [
  { key: 'weapon', bit: 1 << 0, labelKey: 'admin.regears.slot.weapon', sample: 'T8_MAIN_ARCANESTAFF' },
  { key: 'off_hand', bit: 1 << 1, labelKey: 'admin.regears.slot.off_hand', sample: 'T8_OFF_SHIELD' },
  { key: 'head', bit: 1 << 2, labelKey: 'admin.regears.slot.head', sample: 'T8_HEAD_PLATE_SET1' },
  { key: 'armor', bit: 1 << 3, labelKey: 'admin.regears.slot.armor', sample: 'T8_ARMOR_PLATE_SET1' },
  { key: 'shoes', bit: 1 << 4, labelKey: 'admin.regears.slot.shoes', sample: 'T8_SHOES_CLOTH_SET1' },
  { key: 'cape', bit: 1 << 5, labelKey: 'admin.regears.slot.cape', sample: 'T8_CAPE' },
  { key: 'bag', bit: 1 << 6, labelKey: 'admin.regears.slot.bag', sample: 'T8_BAG' },
  { key: 'potion', bit: 1 << 7, labelKey: 'admin.regears.slot.potion', sample: 'T6_POTION_HEAL' },
  { key: 'food', bit: 1 << 8, labelKey: 'admin.regears.slot.food', sample: 'T8_MEAL_OMELETTE' },
  { key: 'mount', bit: 1 << 9, labelKey: 'admin.regears.slot.mount', sample: 'T8_MOUNT_ARMORED_HORSE' },
];

type NumberField = 'weekly_request_topup_amount' | 'weekly_request_cap' | 'bonus_request_cap';

/** The request-pool rows, in the order the card lists them. */
const POOL_FIELDS: ReadonlyArray<{ field: NumberField; id: string; labelKey: TranslationKey; helpKey: TranslationKey }> = [
  {
    field: 'weekly_request_topup_amount',
    id: 'regear-topup',
    labelKey: 'admin.regears.weeklyTopup',
    helpKey: 'admin.regears.topupHelp',
  },
  {
    field: 'weekly_request_cap',
    id: 'regear-cap',
    labelKey: 'admin.regears.weeklyCap',
    helpKey: 'admin.regears.capHelp',
  },
  {
    field: 'bonus_request_cap',
    id: 'regear-bonus',
    labelKey: 'admin.regears.bonusCap',
    helpKey: 'admin.regears.bonusHelp',
  },
];

/**
 * Guild-wide regear caps, pricing city, and reimbursable equipment slots.
 *
 * Moved out of the member-facing regears page so officers adjudicate deaths
 * there and admins tune the knobs here (`regear.settings.manage`). One form,
 * saved by the header's primary action.
 */
@Component({
  selector: 'app-admin-regears',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorState, Icon, Loading, PageHeader, PageStack, Select],
  styles: [COMPACT_FEATURE_STYLES, ECONOMY_PAGE_STYLES, `
    .regear-form {
      display: grid;
      gap: var(--section-gap);
      min-inline-size: 0;
    }
    .regear-slots {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
      gap: 0.75rem;
      padding: 0.5rem 0 1.25rem;
    }
    .regear-slot {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.625rem;
      padding: 1rem 0.5rem;
      border: 1px solid transparent;
      border-radius: var(--radius-lg);
      background: var(--color-surface-muted);
      color: var(--color-text);
      font-size: var(--ui-text-sm);
      font-weight: 600;
      text-align: center;
      cursor: pointer;
      transition: background-color var(--motion-fast), border-color var(--motion-fast);
    }
    .regear-slot:hover {
      border-color: var(--color-border-strong);
    }
    .regear-slot--on {
      border-color: color-mix(in oklab, var(--color-success) 34%, transparent);
      background: color-mix(in oklab, var(--color-success) 6%, transparent);
    }
    .regear-slot:has(input:focus-visible) {
      outline: var(--focus-ring);
      outline-offset: var(--focus-ring-offset);
    }
    .regear-slot__icon {
      inline-size: 3rem;
      block-size: 3rem;
      border-radius: var(--radius-md);
      object-fit: cover;
    }
    .regear-slot__box {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: 1.25rem;
      block-size: 1.25rem;
      border: 2px solid var(--color-text-muted);
      border-radius: var(--radius-badges);
      color: var(--color-bg);
    }
    .regear-slot--on .regear-slot__box {
      border-color: var(--color-success);
      background: var(--color-success);
    }
    @media (prefers-reduced-motion: reduce) {
      .regear-slot {
        transition: none;
      }
    }
  `],
  template: `
    <app-page-header [title]="t('admin.regears.title')" [subtitle]="t('admin.regears.hint')">
      @if (settings()) {
        <button type="submit" form="regear-form" class="btn btn--primary" [disabled]="saving()">
          <app-icon name="check" size="1rem" />
          {{ t('common.save') }}
        </button>
      }
    </app-page-header>

    <app-page-stack>
      @if (loading()) {
        <app-loading variant="detail" [label]="t('common.loading')" />
      } @else if (settings(); as s) {
        <form id="regear-form" class="regear-form" (submit)="onSubmit($event)">
          <section class="card eco-card" aria-labelledby="regear-pools-title">
            <header class="eco-card__head">
              <h2 class="eco-card__title" id="regear-pools-title">{{ t('admin.regears.sectionPools') }}</h2>
            </header>
            @for (pool of poolFields; track pool.field) {
              <div class="eco-row">
                <div class="eco-row__text">
                  <label class="eco-row__label" [for]="pool.id">{{ t(pool.labelKey) }}</label>
                  <p class="eco-row__hint" [id]="pool.id + '-hint'">{{ t(pool.helpKey) }}</p>
                </div>
                <input
                  class="input eco-row__control num"
                  type="number"
                  min="0"
                  [id]="pool.id"
                  [attr.aria-describedby]="pool.id + '-hint'"
                  [value]="s[pool.field]"
                  (input)="updateNumber(pool.field, $event)"
                />
              </div>
            }
          </section>

          <section class="card eco-card" aria-labelledby="regear-pricing-title">
            <header class="eco-card__head">
              <h2 class="eco-card__title" id="regear-pricing-title">{{ t('admin.regears.sectionPricing') }}</h2>
            </header>
            <div class="eco-row">
              <div class="eco-row__text">
                <span class="eco-row__label" id="regear-location-label">{{ t('admin.regears.pricingLocation') }}</span>
                <p class="eco-row__hint" id="regear-location-hint">{{ t('admin.regears.pricingLocationHelp') }}</p>
              </div>
              <div class="eco-row__control eco-row__control--wide">
                <app-select
                  ariaLabelledBy="regear-location-label"
                  ariaDescribedBy="regear-location-hint"
                  [options]="locationOptions"
                  [value]="s.pricing_location"
                  (valueChange)="setField('pricing_location', $event)"
                />
              </div>
            </div>
            <div class="eco-row">
              <div class="eco-row__text">
                <span class="eco-row__label" id="regear-fallback-label">{{ t('admin.regears.pricingFallback') }}</span>
                <p class="eco-row__hint" id="regear-fallback-hint">{{ t('admin.regears.pricingFallbackHelp') }}</p>
              </div>
              <div class="eco-row__control eco-row__control--wide">
                <app-select
                  ariaLabelledBy="regear-fallback-label"
                  ariaDescribedBy="regear-fallback-hint"
                  [options]="fallbackOptions()"
                  [value]="s.pricing_fallback_strategy"
                  (valueChange)="setField('pricing_fallback_strategy', $event)"
                />
              </div>
            </div>
          </section>

          <section
            class="card eco-card"
            role="group"
            aria-labelledby="regear-slots-title"
            aria-describedby="regear-slots-hint"
          >
            <header class="eco-card__head">
              <h2 class="eco-card__title" id="regear-slots-title">{{ t('admin.regears.sectionSlots') }}</h2>
              <p class="eco-card__hint" id="regear-slots-hint">
                {{ t('admin.regears.slotsHelp') }} · {{ enabledSlotsLabel(s.enabled_slots_mask) }}
              </p>
            </header>
            <div class="regear-slots">
              @for (slot of slotBits; track slot.key) {
                @let on = isSlotEnabled(s.enabled_slots_mask, slot.bit);
                <label class="regear-slot" [class.regear-slot--on]="on">
                  <input
                    class="sr-only"
                    type="checkbox"
                    [id]="'regear-slot-' + slot.key"
                    [checked]="on"
                    (change)="onSlotChange(slot.bit, $event)"
                  />
                  <img class="regear-slot__icon" [src]="slotIcon(slot)" alt="" width="48" height="48" loading="lazy" />
                  <span>{{ t(slot.labelKey) }}</span>
                  <span class="regear-slot__box" aria-hidden="true">
                    @if (on) {
                      <app-icon name="check" size="0.875rem" />
                    }
                  </span>
                </label>
              }
            </div>
          </section>
        </form>
      } @else {
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      }
    </app-page-stack>
  `,
})
export class AdminRegears {
  private readonly api = inject(ApiService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  protected readonly locationOptions: readonly SelectOption[] = PRICING_LOCATIONS.map((loc) => ({
    value: loc,
    label: loc,
  }));
  protected readonly fallbackOptions = computed<readonly SelectOption[]>(() => [
    { value: 'cheapest_any', label: this.t('admin.regears.cheapestAny') },
    { value: 'strict', label: this.t('admin.regears.strict') },
  ]);
  protected readonly slotBits = SLOT_BITS;
  protected readonly poolFields = POOL_FIELDS;

  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly settings = signal<RegearSettingsView | null>(null);
  private readonly draft = signal<UpdateRegearSettingsRequest>({});

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
  }

  protected isSlotEnabled(mask: number, bit: number): boolean {
    return (mask & bit) !== 0;
  }

  protected slotIcon(slot: SlotBit): string {
    return albionEquipmentIconUrl(slot.sample, 1);
  }

  /** "3 / 10" style count of the paid slots. */
  protected enabledSlotsLabel(mask: number): string {
    let count = 0;
    for (const slot of this.slotBits) {
      if ((mask & slot.bit) !== 0) {
        count++;
      }
    }
    return `${count} / ${this.slotBits.length}`;
  }

  protected onSlotChange(bit: number, event: Event): void {
    this.toggleSlot(bit, (event.target as HTMLInputElement).checked);
  }

  protected toggleSlot(bit: number, checked: boolean): void {
    const current = this.settings();
    if (!current) {
      return;
    }
    const newMask = checked ? current.enabled_slots_mask | bit : current.enabled_slots_mask & ~bit;
    this.settings.set({ ...current, enabled_slots_mask: newMask });
    this.draft.update((draft) => ({ ...draft, enabled_slots_mask: newMask }));
  }

  protected updateNumber(field: NumberField, event: Event): void {
    this.setField(field, Number((event.target as HTMLInputElement).value));
  }

  protected setField(
    field: keyof UpdateRegearSettingsRequest,
    next: number | string,
  ): void {
    const current = this.settings();
    if (!current) {
      return;
    }
    this.settings.set({ ...current, [field]: next });
    this.draft.update((draft) => ({ ...draft, [field]: next }));
  }

  protected async onSubmit(event: Event): Promise<void> {
    event.preventDefault();
    const draft = this.draft();
    if (Object.keys(draft).length === 0) {
      this.toasts.info(this.t('admin.regears.noChanges'));
      return;
    }
    this.saving.set(true);
    try {
      const updated = await firstValueFrom(
        this.api.put<RegearSettingsView>('api/regear/settings', draft),
      );
      this.settings.set(updated);
      this.draft.set({});
      this.toasts.success(this.t('admin.regears.saved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    try {
      const settings = await firstValueFrom(
        this.api.get<RegearSettingsView>('api/regear/settings'),
      );
      this.settings.set(settings);
      this.draft.set({});
    } catch (error) {
      this.settings.set(null);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.loading.set(false);
    }
  }
}
