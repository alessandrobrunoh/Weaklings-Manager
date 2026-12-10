import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  forwardRef,
  input,
  linkedSignal,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';

import { PickerBase } from '../date-input/picker-base';
import { inRange, normalizeTypedTime, parseTime } from '../date-input/date-utils';
import { Icon } from '../icon/icon';
import { TimeColumns, type TimePick } from './time-columns';

/**
 * Custom time field: a text box that accepts typed `HH:mm` plus a clock button that opens hour and
 * minute columns. Replaces `<input type="time">`. Value format `HH:mm` (24 hour) or `''`.
 *
 * Typed text is normalised on blur or Enter (`930`, `9:30` and `9.30` all become `09:30`); text
 * that is not a valid time, or falls outside `min`/`max`, reverts to the last valid value.
 * Alt+ArrowDown (or ArrowDown) in the text box opens the columns.
 *
 * @example
 * ```html
 * <label class="label" for="start">Start</label>
 * <app-time-input inputId="start" [stepMinutes]="15" formControlName="start" />
 * ```
 */
@Component({
  selector: 'app-time-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, TimeColumns],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => TimeInput), multi: true }],
  host: {
    class: 'app-time-input',
    '(document:pointerdown)': 'onDocumentPointer($event)',
    '(keydown)': 'onHostKeydown($event)',
    '(focusout)': 'onHostFocusout($event)',
  },
  styleUrl: '../date-input/picker.css',
  template: `
    <div class="picker__field" [class.picker__field--clearable]="clearable()">
      <button
        type="button"
        class="picker__open"
        aria-haspopup="dialog"
        [attr.aria-label]="t('ui.datePicker.chooseTime')"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="open() ? panelId : null"
        [disabled]="isDisabled()"
        (click)="togglePanel()"
      >
        <app-icon name="clock" size="1rem" />
      </button>
      <input
        #text
        data-picker-trigger
        class="input picker__text"
        [class.input--sm]="size() === 'sm'"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        maxlength="5"
        [id]="triggerId()"
        [value]="draft()"
        [placeholder]="placeholder() || t('ui.datePicker.timePlaceholder')"
        [disabled]="isDisabled()"
        [required]="required()"
        [attr.aria-label]="ariaLabel() || null"
        [attr.aria-labelledby]="ariaLabelledBy() || null"
        [attr.aria-describedby]="ariaDescribedBy() || null"
        [attr.aria-invalid]="invalid() ? 'true' : null"
        (input)="onTextInput($event)"
        (blur)="commitTyped($event)"
        (keydown)="onTextKeydown($event)"
      />
      @if (clearable()) {
        <button type="button" class="picker__clear" [attr.aria-label]="t('ui.datePicker.clear')" (click)="clear()">
          <app-icon name="close" size="0.875rem" />
        </button>
      }
    </div>
    @if (open()) {
      <div
        class="picker__panel"
        role="dialog"
        [id]="panelId"
        [class.picker__panel--end]="alignEnd()"
        [attr.aria-label]="t('ui.datePicker.chooseTime')"
      >
        <app-time-columns
          [value]="selectedTime()"
          [stepMinutes]="stepMinutes()"
          [min]="minTime()"
          [max]="maxTime()"
          (pick)="onPick($event)"
        />
        @if (!required() && current()) {
          <div class="picker__footer">
            <button type="button" class="btn btn--ghost btn--sm picker__footer-end" (click)="clear()">
              {{ t('ui.datePicker.clear') }}
            </button>
          </div>
        }
      </div>
    }
  `,
})
export class TimeInput extends PickerBase {
  private readonly text = viewChild.required<ElementRef<HTMLInputElement>>('text');
  private readonly columns = viewChild(TimeColumns);

  /** Minute granularity of the minute column. Typed values may still use any minute. */
  readonly stepMinutes = input(5);

  protected override readonly panelWidthPx = 160;

  protected readonly selectedTime = computed(() => (parseTime(this.current()) ? this.current() : ''));
  protected readonly minTime = computed(() => (parseTime(this.min()) ? this.min() : ''));
  protected readonly maxTime = computed(() => (parseTime(this.max()) ? this.max() : ''));
  protected readonly clearable = computed(() => !!this.current() && !this.required() && !this.isDisabled());

  /** What the text box shows: the value, or what is being typed. */
  protected readonly draft = linkedSignal(() => this.selectedTime());

  protected onTextInput(event: Event): void {
    this.draft.set((event.target as HTMLInputElement).value);
  }

  /** Normalises the typed text into the value, or reverts it when it is not an allowed time. */
  protected commitTyped(event?: Event): void {
    const text = this.draft().trim();
    if (!text) {
      this.commit('');
      this.draft.set('');
    } else {
      const time = normalizeTypedTime(text);
      if (time && inRange(time, this.minTime(), this.maxTime())) {
        this.commit(time);
        this.draft.set(time);
      } else {
        this.draft.set(this.selectedTime());
      }
    }
    // The draft can return to the value last rendered within one tick (typed, then reverted),
    // so the [value] binding sees no change; write the box directly.
    const input = event?.target;
    if (input instanceof HTMLInputElement && input.value !== this.draft()) {
      input.value = this.draft();
    }
    this.markTouched();
  }

  protected onTextKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' && !this.open()) {
      event.preventDefault();
      this.commitTyped(event);
      this.openPanel();
    } else if (event.key === 'Enter') {
      this.commitTyped(event);
    }
  }

  protected onPick(pick: TimePick): void {
    this.commit(pick.time);
    this.draft.set(pick.time);
    if (pick.part === 'hour') {
      this.columns()?.focusMinutes();
    } else {
      this.closePanel(true);
    }
  }

  protected override clear(): void {
    this.draft.set('');
    super.clear();
  }

  protected override focusTrigger(): void {
    this.text().nativeElement.focus();
  }

  protected override focusPanel(): void {
    this.columns()?.focusHours();
  }
}
