import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type {
  AttackerStyle,
  ScenarioDeclaredCast,
  ScenarioDefinition,
} from '../../../core/models/api.models';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../../../shared/components/icon/icon';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../../shared/components/searchable-select/searchable-select';
import { Select, type SelectOption } from '../../../shared/components/select/select';
import type { GroupedSpellOptions } from './scenario-timeline';

/** One group's unit instances, ready to render as a group of target options. */
export interface UnitOptionGroup {
  readonly groupLabel: string;
  readonly ids: readonly string[];
}

/**
 * The cast timeline as a table: one row per cast, every field a labelled control
 * (`app-select`, `app-searchable-select` for the grouped spell and multi-target pickers).
 *
 * The visual timeline is the default view, but this stays the exact alternative for editing many
 * casts at once and for anyone driving the page from the keyboard or a screen reader — a table of
 * labelled inputs needs no drag gesture and no spatial reasoning to operate.
 *
 * Presentational: it never mutates the definition, it emits the patch it would like applied.
 */
@Component({
  selector: 'app-cast-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, SearchableSelect, Select],
  template: `
    <div class="overflow-x-auto">
      <table class="table">
        <thead>
          <tr>
            <th class="text-left">{{ t('tests.caster') }}</th>
            <th class="text-left">{{ t('tests.spellId') }}</th>
            <th class="text-right">{{ t('tests.castAt') }}</th>
            <th class="text-left">{{ t('tests.targets') }}</th>
            <th class="text-left">{{ t('tests.attackerStyle') }}</th>
            <th class="text-center">{{ t('common.actions') }}</th>
          </tr>
        </thead>
        <tbody>
          @for (cast of definition().casts; track $index; let i = $index) {
            <tr [class.row--selected]="i === selectedIndex()" (focusin)="selected.emit(i)">
              <td>
                <app-select
                  size="sm"
                  [ariaLabel]="t('tests.caster')"
                  [options]="casterOptions()"
                  [value]="cast.caster_group_id"
                  [disabled]="!canManage()"
                  (valueChange)="onCaster(i, $event)"
                />
              </td>
              <td>
                @if (spellOptionsFor(cast.caster_group_id).length > 0) {
                  <app-searchable-select
                    [ariaLabel]="t('tests.spellId')"
                    [options]="spellSelectOptionsFor(cast.caster_group_id)"
                    [value]="cast.spell_id"
                    [emptyLabel]="t('tests.pickSpell')"
                    [searchPlaceholder]="t('common.search')"
                    [noMatchesLabel]="t('picker.noMatches')"
                    [emptyOptionsLabel]="t('picker.empty')"
                    [clearLabel]="t('picker.clear')"
                    [disabled]="!canManage()"
                    (valueChange)="onSpellValue(i, $event)"
                  />
                } @else {
                  <input
                    class="input input--sm font-mono"
                    type="text"
                    placeholder="SPELL_ID"
                    [value]="cast.spell_id"
                    [disabled]="!canManage()"
                    (change)="onSpell(i, $event)"
                  />
                }
              </td>
              <td class="text-right">
                <input
                  class="input input--sm text-right"
                  type="number"
                  step="0.1"
                  min="0"
                  [value]="cast.cast_at"
                  [disabled]="!canManage()"
                  (change)="onCastAt(i, $event)"
                />
              </td>
              <td>
                <app-searchable-select
                  [multiple]="true"
                  [ariaLabel]="t('tests.targets')"
                  [options]="targetOptions()"
                  [values]="cast.target_ids"
                  [emptyLabel]="t('common.none')"
                  [searchPlaceholder]="t('common.search')"
                  [noMatchesLabel]="t('picker.noMatches')"
                  [emptyOptionsLabel]="t('picker.empty')"
                  [clearLabel]="t('picker.clear')"
                  [disabled]="!canManage()"
                  (valuesChange)="onTargets(i, $event)"
                />
              </td>
              <td>
                <app-select
                  size="sm"
                  [ariaLabel]="t('tests.attackerStyle')"
                  [options]="attackerStyleOptions()"
                  [value]="cast.attacker_style ?? 'melee'"
                  [disabled]="!canManage()"
                  (valueChange)="onAttackerStyle(i, $event)"
                />
              </td>
              <td class="text-center">
                @if (canManage()) {
                  <button type="button" class="btn btn--ghost btn--sm" (click)="removed.emit(i)">
                    <app-icon name="close" size="0.75rem" />
                  </button>
                }
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
    .row--selected > td {
      background-color: var(--color-primary-container);
    }
  `,
})
export class CastTable {
  private readonly translate = inject(TranslateService);

  readonly definition = input.required<ScenarioDefinition>();
  /** `group id -> its weapon's abilities, grouped by slot`. Empty for a group with no weapon. */
  readonly spellOptionsByGroup = input<Record<string, GroupedSpellOptions[]>>({});
  readonly unitOptions = input<readonly UnitOptionGroup[]>([]);
  readonly canManage = input(false);
  readonly selectedIndex = input<number | null>(null);

  readonly patched = output<{ index: number; patch: Partial<ScenarioDeclaredCast> }>();
  readonly removed = output<number>();
  readonly selected = output<number>();

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly casterOptions = computed<SelectOption[]>(() =>
    this.definition().groups.map((group) => ({ value: group.id, label: `${group.label} (${group.id})` })),
  );

  protected readonly attackerStyleOptions = computed<SelectOption[]>(() => [
    { value: 'melee', label: this.t('tests.melee') },
    { value: 'ranged', label: this.t('tests.ranged') },
    { value: 'mounted', label: this.t('tests.mounted') },
  ]);

  /** `group id -> its abilities` as searchable options, the slot as the option group. */
  protected readonly spellSelectOptions = computed<Record<string, SearchableSelectOption[]>>(() => {
    const byGroup: Record<string, SearchableSelectOption[]> = {};
    for (const [groupId, slots] of Object.entries(this.spellOptionsByGroup())) {
      byGroup[groupId] = slots.flatMap((slot) =>
        slot.options.map((option) => ({ id: option.value, label: option.label, group: slot.group })),
      );
    }
    return byGroup;
  });

  protected readonly targetOptions = computed<SearchableSelectOption[]>(() =>
    this.unitOptions().flatMap((unitGroup) =>
      unitGroup.ids.map((id) => ({ id, label: id, group: unitGroup.groupLabel })),
    ),
  );

  protected spellSelectOptionsFor(groupId: string): SearchableSelectOption[] {
    return this.spellSelectOptions()[groupId] ?? [];
  }

  protected spellOptionsFor(groupId: string): readonly GroupedSpellOptions[] {
    return this.spellOptionsByGroup()[groupId] ?? [];
  }

  protected onCaster(index: number, groupId: string): void {
    this.patched.emit({ index, patch: { caster_group_id: groupId } });
  }

  protected onSpell(index: number, event: Event): void {
    this.onSpellValue(index, (event.target as HTMLInputElement).value);
  }

  protected onSpellValue(index: number, spellId: string): void {
    this.patched.emit({ index, patch: { spell_id: spellId.trim() } });
  }

  protected onCastAt(index: number, event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.patched.emit({ index, patch: { cast_at: Math.max(0, value || 0) } });
  }

  protected onTargets(index: number, targetIds: string[]): void {
    this.patched.emit({ index, patch: { target_ids: targetIds } });
  }

  protected onAttackerStyle(index: number, style: string): void {
    this.patched.emit({ index, patch: { attacker_style: style as AttackerStyle } });
  }
}
