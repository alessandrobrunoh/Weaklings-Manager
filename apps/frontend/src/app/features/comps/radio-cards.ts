/**
 * Keyboard support for a group of card pickers built as `role="radio"` buttons inside a
 * `role="radiogroup"` (the style tiles of New composition, the role cards of New build).
 *
 * The group is one Tab stop: give the checked card (or the first one when none is checked)
 * `tabindex="0"` and the others `-1`. The arrow keys then move focus and pick the next card, Home and
 * End jump to the ends, as the ARIA radio group pattern prescribes. Picking goes through the card's
 * own click handler, so the component keeps one code path for mouse and keyboard.
 *
 * @example
 * ```html
 * <div role="radiogroup" [attr.aria-label]="t('compCreate.style')">
 *   @for (category of categories(); track category.id; let first = $first) {
 *     <button
 *       type="button"
 *       role="radio"
 *       [attr.aria-checked]="categoryId() === category.id"
 *       [attr.tabindex]="radioTabIndex(categoryId() === category.id, categoryId() === null && first)"
 *       (click)="categoryId.set(category.id)"
 *       (keydown)="onRadioKeydown($event)"
 *     >…</button>
 *   }
 * </div>
 * ```
 */
export function onRadioCardKeydown(event: KeyboardEvent): void {
  const current = event.currentTarget as HTMLElement | null;
  const group = current?.closest('[role="radiogroup"]');
  if (!current || !group) {
    return;
  }
  const radios = Array.from(
    group.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"]):not(:disabled)'),
  );
  const index = radios.indexOf(current);
  if (index < 0 || radios.length === 0) {
    return;
  }
  let next: number;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      next = (index + 1) % radios.length;
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      next = (index - 1 + radios.length) % radios.length;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = radios.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  const target = radios[next];
  target.focus();
  if (target.getAttribute('aria-checked') !== 'true') {
    target.click();
  }
}

/** `tabindex` of one card: the checked card, or the fallback (first) card when none is checked. */
export function radioTabIndex(checked: boolean, fallback: boolean): 0 | -1 {
  return checked || fallback ? 0 : -1;
}
