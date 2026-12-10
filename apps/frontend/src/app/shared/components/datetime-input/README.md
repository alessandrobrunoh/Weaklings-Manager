# Date-time input

## Overview

`app-datetime-input` is the app's date-and-time field and replaces every native `<input type="datetime-local">`. One trigger shows the localized date and time and opens a popover with the month calendar and the hour/minute columns side by side.

## Interface

- Selector `app-datetime-input`, class `DateTimeInput`. Value format `YYYY-MM-DDTHH:mm` in local time (exactly what `datetime-local` produced, so existing `toIso`/`fromIso` helpers keep working), or `''`.
- Inputs: the shared picker inputs (`value`, `min`, `max`, `disabled`, `required`, `invalid`, `placeholder`, `inputId`, `ariaLabel`, `ariaLabelledBy`, `ariaDescribedBy`, `size`; see the [date input](../date-input/README.md)) plus `stepMinutes` (default `5`).
- Output `valueChange: string`. Implements `ControlValueAccessor`.
- Footer: "Today", "Clear" (optional fields with a value only) and "Done".

```html
<label class="label" for="starts">Starts</label>
<app-datetime-input inputId="starts" required [value]="startsAt()" (valueChange)="startsAt.set($event)" />
```

## Invariants

- Picking a day keeps the chosen time, or starts from the current time rounded down to `stepMinutes`; picking a time with no day uses today. Every change emits at once and is clamped into `min`/`max`; time limits apply only on the first and last allowed day.
- The popover stays open until "Done", Escape or a press outside, so day and time can be picked in one go. Escape and "Done" return focus to the trigger; Escape does not close an enclosing dialog.
- Calendar keyboard and week start are the date input's (Monday first except `en-US`); the columns behave as in the [time input](../time-input/README.md). After a day is picked focus moves to the hours, after a minute to "Done".
- A visually hidden input mirrors the value and `required` for native form validity.

## Side Effects

None. No network or storage access. SSR-safe.

## Verification

Run `npm test --prefix apps/frontend` from the repository root (`datetime-input.spec.ts`).
