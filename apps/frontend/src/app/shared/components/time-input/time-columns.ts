import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  viewChildren,
} from '@angular/core';

import { TranslateService } from '../../../core/services/translate.service';
import { clamp, inRange, nowTime, parseTime, toTime } from '../date-input/date-utils';

/** What a {@link TimeColumns} pick changed. */
export interface TimePick {
  /** The resulting `HH:mm`. */
  readonly time: string;
  /** Which column the person used. */
  readonly part: 'hour' | 'minute';
}

interface TimeOption {
  readonly value: number;
  readonly label: string;
  readonly disabled: boolean;
}

/**
 * Hour and minute columns used inside the time and date-time pickers. Internal building block:
 * features use `app-time-input` or `app-datetime-input` instead.
 *
 * Each column is a listbox with one Tab stop. Up/Down move within a column, Home/End jump to its
 * ends, Left/Right switch column, Enter or Space picks the focused option. Options outside
 * `min`/`max` are disabled.
 */
@Component({
  selector: 'app-time-columns',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: flex; gap: 0.375rem; }
    .col { display: grid; gap: 0.25rem; }
    .col__title { font-size: var(--ui-text-xs); font-weight: 600; color: var(--color-text-secondary); text-align: center; }
    .col__list {
      display: flex; flex-direction: column; gap: 1px;
      height: 13.5rem; width: 3.5rem; overflow-y: auto; padding: 0.125rem;
      border: 1px solid var(--color-border); border-radius: var(--radius-inputs);
      background: var(--color-surface-1);
      scrollbar-width: thin;
    }
    .col__option {
      flex: none; width: 100%; min-height: 1.875rem;
      border: 0; border-radius: var(--radius-badges);
      background: transparent; color: var(--color-text);
      font: inherit; font-size: var(--ui-text-sm); font-variant-numeric: tabular-nums;
      cursor: pointer;
    }
    .col__option:hover:not(:disabled) { background: var(--color-surface-hover); }
    .col__option[aria-selected='true'] { background: var(--color-primary); color: var(--color-on-primary); font-weight: 600; }
    .col__option:disabled { opacity: 0.35; cursor: not-allowed; }
    .col__option:focus-visible { outline: var(--focus-ring); outline-offset: -2px; }
  `,
  template: `
    <div class="col">
      <span class="col__title" [id]="hourTitleId">{{ hourLabel() }}</span>
      <div class="col__list" role="listbox" [attr.aria-labelledby]="hourTitleId" (keydown)="onKeydown($event, 'hour')">
        @for (option of hours(); track option.value) {
          <button
            #hour
            type="button"
            class="col__option"
            role="option"
            [attr.data-value]="option.value"
            [attr.aria-selected]="option.value === selectedHour()"
            [attr.tabindex]="option.value === activeHour() ? 0 : -1"
            [disabled]="option.disabled"
            (click)="pickHour(option)"
          >
            {{ option.label }}
          </button>
        }
      </div>
    </div>
    <div class="col">
      <span class="col__title" [id]="minuteTitleId">{{ minuteLabel() }}</span>
      <div class="col__list" role="listbox" [attr.aria-labelledby]="minuteTitleId" (keydown)="onKeydown($event, 'minute')">
        @for (option of minutes(); track option.value) {
          <button
            #minute
            type="button"
            class="col__option"
            role="option"
            [attr.data-value]="option.value"
            [attr.aria-selected]="option.value === selectedMinute()"
            [attr.tabindex]="option.value === activeMinute() ? 0 : -1"
            [disabled]="option.disabled"
            (click)="pickMinute(option)"
          >
            {{ option.label }}
          </button>
        }
      </div>
    </div>
  `,
})
export class TimeColumns {
  private readonly translate = inject(TranslateService);
  private readonly hourButtons = viewChildren<ElementRef<HTMLButtonElement>>('hour');
  private readonly minuteButtons = viewChildren<ElementRef<HTMLButtonElement>>('minute');

  /** Selected `HH:mm`, or `''`. */
  readonly value = input('');
  /** Minute granularity of the minute column (1 to 60). */
  readonly stepMinutes = input(5);
  /** Inclusive lower bound (`HH:mm`) or `''`. */
  readonly min = input('');
  /** Inclusive upper bound (`HH:mm`) or `''`. */
  readonly max = input('');

  readonly pick = output<TimePick>();

  private static nextId = 0;
  private readonly id = ++TimeColumns.nextId;
  protected readonly hourTitleId = `app-time-columns-${this.id}-hour`;
  protected readonly minuteTitleId = `app-time-columns-${this.id}-minute`;

  protected readonly hourLabel = computed(() => this.translate.t('ui.datePicker.hour'));
  protected readonly minuteLabel = computed(() => this.translate.t('ui.datePicker.minute'));

  private readonly parsed = computed(() => parseTime(this.value()));
  protected readonly selectedHour = computed(() => this.parsed()?.hour ?? null);
  protected readonly selectedMinute = computed(() => this.parsed()?.minute ?? null);

  private readonly step = computed(() => {
    const step = Math.floor(Number(this.stepMinutes()) || 5);
    return Math.min(60, Math.max(1, step));
  });

  /** Keyboard position in each column. */
  protected readonly activeHour = linkedSignal(() => {
    const fallback = parseTime(clamp(nowTime(), this.min(), this.max()))?.hour ?? 0;
    return this.selectedHour() ?? fallback;
  });
  protected readonly activeMinute = linkedSignal(() => {
    const step = this.step();
    const minute = this.selectedMinute();
    if (minute !== null && minute % step === 0) return minute;
    return Math.floor((minute ?? 0) / step) * step;
  });

  /** The hour the minute column applies to: the selected one, else the keyboard one. */
  private readonly hourForMinutes = computed(() => this.selectedHour() ?? this.activeHour());

  protected readonly hours = computed<TimeOption[]>(() => {
    const min = this.min();
    const max = this.max();
    return Array.from({ length: 24 }, (_, hour) => ({
      value: hour,
      label: String(hour).padStart(2, '0'),
      disabled: (!!min && toTime(hour, 59) < min) || (!!max && toTime(hour, 0) > max),
    }));
  });

  protected readonly minutes = computed<TimeOption[]>(() => {
    const step = this.step();
    const hour = this.hourForMinutes();
    const min = this.min();
    const max = this.max();
    const options: TimeOption[] = [];
    for (let minute = 0; minute < 60; minute += step) {
      options.push({
        value: minute,
        label: String(minute).padStart(2, '0'),
        disabled: !inRange(toTime(hour, minute), min, max),
      });
    }
    return options;
  });

  /** Focuses the hour column's active option and scrolls both columns to their selection. */
  focusHours(): void {
    this.focusOption('hour');
    this.reveal('minute');
  }

  /** Focuses the minute column's active option. */
  focusMinutes(): void {
    this.focusOption('minute');
  }

  protected pickHour(option: TimeOption): void {
    if (option.disabled) return;
    this.activeHour.set(option.value);
    const minute = this.selectedMinute() ?? 0;
    this.pick.emit({ time: clamp(toTime(option.value, minute), this.min(), this.max()), part: 'hour' });
  }

  protected pickMinute(option: TimeOption): void {
    if (option.disabled) return;
    this.activeMinute.set(option.value);
    const time = toTime(this.hourForMinutes(), option.value);
    this.pick.emit({ time: clamp(time, this.min(), this.max()), part: 'minute' });
  }

  protected onKeydown(event: KeyboardEvent, column: 'hour' | 'minute'): void {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      this.focusOption(column === 'hour' ? 'minute' : 'hour');
      return;
    }
    const options = column === 'hour' ? this.hours() : this.minutes();
    const enabled = options.filter((option) => !option.disabled);
    if (!enabled.length) return;
    const active = column === 'hour' ? this.activeHour() : this.activeMinute();
    const index = enabled.findIndex((option) => option.value === active);
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = index < 0 ? 0 : Math.min(enabled.length - 1, index + 1);
        break;
      case 'ArrowUp':
        next = index < 0 ? 0 : Math.max(0, index - 1);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = enabled.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const value = enabled[next].value;
    if (column === 'hour') this.activeHour.set(value);
    else this.activeMinute.set(value);
    this.buttonFor(column, value)?.focus();
    // The tabindex follows on the next render; focus already moved to the right button.
  }

  private focusOption(column: 'hour' | 'minute'): void {
    const options = column === 'hour' ? this.hours() : this.minutes();
    let active = column === 'hour' ? this.activeHour() : this.activeMinute();
    if (options.find((option) => option.value === active)?.disabled) {
      active = options.find((option) => !option.disabled)?.value ?? active;
    }
    const button = this.buttonFor(column, active);
    button?.focus();
    this.scrollIntoView(button);
  }

  private reveal(column: 'hour' | 'minute'): void {
    const active = column === 'hour' ? this.activeHour() : this.activeMinute();
    this.scrollIntoView(this.buttonFor(column, active));
  }

  private buttonFor(column: 'hour' | 'minute', value: number): HTMLButtonElement | undefined {
    const buttons = column === 'hour' ? this.hourButtons() : this.minuteButtons();
    return buttons.find((button) => button.nativeElement.dataset['value'] === String(value))?.nativeElement;
  }

  private scrollIntoView(element: HTMLElement | undefined): void {
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }
}
