import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

/**
 * Square Albion item or spell picture for the builds pages, at any size.
 *
 * `app-weapon-icon` only knows 28 and 36 px; the redesigned build pages show items from 24 to
 * 120 px. The picture is decorative (the item name sits next to it) unless `alt` is set. A missing
 * URL or a failed image shows the `fallback` text on a neutral tile instead of a broken image, and
 * a new URL gets a fresh attempt.
 *
 * @example
 * ```html
 * <app-build-item-icon [src]="url" [size]="64" fallback="A" />
 * ```
 */
@Component({
  selector: 'app-build-item-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.width.px]': 'size()',
    '[style.height.px]': 'size()',
    '[style.border-radius]': 'radius()',
  },
  styles: `
    :host {
      display: inline-grid;
      flex-shrink: 0;
      place-items: center;
      overflow: hidden;
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      font-weight: 700;
      line-height: 1;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
  `,
  template: `
    @if (showImage()) {
      <img [src]="src()" [attr.alt]="alt()" loading="lazy" decoding="async" (error)="failedSrc.set(src() ?? null)" />
    } @else {
      <span [attr.aria-hidden]="alt() ? null : 'true'" [attr.aria-label]="alt() || null">{{ fallback() }}</span>
    }
  `,
})
export class BuildItemIcon {
  /** Image URL; empty or null shows the fallback. */
  readonly src = input<string | null | undefined>(null);
  /** Edge length in pixels. */
  readonly size = input(40);
  /** Corner radius (any CSS length). */
  readonly radius = input('var(--radius-md)');
  /** Text shown without a picture: an initial or a role glyph. */
  readonly fallback = input('');
  /** Accessible text; empty keeps the picture decorative. */
  readonly alt = input('');

  protected readonly failedSrc = signal<string | null>(null);
  protected readonly showImage = computed(() => {
    const src = this.src();
    return !!src && this.failedSrc() !== src;
  });
}
