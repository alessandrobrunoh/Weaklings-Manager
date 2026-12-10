import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  forwardRef,
  input,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR } from '@angular/forms';

import { Calendar } from '../date-input/calendar';
import { clamp, nowTime, parseIsoDate, parseTime, splitDateTime, toTime, todayIso } from '../date-input/date-utils';
import { PickerBase } from '../date-input/picker-base';
import { Icon } from '../icon/icon';
import { TimeColumns, type TimePick } from '../time-input/time-columns';

/**
 * Custom date-and-time field: one trigger that opens a popover with the month calendar and the
 * hour/minute columns side by side. Replaces `<input type="datetime-local">`.
 * Value format `YYYY-MM-DDTHH:mm` in local time (exactly what `datetime-local` produced), or `''`.
 *
 * Picking a day keeps the chosen time (or starts from the current time rounded down to
 * `stepMinutes`); picking a time without a day uses today. The result is clamped into
 * `min`/`max`. The popover stays open until "Done", Escape or a click outside.
 *
 * @example
 * ```html
 * <label class="label" for="starts">Starts</label>
 * <app-datetime-input inputId="starts" required [value]="startsAt()" (valueChange)="startsAt.set($event)" />
 * ```
 */
@Component({
  selector: 'app-datetime-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Calendar, Icon, TimeColumns],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DateTimeInput), multi: true }],
  host: {
    class: 'app-datetime-input',
    '(document:pointerdown)': 'onDocumentPointer($event)',
    '(keydown)': 'onHostKeydown($event)',
    '(focusout)': 'onHostFocusout($event)',
  },
  styleUrl: '../date-input/picker.css',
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
        [attr.aria-label]="t('ui.datePicker.chooseDateTime')"
      >
        <div class="picker__body">
          <app-calendar [value]="parts().date" [min]="bounds().minDate" [max]="bounds().maxDate" (pick)="onDate($event)" />
          <app-time-columns
            [value]="parts().time"
            [stepMinutes]="stepMinutes()"
            [min]="timeBounds().min"
            [max]="timeBounds().max"
            (pick)="onTime($event)"
          />
        </div>
        <div class="picker__footer">
          <button type="button" class="btn btn--ghost btn--sm" (click)="pickToday()">
            {{ t('ui.datePicker.today') }}
          </button>
          <div class="picker__footer-end">
            @if (!required() && current()) {
              <button type="button" class="btn btn--ghost btn--sm" (click)="clear()">
                {{ t('ui.datePicker.clear') }}
              </button>
            }
            <button #done type="button" class="btn btn--primary btn--sm" (click)="closePanel(true)">
              {{ t('ui.datePicker.done') }}
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class DateTimeInput extends PickerBase {
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly doneButton = viewChild<ElementRef<HTMLButtonElement>>('done');
  private readonly calendar = viewChild(Calendar);
  private readonly columns = viewChild(TimeColumns);

  /** Minute granularity of the minute column. */
  readonly stepMinutes = input(5);

  protected override readonly panelWidthPx = 440;

  protected readonly parts = computed(() => splitDateTime(this.current()));

  protected readonly bounds = computed(() => {
    const min = splitDateTime(this.min());
    const max = splitDateTime(this.max());
    return {
      minDate: min.date,
      maxDate: max.date,
      min: min.date ? `${min.date}T${min.time || '00:00'}` : '',
      max: max.date ? `${max.date}T${max.time || '23:59'}` : '',
    };
  });

  /** Time limits only apply on the first and last allowed day. */
  protected readonly timeBounds = computed(() => {
    const date = this.parts().date;
    const min = splitDateTime(this.min());
    const max = splitDateTime(this.max());
    return {
      min: date && date === min.date ? min.time : '',
      max: date && date === max.date ? max.time : '',
    };
  });

  protected readonly clearable = computed(() => !!this.current() && !this.required() && !this.isDisabled());

  protected readonly display = computed(() => {
    const { date, time } = this.parts();
    const day = parseIsoDate(date);
    if (!day) return '';
    const clock = parseTime(time);
    const locale = this.locale();
    if (!clock) {
      return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
        new Date(Date.UTC(day.year, day.month - 1, day.day)),
      );
    }
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(day.year, day.month - 1, day.day, clock.hour, clock.minute)),
    );
  });

  protected onDate(date: string): void {
    this.setValue(date, this.parts().time || this.defaultTime());
    this.columns()?.focusHours();
  }

  protected onTime(pick: TimePick): void {
    const date = this.parts().date || clamp(todayIso(), this.bounds().minDate, this.bounds().maxDate);
    this.setValue(date, pick.time);
    if (pick.part === 'hour') {
      this.columns()?.focusMinutes();
    } else {
      this.doneButton()?.nativeElement.focus();
    }
  }

  protected pickToday(): void {
    // The calendar follows the value, so it jumps to today's month on its own.
    this.setValue(todayIso(), this.parts().time || this.defaultTime());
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

  private setValue(date: string, time: string): void {
    const { min, max } = this.bounds();
    this.commit(clamp(`${date}T${time}`, min, max));
  }

  /** The current time rounded down to the minute step. */
  private defaultTime(): string {
    const now = parseTime(nowTime());
    if (!now) return '00:00';
    const step = Math.min(60, Math.max(1, Math.floor(Number(this.stepMinutes()) || 5)));
    return toTime(now.hour, Math.floor(now.minute / step) * step);
  }
}
