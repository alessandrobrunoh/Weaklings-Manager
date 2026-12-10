import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Icon } from '../../../shared/components/icon/icon';

/**
 * "‹ Battles" link above a detail page's entity header: a quiet 14/600 text link with a
 * chevron, the way the kit's Build Detail page leads back to its list.
 */
@Component({
  selector: 'app-combat-back-link',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink],
  styles: `
    :host {
      display: block;
      margin-bottom: 0.75rem;
    }
    a {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-height: 2rem;
      padding: 0.25rem 0.5rem 0.25rem 0.25rem;
      margin-left: -0.25rem;
      border-radius: var(--radius-md);
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
      font-weight: 600;
      text-decoration: none;
      transition: color var(--motion-fast, 120ms), background-color var(--motion-fast, 120ms);
    }
    a:hover {
      color: var(--color-text);
      background: var(--color-surface);
    }
    a:focus-visible {
      outline: var(--focus-ring);
      outline-offset: var(--focus-ring-offset);
    }
  `,
  template: `
    <a [routerLink]="link()">
      <app-icon name="chevron-left" size="1rem" />
      {{ label() }}
    </a>
  `,
})
export class CombatBackLink {
  /** Router commands of the list page. */
  readonly link = input.required<string | readonly unknown[]>();
  /** Translated name of the list page. */
  readonly label = input.required<string>();
}
