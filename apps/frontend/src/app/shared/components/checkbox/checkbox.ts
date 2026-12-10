import { ChangeDetectionStrategy, Component, computed, forwardRef, input, model, output, signal, type OnChanges, type SimpleChanges } from '@angular/core';
import { type AbstractControl, type ControlValueAccessor, NG_VALIDATORS, NG_VALUE_ACCESSOR, type ValidationErrors, type Validator } from '@angular/forms';

@Component({
  selector: 'app-checkbox',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => Checkbox), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => Checkbox), multi: true },
  ],
  styles: `
    :host { display: block; }
    label { display: inline-flex; align-items: flex-start; gap: 0.5rem; min-height: var(--control-h); padding-block: 0.4375rem; font-size: var(--ui-text-md); line-height: 1.25rem; cursor: pointer; }
    input {
      appearance: none;
      flex: none;
      display: inline-grid;
      place-content: center;
      width: 1rem;
      height: 1rem;
      margin: 0.125rem 0 0;
      border: 1px solid var(--color-border-strong);
      border-radius: var(--radius-checkboxes);
      background: var(--color-surface-1);
      cursor: pointer;
      transition: background-color var(--motion-fast), border-color var(--motion-fast);
    }
    input::before {
      content: '';
      width: 0.625rem;
      height: 0.625rem;
      background: var(--color-on-primary);
      clip-path: polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%);
      transform: scale(0);
      transition: transform var(--motion-fast);
    }
    input:hover:not(:disabled) { border-color: var(--checkbox-accent, var(--color-primary)); }
    input:checked,
    input:indeterminate { background: var(--checkbox-accent, var(--color-primary)); border-color: var(--checkbox-accent, var(--color-primary)); }
    input:checked::before { transform: scale(1); }
    input:indeterminate::before { height: 0.125rem; clip-path: none; transform: scale(1); }
    @media (prefers-reduced-motion: reduce) { input, input::before { transition: none; } }
    input:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-ring-offset); }
    input:disabled { cursor: not-allowed; opacity: 0.6; }
    input:disabled + span { opacity: 0.6; }
    .hint { display: block; margin-top: 0.125rem; font-size: var(--ui-text-xs); line-height: 1rem; color: var(--color-text-secondary); }
    .required { color: var(--color-error); }
    label.bare { min-height: 0; padding-block: 0; gap: 0; }
    label.bare input { margin-top: 0; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  `,
  template: `
    <label [class.bare]="labelHidden()">
      <input
        class="checkbox"
        type="checkbox"
        [id]="inputId()"
        [checked]="displayChecked()"
        [indeterminate]="indeterminate()"
        [disabled]="formBound() ? formDisabled() : disabled()"
        [required]="required()"
        [attr.name]="name()"
        [value]="value()"
        [attr.aria-labelledby]="inputId() + '-label'"
        [attr.aria-describedby]="describedBy()"
        (change)="onChange($event)"
        (blur)="onTouched()"
      />
      <span [class.visually-hidden]="labelHidden()">
        <span [id]="inputId() + '-label'">{{ label() }}</span>
        @if (required()) { <span class="required" aria-hidden="true">*</span> }
        @if (hint()) { <span class="hint" [id]="inputId() + '-hint'">{{ hint() }}</span> }
      </span>
    </label>
  `,
})
export class Checkbox implements ControlValueAccessor, Validator, OnChanges {
  readonly inputId = input.required<string>();
  readonly label = input.required<string>();
  readonly hint = input('');
  /** Extra ids describing the box (for example a hint rendered outside the component). */
  readonly ariaDescribedBy = input('');
  /** Keeps the label for assistive technology but hides it visually (table cells, matrices). */
  readonly labelHidden = input(false);
  readonly checked = input(false);
  readonly checkedChange = output<boolean>();
  readonly indeterminate = model(false);
  /** For standalone use; with Angular forms use control.disable()/enable(). */
  readonly disabled = input(false);
  readonly required = input(false);
  readonly name = input<string | null>(null);
  readonly value = input('on');
  protected readonly formDisabled = signal(false);
  protected readonly formBound = signal(false);
  private readonly formValue = signal(false);
  protected readonly displayChecked = computed(() => this.formBound() ? this.formValue() : this.checked());
  protected readonly describedBy = computed(
    () => [this.hint() ? `${this.inputId()}-hint` : '', this.ariaDescribedBy()].filter(Boolean).join(' ') || null,
  );

  private propagateChange: (value: boolean) => void = () => {};
  private validatorChange: () => void = () => {};
  protected onTouched: () => void = () => {};

  writeValue(value: boolean | null): void {
    this.formValue.set(value === true);
  }

  registerOnChange(fn: (value: boolean) => void): void {
    this.formBound.set(true);
    this.propagateChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.formDisabled.set(disabled);
  }

  validate(control: AbstractControl): ValidationErrors | null {
    return this.required() && control.value !== true ? { required: true } : null;
  }

  registerOnValidatorChange(fn: () => void): void {
    this.validatorChange = fn;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['required']) this.validatorChange();
  }

  protected onChange(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.formValue.set(checked);
    this.indeterminate.set(false);
    this.checkedChange.emit(checked);
    this.propagateChange(checked);
  }
}
