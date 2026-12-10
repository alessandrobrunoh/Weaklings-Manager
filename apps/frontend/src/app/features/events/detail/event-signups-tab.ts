import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import type { EventParticipant, EventRosterSeat } from '../../../core/models/api.models';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Avatar } from '../../../shared/components/avatar/avatar';
import { EmptyState } from '../../../shared/components/empty-state/empty-state';
import { Icon } from '../../../shared/components/icon/icon';
import { Tabs, type TabOption } from '../../../shared/components/tabs/tabs';
import { EventGuildBadge } from './event-guild-badge';
import { roleColorVar, seatPartyLabel } from './roster-lobby';
import { participantChoices, type ParticipantChoice } from './signup-choices';

type SignupFilter = 'all' | 'waiting' | 'seated';

const RANK_LABEL_KEYS: readonly TranslationKey[] = [
  'events.lobby.firstChoice',
  'events.lobby.secondChoice',
  'events.lobby.thirdChoice',
];

/** One sign-up row: the member, their ordered choices and where they sit. */
interface SignupRow {
  readonly participant: EventParticipant;
  readonly seat: EventRosterSeat | null;
  readonly choices: readonly ParticipantChoice[];
}

/**
 * Manager's "Sign-ups" tab: every signed-up member with their up to three build choices in
 * order and where they sit (or that they wait for a seat), searchable (by name or any choice)
 * and filterable, with Add member and Remove from event.
 */
@Component({
  selector: 'app-event-signups-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, EmptyState, EventGuildBadge, Icon, Tabs],
  template: `
    <section class="signups" aria-labelledby="signups-title">
      <header class="signups__head">
        <div>
          <h2 id="signups-title" class="signups__title">{{ t('events.page.signupsTitle') }}</h2>
          <p class="signups__hint">
            {{ t('events.page.signupsSummary', { total: participants().length, waiting: waitingCount() }) }}
          </p>
        </div>
        @if (canManage()) {
          <button type="button" class="btn btn--soft" [disabled]="busy()" (click)="addMember.emit()">
            <app-icon name="plus" size="1rem" />
            {{ t('events.lobby.addMember') }}
          </button>
        }
      </header>

      <div class="signups__filters">
        <input
          class="input signups__search"
          type="search"
          [attr.aria-label]="t('events.lobby.benchSearch')"
          [placeholder]="t('events.lobby.benchSearch')"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
        />
        <app-tabs
          variant="segmented"
          [options]="filterOptions()"
          [active]="filter()"
          [ariaLabel]="t('events.page.signupsFilter')"
          (activeChange)="filter.set($any($event))"
        />
      </div>

      @if (rows().length > 0) {
        <ul class="signups__list">
          @for (row of rows(); track row.participant.user_id) {
            <li class="signup-row" [class.signup-row--me]="row.participant.user_id === currentUserId()">
              <app-avatar [username]="row.participant.username" size="sm" />
              <div class="signup-row__who">
                <p class="signup-row__name">
                  {{ row.participant.username }}
                  @if (row.participant.user_id === currentUserId()) {
                    <span class="signup-row__you">{{ t('events.lobby.you') }}</span>
                  }
                  <app-event-guild-badge [guild]="row.participant.guild" />
                </p>
                @if (row.participant.primary_build_id === null) {
                  <p class="signup-row__choices">{{ t('events.page.fillTitle') }}</p>
                } @else {
                  <ol class="signup-row__choices signup-row__choices--ranked">
                    @for (choice of row.choices; track choice.buildId) {
                      <li class="signup-choice">
                        <span class="signup-choice__rank" aria-hidden="true">{{ choice.rank }}</span>
                        <span class="sr-only">{{ rankLabel(choice.rank) }}:</span>
                        {{ choice.name }}
                      </li>
                    }
                  </ol>
                }
              </div>
              @if (row.seat; as seat) {
                <span class="signup-row__status" [style.--accent]="roleColor(seat.role)">
                  <span class="signup-row__dot" aria-hidden="true"></span>
                  {{ t('events.page.seatedAs', { party: partyName(seat), build: seat.build_name }) }}
                </span>
              } @else {
                <span class="signup-row__status signup-row__status--waiting">
                  {{ t('events.lobby.statusWaiting') }}
                </span>
              }
              @if (canManage()) {
                <button
                  type="button"
                  class="icon-btn icon-btn--danger"
                  [disabled]="busy()"
                  [attr.aria-label]="t('events.detail.remove_participant') + ': ' + row.participant.username"
                  [title]="t('events.detail.remove_participant')"
                  (click)="remove.emit(row.participant)"
                >
                  <app-icon name="user-x" size="1rem" />
                </button>
              }
            </li>
          }
        </ul>
      } @else {
        <app-empty-state
          icon="users"
          [message]="participants().length === 0 ? t('events.detail.no_participants') : t('common.empty')"
        />
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    .signups {
      display: grid;
      gap: 1.25rem;
    }
    .signups__head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 1rem;
    }
    .signups__title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.375rem;
      font-weight: 700;
    }
    .signups__hint {
      margin: 0.25rem 0 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
    }
    .signups__filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem;
    }
    .signups__search {
      flex: 1 1 16rem;
      max-width: 24rem;
    }
    .signups__list {
      display: grid;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .signup-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem 1rem;
      padding: 0.75rem 1rem;
      border-radius: var(--radius-lg);
      background: var(--color-surface);
    }
    .signup-row--me {
      background: color-mix(in srgb, var(--color-primary) 7%, var(--color-surface));
    }
    .signup-row__who {
      flex: 1 1 14rem;
      min-width: 0;
    }
    .signup-row__name {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 700;
    }
    .signup-row__you {
      padding: 0.0625rem 0.4375rem;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--color-primary) 14%, transparent);
      color: var(--color-primary);
      font-size: 0.6875rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .signup-row__choices {
      margin: 0.125rem 0 0;
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
    }
    .signup-row__choices--ranked {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem 0.75rem;
      padding: 0;
      list-style: none;
    }
    .signup-choice {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
    }
    .signup-choice:first-child {
      color: var(--color-text);
      font-weight: 600;
    }
    .signup-choice__rank {
      display: inline-grid;
      place-items: center;
      min-width: 1.125rem;
      height: 1.125rem;
      padding: 0 0.25rem;
      border-radius: var(--radius-full);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 0.6875rem;
      font-weight: 800;
    }
    .signup-row__status {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.3125rem 0.625rem;
      border-radius: var(--radius-full);
      background: var(--color-surface-2);
      color: var(--color-text);
      font-size: 0.75rem;
      font-weight: 700;
    }
    .signup-row__status--waiting {
      color: var(--color-warning);
    }
    .signup-row__dot {
      width: 0.4375rem;
      height: 0.4375rem;
      border-radius: 50%;
      background: var(--accent);
    }
    .icon-btn {
      display: inline-grid;
      place-items: center;
      width: 2.5rem;
      height: 2.5rem;
      border: 0;
      border-radius: var(--radius-md);
      background: transparent;
      color: var(--color-text-secondary);
      cursor: pointer;
    }
    .icon-btn:hover:not(:disabled) {
      background: var(--color-surface-2);
      color: var(--color-danger, var(--color-error));
    }
    .icon-btn:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .icon-btn:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
  `,
})
export class EventSignupsTab {
  private readonly translate = inject(TranslateService);

