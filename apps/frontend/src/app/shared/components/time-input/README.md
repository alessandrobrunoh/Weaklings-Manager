# Time input

## Overview

`app-time-input` is the app's time field and replaces every native `<input type="time">`. A text box accepts a typed time; a clock button opens a popover with hour and minute columns (`time-columns.ts`, the internal `app-time-columns`, also used by `app-datetime-input`).

## Interface

- Selector `app-time-input`, class `TimeInput`. Value format `HH:mm` (24 hour), or `''` when empty.
- Inputs: the shared picker inputs (`value`, `min`, `max`, `disabled`, `required`, `invalid`, `placeholder`, `inputId`, `ariaLabel`, `ariaLabelledBy`, `ariaDescribedBy`, `size`; see the [date input](../date-input/README.md)) plus `stepMinutes` (default `5`), the granularity of the minute column.
- Output `valueChange: string`. Implements `ControlValueAccessor`.
- `inputId` lands on the text box, so `<label for>` labels it directly.

```html
<label class="label" for="start">Start</label>
<app-time-input inputId="start" [stepMinutes]="15" formControlName="start" />
```

## Invariants

- Typed text is normalised on blur or Enter: `930`, `9:30`, `9.30` and `9h30` become `09:30`, a bare `9` becomes `09:00`. Text that is not a valid time or falls outside `min`/`max` reverts to the last valid value. Typed minutes do not have to match `stepMinutes`.
- The columns are two listboxes with a roving tabindex: ArrowUp/ArrowDown/Home/End move inside a column, ArrowLeft/ArrowRight switch column. Picking an hour moves focus to the minutes; picking a minute closes the popover and returns focus to the text box. Options outside `min`/`max` are disabled.
- ArrowDown in the text box opens the columns. Escape closes them, returns focus to the text box and does not close an enclosing dialog.
- Placeholder defaults to the localized `ui.datePicker.timePlaceholder` (`hh:mm`).

## Side Effects

None. No network or storage access. SSR-safe.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`time-input.spec.ts`).
