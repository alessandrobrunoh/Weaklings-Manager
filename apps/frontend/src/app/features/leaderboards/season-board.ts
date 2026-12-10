import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { Icon } from '../../shared/components/icon/icon';
import type { BoardRow } from './season-pass';

/** Places listed under the podium (4th to 9th) until "show all" is pressed. */
const LIST_UNTIL_RANK = 9;

/**
 * One ranking board on `/season`: the top three on a podium (second, first, third from left to
 * right, while the DOM and screen readers keep rank order), then a list from fourth place. The
 * member's own row is marked "You" with text, and when it falls below the shortened list it is
 * pinned under it.
 */
@Component({
  selector: 'app-season-board',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon],
  template: `
    <ol class="podium" [attr.aria-label]="t('season.board.podium')">
      @for (row of podium(); track row.rank) {
        <li class="podium__place" [attr.data-rank]="row.rank" [class.podium__place--me]="isMe(row)">
          <div class="podium__who">
            <app-avatar class="podium__avatar" [username]="row.name" size="4rem" />
            <p class="podium__name">
              @if (isMe(row)) {
                {{ t('season.board.you') }}<span class="sr-only"> ({{ row.name }})</span>
              } @else {
                {{ row.name }}
              }
            </p>
            <p class="podium__value num">{{ format(row.value) }} {{ unit() }}</p>
          </div>
          <div class="podium__block" aria-hidden="true">#{{ row.rank }}</div>
          <span class="sr-only">{{ t('season.board.place', { rank: row.rank }) }}</span>
        </li>
      }
    </ol>

    @if (listRows().length > 0) {
      <ol class="rows" id="season-board-rows" [attr.start]="4" [attr.aria-label]="label()">
        @for (row of listRows(); track row.rank + '-' + row.name) {
          <li class="row" [class.row--me]="isMe(row)">
            <span class="row__rank num">{{ row.rank }}</span>
            <app-avatar [username]="row.name" size="2.25rem" />
            <span class="row__who">
              <span class="row__name">
                {{ row.name }}
                @if (isMe(row)) {
                  <span class="row__you">{{ t('season.board.you') }}</span>
                }
              </span>
              @if (row.level != null) {
                <span class="row__meta">{{ t('season.board.level', { level: row.level }) }}</span>
              }
            </span>
            <span class="row__value num">{{ format(row.value) }} {{ unit() }}</span>
          </li>
        }
      </ol>
    }

    @if (pinnedMe(); as me) {
      <div class="row row--me row--pinned" role="group" [attr.aria-label]="t('season.board.yourPlace')">
        <span class="row__rank num">{{ me.rank }}</span>
        <app-avatar [username]="me.name" size="2.25rem" />
        <span class="row__who">
          <span class="row__name">
            {{ me.name }}
            <span class="row__you">{{ t('season.board.you') }}</span>
          </span>
          @if (me.level != null) {
            <span class="row__meta">{{ t('season.board.level', { level: me.level }) }}</span>
          }
        </span>
        <span class="row__value num">{{ format(me.value) }} {{ unit() }}</span>
      </div>
    }

    @if (hiddenCount() > 0 || showAll()) {
      <button
        type="button"
        class="toggle"
        aria-controls="season-board-rows"
        [attr.aria-expanded]="showAll()"
        (click)="showAll.set(!showAll())"
      >
        {{ showAll() ? t('season.board.showFewer') : t('season.board.showAll', { count: rows().length }) }}
        <app-icon [name]="showAll() ? 'chevron-up' : 'chevron-down'" size="0.875rem" />
      </button>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        min-width: 0;
      }

      p,
      ol {
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .podium {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        align-items: end;
        gap: 1rem;
      }

      .podium__place {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 0.75rem;
        min-width: 0;
      }

      .podium__place[data-rank='1'] {
        order: 2;
      }

      .podium__place[data-rank='2'] {
        order: 1;
      }

      .podium__place[data-rank='3'] {
        order: 3;
      }

      .podium__who {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.375rem;
        min-width: 0;
        text-align: center;
      }

      .podium__avatar {
        margin-bottom: 0.375rem;
        border-radius: var(--radius-full);
      }

      .podium__place--me .podium__avatar {
        box-shadow: 0 0 0 2px var(--color-primary);
      }

      .podium__name {
        max-width: 100%;
        overflow: hidden;
        color: var(--color-text);
        font-size: var(--ui-text-lg);
        font-weight: 700;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .podium__value {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 500;
      }

      .podium__block {
        display: flex;
        justify-content: center;
        padding-top: 1.25rem;
        border-radius: var(--radius-lg, 0.75rem) var(--radius-lg, 0.75rem) 0 0;
        background: var(--color-surface);
        color: var(--color-text-secondary);
        font-size: var(--ui-text-stat, 1.75rem);
        font-weight: 800;
      }

      .podium__place[data-rank='1'] .podium__block {
        height: 9.375rem;
        background: color-mix(in oklab, var(--color-warning) 18%, var(--color-surface));
        color: var(--color-warning);
      }

      .podium__place[data-rank='2'] .podium__block {
        height: 6.875rem;
      }

      .podium__place[data-rank='3'] .podium__block {
        height: 5rem;
      }

      .rows {
        display: flex;
        flex-direction: column;
      }

      .row {
        display: flex;
        align-items: center;
        gap: 1rem;
        min-width: 0;
        padding: 0.875rem 0.25rem;
        border-bottom: 1px solid var(--color-border);
      }

      .row--me {
        border-radius: var(--radius-md, 0.625rem);
        background: var(--color-primary-subtle);
      }

      .row--pinned {
        margin-top: -0.5rem;
      }

      .row__rank {
        width: 1.75rem;
        flex-shrink: 0;
        color: var(--color-text-tertiary);
        font-size: var(--ui-text-lg);
        font-weight: 600;
        text-align: center;
      }

      .row__who {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
      }

      .row__name {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        overflow: hidden;
        color: var(--color-text);
        font-size: var(--ui-text-lg);
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .row__you {
        padding: 0.0625rem 0.5rem;
        border-radius: var(--radius-pills);
        background: var(--color-primary-container);
        color: var(--color-primary);
        font-size: var(--ui-text-xs);
        font-weight: 700;
      }

      .row__meta {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-sm);
      }

      .row__value {
        flex-shrink: 0;
        color: var(--color-text);
        font-size: var(--ui-text-lg);
        font-weight: 700;
        text-align: right;
      }

      .toggle {
        display: inline-flex;
        align-self: flex-start;
        align-items: center;
        gap: 0.375rem;
        min-height: 2.25rem;
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--color-text-secondary);
        font: inherit;
        font-size: var(--ui-text-md);
        font-weight: 600;
        cursor: pointer;
      }

      .toggle:hover {
        color: var(--color-text);
      }

      .toggle:focus-visible {
        outline: var(--focus-ring, 2px solid var(--color-primary));
        border-radius: var(--radius-xs, 0.25rem);
      }

      @media (max-width: 40rem) {
        .podium {
          gap: 0.5rem;
        }

        .podium__name {
          font-size: var(--ui-text-md);
        }

        .podium__value {
          font-size: var(--ui-text-sm);
        }

        .podium__place[data-rank='1'] .podium__block {
          height: 6.5rem;
        }

        .podium__place[data-rank='2'] .podium__block {
          height: 5rem;
        }

        .podium__place[data-rank='3'] .podium__block {
          height: 3.75rem;
        }

        .row {
          gap: 0.75rem;
        }

        .row__name,
        .row__value {
          font-size: var(--ui-text-md);
        }
      }
    `,
  ],
})
export class SeasonBoard {
  private readonly translate = inject(TranslateService);

