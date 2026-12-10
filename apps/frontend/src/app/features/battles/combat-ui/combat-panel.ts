import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

let panelSeq = 0;

/**
 * Content card of the combat and discipline pages (battles, fights, tests, siphoned, warns).
 *
 * Follows the kit's "Cards & rows" card and the Finance chart card: a surface with the
 * panel radius and 24px padding, an 18/700 card title with an optional muted hint, and an
 * actions slot on the right of the title. `flush` drops the body padding so a table or a
 * data table runs edge to edge under the padded header.
 */
@Component({
  selector: 'app-combat-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .cp {
      display: flex;
      flex-direction: column;
      gap: 1.125rem;
      min-width: 0;
      padding: clamp(1.25rem, 3vw, 1.5rem);
      border: 1px solid var(--color-card-border, transparent);
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .cp--flush {
      gap: 0.75rem;
      padding: 0;
      overflow: hidden;
    }
    .cp--flush .cp__head {
      padding: clamp(1.25rem, 3vw, 1.5rem) clamp(1.25rem, 3vw, 1.5rem) 0;
    }
    .cp__head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.75rem 1rem;
      min-width: 0;
    }
    .cp__titles {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
    }
    .cp__title {
      margin: 0;
      color: var(--color-text-heading, var(--color-text));
      font-size: var(--ui-text-card, 1.125rem);
      font-weight: 700;
      line-height: 1.5rem;
    }
    .cp__hint {
      margin: 0;
      color: var(--color-text-tertiary);
      font-size: var(--ui-text-sm);
      font-weight: 500;
      line-height: 1.25rem;
    }
    .cp__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }
    .cp__actions:empty {
      display: none;
    }
    .cp__body {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      min-width: 0;
    }
  `,
  template: `
    <section
      class="cp"
      [class.cp--flush]="flush()"
      [attr.aria-labelledby]="heading() ? titleId() : null"
    >
      @if (heading()) {
        <div class="cp__head">
          <div class="cp__titles">
            @if (level() === 3) {
              <h3 class="cp__title" [id]="titleId()">{{ heading() }}</h3>
            } @else {
              <h2 class="cp__title" [id]="titleId()">{{ heading() }}</h2>
            }
            @if (hint()) {
              <p class="cp__hint">{{ hint() }}</p>
            }
          </div>
          <div class="cp__actions"><ng-content select="[panelActions]" /></div>
        </div>
      }
      <div class="cp__body"><ng-content /></div>
    </section>
  `,
})
export class CombatPanel {
  /** Card title, already translated. Without it the panel is a plain padded surface. */
  readonly heading = input('');
  /** Muted line under the title. */
  readonly hint = input('');
  /** Heading level inside the page outline. */
  readonly level = input<2 | 3>(2);
  /** Explicit id for the title (otherwise generated), for links into the section. */
  readonly headingId = input('');
  /** No body padding: tables run edge to edge under the padded header. */
  readonly flush = input(false);

  private readonly generatedId = `combat-panel-${++panelSeq}`;
  protected readonly titleId = computed(() => this.headingId() || this.generatedId);
}
