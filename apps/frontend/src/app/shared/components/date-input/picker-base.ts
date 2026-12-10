import {
  Directive,
  ElementRef,
  Injector,
  afterNextRender,
  booleanAttribute,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import type { ControlValueAccessor } from '@angular/forms';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { alignPopoverToEnd } from './date-utils';

let nextPickerId = 0;

/**
 * Shared state of `app-date-input`, `app-time-input` and `app-datetime-input`: the common input
 * contract, the `ControlValueAccessor` plumbing and the popover open/close rules (outside click
 * closes without moving focus, Escape closes and returns focus to the trigger).
 *
 * The value is held in `current`, seeded from the `value` input and from `writeValue`, so the
 * pickers work both with a `[value]`/`(valueChange)` pair and with Angular forms.
 */
@Directive()
export abstract class PickerBase implements ControlValueAccessor {
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);

  /** Current value in the picker's string format, or `''`. */
  readonly value = input<string | null | undefined>('');
  /** Inclusive lower bound, in the same format as `value`, or `''`. */
  readonly min = input('');
  /** Inclusive upper bound, in the same format as `value`, or `''`. */
  readonly max = input('');
  /** For standalone use; with Angular forms use `control.disable()` / `enable()`. */
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Marks the field required (native form validity and `aria-required`); also hides "Clear". */
  readonly required = input(false, { transform: booleanAttribute });
  /** Shows the error border and sets `aria-invalid`. */
  readonly invalid = input(false, { transform: booleanAttribute });
  /** Text shown while empty. */
  readonly placeholder = input('');
  /** Id of the focusable trigger, so a `<label for>` can point at it. */
  readonly inputId = input('');
  readonly ariaLabel = input('');
  readonly ariaLabelledBy = input('');
  readonly ariaDescribedBy = input('');
  /** Control height: `md` (default) or the compact `sm` used in filter bars. */
  readonly size = input<'md' | 'sm'>('md');

  /** Emits the new value (or `''` when cleared). */
  readonly valueChange = output<string>();

  protected readonly current = linkedSignal(() => this.value() ?? '');
  protected readonly open = signal(false);
  protected readonly alignEnd = signal(false);
  private readonly formDisabled = signal(false);
  protected readonly isDisabled = computed(() => this.disabled() || this.formDisabled());

  private readonly autoId = `app-picker-${++nextPickerId}`;
  protected readonly triggerId = computed(() => this.inputId() || this.autoId);
  protected readonly panelId = `${this.autoId}-panel`;
  protected readonly valueId = `${this.autoId}-value`;
  /** The visible value is always part of the description, since a label overrides button text. */
  protected readonly describedBy = computed(() =>
    [this.valueId, this.ariaDescribedBy()].filter(Boolean).join(' '),
  );

  protected readonly locale = computed(() => {
    this.translate.language();
    return this.translate.locale();
  });

  private propagateChange: (value: string) => void = () => {};
  private propagateTouched: () => void = () => {};

  /** Approximate popover width, used to decide whether it aligns to the trigger's end edge. */
  protected abstract readonly panelWidthPx: number;

  /** Focuses the element that opened the popover. */
  protected abstract focusTrigger(): void;

  /** Called right after the popover opened, to move focus into it. */
  protected abstract focusPanel(): void;

  protected t(key: TranslationKey, params?: Record<string, string | number>): string {
    return this.translate.t(key, params);
  }

  writeValue(value: string | null | undefined): void {
    this.current.set(value ?? '');
  }

  registerOnChange(fn: (value: string) => void): void {
    this.propagateChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.propagateTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.formDisabled.set(disabled);
    if (disabled) this.open.set(false);
  }

  /** Stores, emits and propagates a new value; no-op when unchanged. */
  protected commit(value: string): void {
    if (value === this.current()) return;
    this.current.set(value);
    this.valueChange.emit(value);
    this.propagateChange(value);
  }

  protected markTouched(): void {
    this.propagateTouched();
  }

  protected openPanel(): void {
    if (this.isDisabled() || this.open()) return;
    const trigger = this.host.nativeElement.querySelector<HTMLElement>('[data-picker-trigger]');
    this.alignEnd.set(trigger ? alignPopoverToEnd(trigger, this.panelWidthPx) : false);
    this.open.set(true);
    afterNextRender(() => this.focusPanel(), { injector: this.injector });
  }

  protected closePanel(returnFocus: boolean): void {
    if (!this.open()) return;
    this.open.set(false);
    this.markTouched();
    if (returnFocus) this.focusTrigger();
  }

  protected togglePanel(): void {
    if (this.open()) this.closePanel(false);
    else this.openPanel();
  }

  /** Empties the value, closes the popover and puts focus back on the trigger. */
  protected clear(): void {
    this.commit('');
    this.open.set(false);
    this.markTouched();
    this.focusTrigger();
  }

  /** Host `(document:pointerdown)`: a press outside closes the popover without stealing focus. */
  protected onDocumentPointer(event: Event): void {
    if (!this.open()) return;
    if (!this.host.nativeElement.contains(event.target as Node)) this.closePanel(false);
  }

  /** Host `(keydown)`: Escape closes the popover, without also closing an enclosing dialog. */
  protected onHostKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.open()) {
      event.preventDefault();
      event.stopPropagation();
      this.closePanel(true);
    }
  }

  /** Host `(focusout)`: focus leaving the whole picker closes the popover. */
  protected onHostFocusout(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (!this.open() || !next) return;
    if (!this.host.nativeElement.contains(next)) this.closePanel(false);
  }
}