  /** Ranked rows, best first. */
  readonly rows = input.required<readonly BoardRow[]>();
  /** Local user id of the viewer, to mark their row. */
  readonly meId = input<number | null>(null);
  /** Unit shown after each value ("XP", "kills"…). */
  readonly unit = input('');
  /** Accessible name of the list. */
  readonly label = input('');

  protected readonly showAll = signal(false);

  protected readonly podium = computed(() => this.rows().slice(0, 3));
  private readonly rest = computed(() => this.rows().slice(3));
  protected readonly listRows = computed(() =>
    this.showAll() ? this.rest() : this.rest().filter((row) => row.rank <= LIST_UNTIL_RANK),
  );
  protected readonly hiddenCount = computed(() => this.rest().length - this.listRows().length);

  /** The viewer's row when the shortened list does not reach it. */
  protected readonly pinnedMe = computed(() => {
    const id = this.meId();
    if (id == null || this.showAll()) return null;
    const visible = new Set([...this.podium(), ...this.listRows()]);
    const mine = this.rows().find((row) => row.userId === id);
    return mine && !visible.has(mine) ? mine : null;
  });

  protected isMe(row: BoardRow): boolean {
    const id = this.meId();
    return id != null && row.userId === id;
  }

  protected format(value: number): string {
    return value.toLocaleString();
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
