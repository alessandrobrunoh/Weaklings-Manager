# Date input

## Overview

`app-date-input` is the app's date field and replaces every native `<input type="date">`. A trigger styled like the other inputs shows the date in the active UI locale and opens a popover month calendar. The directory also holds the pieces the three pickers share: `picker-base.ts` (common inputs, `ControlValueAccessor`, popover open/close rules), `calendar.ts` (the internal `app-calendar` grid), `date-utils.ts` (string date/time helpers) and `picker.css`.

## Interface

- Selector `app-date-input`, class `DateInput`. Value format `YYYY-MM-DD`, or `''` when empty.
- Inputs (shared by `app-time-input` and `app-datetime-input`): `value`, `min`, `max` (inclusive, same format as the value), `disabled`, `required`, `invalid`, `placeholder`, `inputId` (id of the focusable trigger, for `<label for>`), `ariaLabel`, `ariaLabelledBy`, `ariaDescribedBy`, `size` (`md` default, `sm` for filter bars).
- Output `valueChange: string` (`''` when cleared).
- Implements `ControlValueAccessor`, so `[formControl]`, `formControlName` and `ngModel` work; `control.disable()` disables the trigger.
- Footer: "Today" (disabled when today is outside `min`/`max`) and, for an optional field with a value, "Clear". An optional filled field also shows an inline clear button next to the trigger.

```html
<label class="label" for="from">From</label>
<app-date-input inputId="from" [value]="from()" [max]="to()" (valueChange)="from.set($event)" />
```

## Invariants

- Calendar keyboard (APG date picker grid): one Tab stop on the active day; arrows move by day and week, Home/End to the week edges, PageUp/PageDown by month (with Shift, by year), Enter or Space picks. Days outside `min`/`max` are disabled and skipped. ArrowDown on the trigger opens the popover.
- Escape closes the popover, returns focus to the trigger and stops propagation so an enclosing `app-dialog` stays open. A press outside closes it without moving focus; focus leaving the picker closes it too.
- Weeks start on Monday for every locale except `en-US` (Sunday). Month, weekday and date labels come from `Intl.DateTimeFormat` with `TranslateService.locale()` and follow language changes.
- A visually hidden input mirrors the value and the `required` flag so native form validity keeps working. The trigger carries `aria-haspopup="dialog"`, `aria-expanded`, `aria-required`, `aria-invalid`, and the visible value in `aria-describedby`.
- Radii and colours use design tokens only; strings come from `ui.datePicker.*` in all five locales.

## Side Effects

None. No network or storage access. Date math is done on `YYYY-MM-DD` strings in UTC, so no time zone shifts the picked day. SSR-safe: no `window` or `document` access outside event handlers and render callbacks.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`date-input.spec.ts`).
