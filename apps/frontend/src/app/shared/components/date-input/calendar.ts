import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  viewChildren,
} from '@angular/core';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../icon/icon';
import {
  addDays,
  addMonths,
  clamp,
  daysInMonth,
  firstDayOfWeek,
  inRange,
  isIsoDate,
  isoDateToUtc,
  parseIsoDate,
  toIsoDate,
  todayIso,
  weekdayOf,
} from './date-utils';

interface CalendarDay {
  readonly iso: string;
  readonly day: number;
  readonly inMonth: boolean;
  readonly disabled: boolean;
  readonly today: boolean;
  readonly label: string;
}

/**
 * Month grid used inside the date and date-time pickers. Internal building block: features use
 * `app-date-input` or `app-datetime-input` instead.
 *
 * It follows the APG date picker grid: one Tab stop (the active day), arrow keys move by day and
 * week, Home/End jump to the week edges, PageUp/PageDown change month (with Shift, year) and
 * Enter or Space picks the active day. Days outside `min`/`max` are skipped by the keyboard and
 * cannot be picked.
 */
@Component({
  selector: 'app-calendar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  styles: `
    :host { display: block; width: 17rem; max-width: 100%; }
    .cal__head { display: flex; align-items: center; justify-content: space-between; gap: 0.25rem; margin-bottom: 0.375rem; }
    .cal__title { flex: 1; text-align: center; font-size: var(--ui-text-sm); font-weight: 600; color: var(--color-text); text-transform: capitalize; }
    .cal__nav {
      display: inline-flex; align-items: center; justify-content: center;
      width: 2rem; height: 2rem; border: 0; border-radius: var(--radius-buttons);
      background: transparent; color: var(--color-text-secondary); cursor: pointer;
    }
    .cal__nav:hover:not(:disabled) { background: var(--color-surface-hover); color: var(--color-text); }
    .cal__nav:disabled { opacity: 0.4; cursor: not-allowed; }
    .cal__nav:focus-visible, .cal__day:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-ring-offset); }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th { padding: 0.25rem 0; font-size: var(--ui-text-xs); font-weight: 600; color: var(--color-text-muted); text-align: center; text-transform: capitalize; }
    td { padding: 1px; text-align: center; }
    .cal__day {
      width: 100%; aspect-ratio: 1; min-height: 2rem;
      display: inline-flex; align-items: center; justify-content: center;
      border: 1px solid transparent; border-radius: var(--radius-badges);
      background: transparent; color: var(--color-text);
      font: inherit; font-size: var(--ui-text-sm); font-variant-numeric: tabular-nums;
      cursor: pointer;
    }
    .cal__day:hover:not(:disabled) { background: var(--color-surface-hover); }
    .cal__day[data-outside='true'] { color: var(--color-text-muted); }
    .cal__day[data-today='true'] { border-color: var(--color-border-strong); font-weight: 600; }
    .cal__day[aria-pressed='true'] { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); font-weight: 600; }
    .cal__day:disabled { opacity: 0.35; cursor: not-allowed; text-decoration: line-through; }
  `,
  template: `
    <div class="cal__head">
      <button
        type="button"
        class="cal__nav"
        [disabled]="!canPrev()"
        [attr.aria-label]="t('ui.datePicker.previousMonth')"
        (click)="shiftMonth(-1)"
      >
        <app-icon name="chevron-left" size="1rem" />
      </button>
      <span class="cal__title" [id]="titleId" aria-live="polite">{{ monthLabel() }}</span>
      <button
        type="button"
        class="cal__nav"
        [disabled]="!canNext()"
        [attr.aria-label]="t('ui.datePicker.nextMonth')"
        (click)="shiftMonth(1)"
      >
        <app-icon name="chevron-right" size="1rem" />
      </button>
    </div>
    <table role="grid" [attr.aria-labelledby]="titleId" (keydown)="onKeydown($event)">
      <thead>
        <tr>
          @for (weekday of weekdays(); track weekday.long) {
            <th scope="col" [attr.abbr]="weekday.long">{{ weekday.short }}</th>
          }
        </tr>
      </thead>
      <tbody>
        @for (week of weeks(); track $index) {
          <tr>
            @for (day of week; track day.iso) {
              <td role="gridcell" [attr.aria-selected]="day.iso === selected()">
                <button
                  #day
                  type="button"
                  class="cal__day"
                  [attr.data-iso]="day.iso"
                  [attr.data-outside]="!day.inMonth"
                  [attr.data-today]="day.today"
                  [attr.aria-pressed]="day.iso === selected()"
                  [attr.aria-current]="day.today ? 'date' : null"
                  [attr.aria-label]="day.label"
                  [attr.tabindex]="day.iso === active() ? 0 : -1"
                  [disabled]="day.disabled"
                  (click)="pickDay(day)"
                >
                  {{ day.day }}
                </button>
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
  `,
})
export class Calendar {
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);
  private readonly dayButtons = viewChildren<ElementRef<HTMLButtonElement>>('day');

  /** Selected date (`YYYY-MM-DD`) or `''`. */
  readonly value = input('');
  /** Inclusive lower bound (`YYYY-MM-DD`) or `''`. */
  readonly min = input('');
  /** Inclusive upper bound (`YYYY-MM-DD`) or `''`. */
  readonly max = input('');

  /** Emits the picked date (`YYYY-MM-DD`). */
  readonly pick = output<string>();

  private static nextId = 0;
  protected readonly titleId = `app-calendar-${++Calendar.nextId}-title`;

  protected readonly selected = computed(() => (isIsoDate(this.value()) ? this.value() : ''));

  /** The keyboard-focused day; also decides which month is shown. */
  readonly active = linkedSignal(() => this.selected() || clamp(todayIso(), this.min(), this.max()));

  private readonly locale = computed(() => {
    this.translate.language();
    return this.translate.locale();
  });

  private readonly today = todayIso();

  protected readonly monthLabel = computed(() =>
    new Intl.DateTimeFormat(this.locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      isoDateToUtc(this.active()),
    ),
  );

  protected readonly weekdays = computed(() => {
    const locale = this.locale();
    const first = firstDayOfWeek(locale);
    const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
    const long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    // 2024-01-07 is a Sunday.
    return Array.from({ length: 7 }, (_, index) => {
      const date = isoDateToUtc(addDays('2024-01-07', first + index));
      return { short: short.format(date), long: long.format(date) };
    });
  });

  protected readonly weeks = computed<CalendarDay[][]>(() => {
    const active = parseIsoDate(this.active());
    if (!active) return [];
    const locale = this.locale();
    const first = firstDayOfWeek(locale);
    const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
    const monthStart = toIsoDate(active.year, active.month, 1);
    const offset = (weekdayOf(monthStart) - first + 7) % 7;
    const gridStart = addDays(monthStart, -offset);
    const min = this.min();
    const max = this.max();
    const weeks: CalendarDay[][] = [];
    for (let week = 0; week < 6; week++) {
      const row: CalendarDay[] = [];
      for (let weekday = 0; weekday < 7; weekday++) {
        const iso = addDays(gridStart, week * 7 + weekday);
        const parts = parseIsoDate(iso)!;
        row.push({
          iso,
          day: parts.day,
          inMonth: parts.month === active.month,
          disabled: !inRange(iso, min, max),
          today: iso === this.today,
          label: formatter.format(isoDateToUtc(iso)),
        });
      }
      weeks.push(row);
    }
    return weeks;
  });

  protected readonly canPrev = computed(() => {
    const active = parseIsoDate(this.active());
    if (!active || !this.min()) return true;
    const prevMonthEnd = addDays(toIsoDate(active.year, active.month, 1), -1);
    return prevMonthEnd >= this.min();
  });

  protected readonly canNext = computed(() => {
    const active = parseIsoDate(this.active());
    if (!active || !this.max()) return true;
    const nextMonthStart = addDays(toIsoDate(active.year, active.month, daysInMonth(active.year, active.month)), 1);
    return nextMonthStart <= this.max();
  });

  protected t(key: TranslationKey): string {
    return this.translate.t(key);
  }

  /** Moves focus to the active day now (the picker calls it once its popover has rendered). */
  focusActive(): void {
    const target = this.dayButtons().find((button) => button.nativeElement.dataset['iso'] === this.active());
    target?.nativeElement.focus();
  }

  /** Moves focus to the active day after the grid re-rendered (it may now show another month). */
  private focusActiveAfterRender(): void {
    afterNextRender(() => this.focusActive(), { injector: this.injector });
  }

  protected shiftMonth(months: number): void {
    this.active.set(clamp(addMonths(this.active(), months), this.min(), this.max()));
  }

  protected pickDay(day: CalendarDay): void {
    if (day.disabled) return;
    this.active.set(day.iso);
    this.pick.emit(day.iso);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const current = this.active();
    let next: string | null = null;
    const first = firstDayOfWeek(this.locale());
    switch (event.key) {
      case 'ArrowLeft':
        next = addDays(current, -1);
        break;
      case 'ArrowRight':
        next = addDays(current, 1);
        break;
      case 'ArrowUp':
        next = addDays(current, -7);
        break;
      case 'ArrowDown':
        next = addDays(current, 7);
        break;
      case 'Home':
        next = addDays(current, -((weekdayOf(current) - first + 7) % 7));
        break;
      case 'End':
        next = addDays(current, 6 - ((weekdayOf(current) - first + 7) % 7));
        break;
      case 'PageUp':
        next = addMonths(current, event.shiftKey ? -12 : -1);
        break;
      case 'PageDown':
        next = addMonths(current, event.shiftKey ? 12 : 1);
        break;
      // Enter and Space activate the focused day button natively (see pickDay).
      default:
        return;
    }
    event.preventDefault();
    this.active.set(clamp(next, this.min(), this.max()));
    this.focusActiveAfterRender();
  }
}
