import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  forwardRef,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';

import { Icon } from '../icon/icon';
import { Calendar } from './calendar';
import { clamp, inRange, isIsoDate, isoDateToUtc, todayIso } from './date-utils';
import { PickerBase } from './picker-base';

/**
 * Custom date field: a trigger styled like the app's inputs that opens a popover calendar.
 * Replaces `<input type="date">`. Value format `YYYY-MM-DD` (or `''`).
 *
 * The date is displayed with the active UI locale; weeks start on Monday except for `en-US`.
 * Works with `[value]` / `(valueChange)` and with Angular forms (`ControlValueAccessor`).
 *
 * @example
 * ```html
 * <label class="label" for="from">From</label>
 * <app-date-input inputId="from" [value]="from()" [max]="to()" (valueChange)="from.set($event)" />
 * ```
 */
@Component({
  selector: 'app-date-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Calendar, Icon],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DateInput), multi: true }],
  host: {
    class: 'app-date-input',
    '(document:pointerdown)': 'onDocumentPointer($event)',
    '(keydown)': 'onHostKeydown($event)',
    '(focusout)': 'onHostFocusout($event)',
  },
  styleUrl: './picker.css',
  template: `
    <div class="picker__field" [class.picker__field--clearable]="clearable()">
      <button
        #trigger
        type="button"
        class="input picker__trigger"
        [class.input--sm]="size() === 'sm'"
        data-picker-trigger
        [id]="triggerId()"
        [disabled]="isDisabled()"
        aria-haspopup="dialog"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="open() ? panelId : null"
        [attr.aria-label]="ariaLabel() || null"
        [attr.aria-labelledby]="ariaLabelledBy() || null"
        [attr.aria-describedby]="describedBy()"
        [attr.aria-required]="required() ? 'true' : null"
        [attr.aria-invalid]="invalid() ? 'true' : null"
        (click)="togglePanel()"
        (keydown)="onTriggerKeydown($event)"
      >
        <app-icon class="picker__icon" name="calendar" size="1rem" />
        <span class="picker__value" [id]="valueId">
          @if (display()) {
            {{ display() }}
          } @else {
            <span class="picker__placeholder">{{ placeholder() }}</span>
          }
        </span>
      </button>
      @if (clearable()) {
        <button type="button" class="picker__clear" [attr.aria-label]="t('ui.datePicker.clear')" (click)="clear()">
          <app-icon name="close" size="0.875rem" />
        </button>
      }
    </div>
    <input
      class="picker__ghost"
      tabindex="-1"
      aria-hidden="true"
      [required]="required()"
      [value]="current()"
      (invalid)="$event.preventDefault()"
    />
    @if (open()) {
      <div
        class="picker__panel"
        role="dialog"
        [id]="panelId"
        [class.picker__panel--end]="alignEnd()"
        [attr.aria-label]="t('ui.datePicker.chooseDate')"
      >
        <app-calendar [value]="selectedDate()" [min]="minDate()" [max]="maxDate()" (pick)="choose($event)" />
        <div class="picker__footer">
          <button type="button" class="btn btn--ghost btn--sm" [disabled]="!todayAllowed()" (click)="choose(today)">
            {{ t('ui.datePicker.today') }}
          </button>
          @if (!required() && current()) {
            <button type="button" class="btn btn--ghost btn--sm" (click)="clear()">
              {{ t('ui.datePicker.clear') }}
            </button>
          }
        </div>
      </div>
    }
  `,
})
export class DateInput extends PickerBase {
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly calendar = viewChild(Calendar);

  protected override readonly panelWidthPx = 312;
  protected readonly today = todayIso();

  protected readonly selectedDate = computed(() => (isIsoDate(this.current()) ? this.current() : ''));
  protected readonly minDate = computed(() => (isIsoDate(this.min()) ? this.min() : ''));
  protected readonly maxDate = computed(() => (isIsoDate(this.max()) ? this.max() : ''));
  protected readonly todayAllowed = computed(() => inRange(this.today, this.minDate(), this.maxDate()));
  protected readonly clearable = computed(() => !!this.current() && !this.required() && !this.isDisabled());

  protected readonly display = computed(() => {
    const value = this.selectedDate();
    if (!value) return '';
    return new Intl.DateTimeFormat(this.locale(), { dateStyle: 'medium', timeZone: 'UTC' }).format(
      isoDateToUtc(value),
    );
  });

  protected choose(iso: string): void {
    if (!isIsoDate(iso)) return;
    this.commit(clamp(iso, this.minDate(), this.maxDate()));
    this.closePanel(true);
  }

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.openPanel();
    }
  }

  protected override focusTrigger(): void {
    this.trigger().nativeElement.focus();
  }

  protected override focusPanel(): void {
    this.calendar()?.focusActive();
  }
}
