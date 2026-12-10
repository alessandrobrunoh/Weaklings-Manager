import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * On/off switch of the design kit (Controls B7d7V, Modules RJK74): a native checkbox with
 * `role="switch"`, drawn as a 44×24 pill track with a knob. The label is visible or, with
 * `hideLabel`, kept for screen readers only; the state is carried by the knob position and the
 * track fill, never by colour alone.
 */
@Component({
  selector: 'app-platform-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
    }
    label {
      display: inline-flex;
      align-items: center;
      gap: 0.625rem;
      font-size: var(--ui-text-md);
      font-weight: 600;
      color: var(--color-text);
      cursor: pointer;
    }
    input {
      position: relative;
      flex: none;
      box-sizing: border-box;
      width: 2.75rem;
      height: 1.5rem;
      margin: 0;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      appearance: none;
      cursor: pointer;
      transition: background-color var(--motion-fast), border-color var(--motion-fast);
    }
    input::before {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 1.125rem;
      height: 1.125rem;
      border-radius: 50%;
      background: var(--color-text-muted);
      transition: transform var(--motion-fast), background-color var(--motion-fast);
    }
    input:checked {
      border-color: transparent;
      background: var(--color-primary);
    }
    input:checked::before {
      background: var(--color-on-primary);
      transform: translateX(1.25rem);
    }
    input:focus-visible {
      outline: var(--focus-ring);
      outline-offset: var(--focus-ring-offset);
    }
    input:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
    @media (prefers-reduced-motion: reduce) {
      input,
      input::before {
        transition: none;
      }
    }
  `,
  template: `
    <label [attr.for]="inputId()">
      <input
        type="checkbox"
        role="switch"
        [id]="inputId()"
        [attr.name]="name()"
        [checked]="checked()"
        [disabled]="disabled()"
        [attr.aria-describedby]="describedBy() || null"
        (change)="onChange($event)"
      />
      <span [class.sr-only]="hideLabel()">{{ label() }}</span>
    </label>
  `,
})
export class PlatformSwitch {
  readonly inputId = input.required<string>();
  /** Accessible name; shown beside the track unless `hideLabel` is set. */
  readonly label = input.required<string>();
  readonly checked = input(false);
  readonly disabled = input(false);
  readonly name = input<string | null>(null);
  readonly hideLabel = input(false);
  /** Id(s) of the element(s) that describe the switch (the module name and description). */
  readonly describedBy = input('');
  readonly checkedChange = output<boolean>();

  protected onChange(event: Event): void {
    this.checkedChange.emit((event.target as HTMLInputElement).checked);
  }
}