  readonly participants = input<readonly EventParticipant[]>([]);
  readonly seats = input<readonly EventRosterSeat[]>([]);
  readonly currentUserId = input<number | null>(null);
  readonly canManage = input(false);
  readonly busy = input(false);

  readonly addMember = output<void>();
  readonly remove = output<EventParticipant>();

  protected readonly query = signal('');
  protected readonly filter = signal<SignupFilter>('all');

  private readonly seatByUser = computed(() => {
    const map = new Map<number, EventRosterSeat>();
    for (const seat of this.seats()) {
      if (seat.participant) map.set(seat.participant.user_id, seat);
    }
    return map;
  });

  protected readonly waitingCount = computed(
    () => this.participants().filter((member) => !this.seatByUser().has(member.user_id)).length,
  );

  protected readonly filterOptions = computed<TabOption[]>(() => [
    { id: 'all', label: this.t('events.page.filterAll'), count: this.participants().length },
    { id: 'waiting', label: this.t('events.page.filterWaiting'), count: this.waitingCount() },
    {
      id: 'seated',
      label: this.t('events.page.filterSeated'),
      count: this.participants().length - this.waitingCount(),
    },
  ]);

  protected readonly rows = computed<SignupRow[]>(() => {
    const query = this.query().trim().toLowerCase();
    const filter = this.filter();
    return this.participants()
      .map((participant) => ({
        participant,
        seat: this.seatByUser().get(participant.user_id) ?? null,
        choices: participantChoices(participant),
      }))
      .filter((row) => (filter === 'all' ? true : filter === 'seated' ? row.seat !== null : row.seat === null))
      .filter(
        (row) =>
          !query ||
          row.participant.username.toLowerCase().includes(query) ||
          row.choices.some((choice) => choice.name.toLowerCase().includes(query)),
      );
  });

  /** "1st choice", "2nd choice", "3rd choice" for screen readers. */
  protected rankLabel(rank: number): string {
    return this.t(RANK_LABEL_KEYS[rank - 1] ?? 'events.lobby.thirdChoice');
  }

  protected roleColor(role: string): string {
    return roleColorVar(role);
  }

  protected partyName(seat: EventRosterSeat): string {
    return seatPartyLabel(seat, (position) => this.t('events.lobby.party', { number: position }));
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
