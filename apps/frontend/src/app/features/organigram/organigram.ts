import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  LogisticsMemberView,
  LogisticsView,
  OrganigramView,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { busHalves, contactsOf, helpTopics, logisticsIcon, unitTone } from './organigram-shared';

/** Someone in the leadership box. */
interface Leader {
  readonly userId: number;
  readonly name: string;
  readonly role: string;
  /** Holds the top staff role: gold ring and crown. */
  readonly top: boolean;
}

/** A unit column under the leadership box. */
interface Branch {
  readonly unit: LogisticsView;
  readonly tone: string;
  /** Shown in the card: the leads, or everyone when the unit has none. */
  readonly contacts: readonly LogisticsMemberView[];
  /** Listed under the card. */
  readonly others: readonly LogisticsMemberView[];
  readonly onPath: boolean;
  readonly goldLeft: boolean;
  readonly goldRight: boolean;
}

/**
 * The guild structure for every member: the leadership on top, one column per logistics unit
 * under it, and "I need help with" topics (the members' duties) that light the path to whom to
 * ask. Read-only; the officers edit it on `/admin/organigram`.
 */
@Component({
  selector: 'app-organigram',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, EmptyState, ErrorState, Icon, Loading],
  styles: `
    :host {
      --path: var(--color-warning);
      --line: var(--color-border-strong);
      display: block;
    }
    p,
    h1,
    h2,
    h3,
    ul {
      margin: 0;
    }
    ul {
      padding: 0;
      list-style: none;
    }
    .page {
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
      width: 100%;
      max-width: 90rem;
      margin-inline: auto;
      padding-block: 0.5rem 3rem;
    }

    /* ---- Header ---- */
    .head {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 0.75rem;
    }
    .tally {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.25rem 0.625rem;
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      font-weight: 600;
    }
    .title {
      color: var(--color-text);
      font-size: clamp(2rem, 5vw, 2.75rem);
      font-weight: 800;
      line-height: 1.1;
    }
    .subtitle {
      color: var(--color-text-secondary);
      font-size: 1rem;
    }

    /* ---- I need help with ---- */
    .help {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem 1rem;
    }
    .help__label {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
    }
    .help__chips {
      display: flex;
      flex: 1 1 24rem;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .topic {
      padding: 0.375rem 0.75rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      color: var(--color-text);
      font: inherit;
      font-size: 0.8125rem;
      font-weight: 600;
      cursor: pointer;
    }
    .topic:hover {
      border-color: var(--line);
    }
    .topic:focus-visible {
      outline: 2px solid var(--path);
      outline-offset: 2px;
    }
    .topic[aria-pressed='true'] {
      border-color: var(--path);
      background: color-mix(in oklab, var(--path) 18%, transparent);
    }
    .help__answer {
      flex: 0 1 auto;
      margin-left: auto;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      text-align: right;
    }
    .help__answer strong {
      color: var(--path);
      font-weight: 700;
    }

    /* ---- Board ---- */
    .board {
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: clamp(1rem, 3vw, 2rem);
      overflow-x: auto;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }

    /* Leadership box */
    .council {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      max-width: 100%;
      padding: 1rem 1.25rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-cards);
      background: var(--color-surface-2);
    }
    .label {
      color: var(--color-text-secondary);
      font-size: 0.6875rem;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .council__people {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.75rem 1.5rem;
    }
    .leader {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-width: 0;
      padding: 0.25rem;
    }
    .leader--top {
      padding: 0.25rem 0.875rem 0.25rem 0.25rem;
      border: 1px solid color-mix(in oklab, var(--path) 55%, transparent);
      border-radius: var(--radius-pills);
      background: color-mix(in oklab, var(--path) 10%, transparent);
    }
    .ring {
      display: inline-flex;
      flex: 0 0 auto;
      border-radius: var(--radius-full);
    }
    .leader--top .ring {
      box-shadow: 0 0 0 2px var(--path);
    }
    .who {
      display: flex;
      flex-direction: column;
      min-width: 0;
      line-height: 1.25;
    }
    .who__name {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      overflow: hidden;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 700;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .who__name app-icon {
      color: var(--path);
    }
    .who__sub {
      overflow: hidden;
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .leader--top .who__sub {
      color: var(--path);
      font-weight: 600;
    }

    /* The stem from the leadership box down to the line joining the units. */
    .trunk {
      width: 2px;
      height: 1.75rem;
      background: var(--line);
    }
    .board--path .trunk {
      background: var(--path);
    }

    /* Unit columns: each owns half of the joining line on each side. */
    .branches {
      display: flex;
      justify-content: center;
      width: 100%;
    }
    .branch {
      position: relative;
      display: flex;
      flex: 1 1 0;
      flex-direction: column;
      min-width: 13rem;
      max-width: 20rem;
      padding-inline: 0.5rem;
    }
    .branches--rooted .branch::before,
    .branches--rooted .branch::after {
      content: '';
      position: absolute;
      top: 0;
      width: 50%;
      border-top: 2px solid var(--line);
    }
    .branches--rooted .branch::before {
      left: 0;
    }
    .branches--rooted .branch::after {
      right: 0;
    }
    .branches--rooted .branch:first-child::before,
    .branches--rooted .branch:last-child::after {
      display: none;
    }
    .branches--rooted .branch--gold-left::before,
    .branches--rooted .branch--gold-right::after {
      border-top-color: var(--path);
    }
    .branch__drop {
      display: none;
      align-self: center;
      width: 2px;
      height: 1.5rem;
      background: var(--line);
    }
    .branches--rooted .branch__drop {
      display: block;
    }
    .branch--path .branch__drop {
      background: var(--path);
    }

    /* Unit card */
    .unit {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      padding: 0.875rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-cards);
      background: var(--color-surface-2);
    }
    .branch--path .unit {
      border-color: var(--path);
      box-shadow: 0 0 0 1px var(--path);
    }
    .unit__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .unit__name {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-width: 0;
      color: var(--unit-tone);
      font-size: 0.75rem;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .unit__count {
      flex: 0 0 auto;
      color: var(--color-text-secondary);
      font-size: 0.75rem;
    }
    .unit__desc {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      line-height: 1.35;
    }
    .unit__empty {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
    }
    .people {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .person {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-width: 0;
      padding: 0.375rem;
      border-radius: var(--radius-item);
    }
    .person--target {
      background: color-mix(in oklab, var(--path) 16%, transparent);
    }
    .person--target .ring {
      box-shadow: 0 0 0 2px var(--path);
    }
    .person--target .who__name {
      color: var(--path);
    }

    /* The team under the card, hanging from a rail. */
    .crew {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin: 0.5rem 0 0 1.25rem;
      padding-left: 0.75rem;
    }
    .crew::before {
      content: '';
      position: absolute;
      top: -0.5rem;
      bottom: 1.25rem;
      left: 0;
      width: 2px;
      background: var(--line);
    }
    .crew .person {
      position: relative;
    }
    .crew .person::before {
      content: '';
      position: absolute;
      top: 50%;
      left: -0.75rem;
      width: 0.75rem;
      border-top: 2px solid var(--line);
    }
    .crew .person--target::before {
      border-top-color: var(--path);
    }

    /* Narrow screens: the units stack under the leadership box. */
    @media (max-width: 48rem) {
      .branches {
        flex-direction: column;
        gap: 1rem;
      }
      .branch {
        min-width: 0;
        max-width: none;
        padding-inline: 0;
      }
      .branches--rooted .branch::before,
      .branches--rooted .branch::after,
      .branches--rooted .branch__drop {
        display: none;
      }
      .trunk {
        height: 1rem;
      }
      .help__answer {
        margin-left: 0;
        text-align: left;
      }
    }
    @media (forced-colors: active) {
      .person--target,
      .topic[aria-pressed='true'],
      .branch--path .unit {
        outline: 2px solid Highlight;
      }
    }
  `,
  template: `
    <div class="page">
      <header class="head">
        @if (view()) {
          <p class="tally">
            <app-icon name="users" size="0.875rem" />
            {{ summary() }}
          </p>
        }
        <h1 class="title">{{ t('organigram.title') }}</h1>
        <p class="subtitle">{{ t('organigram.subtitle') }}</p>
      </header>

      @if (state() === 'loading') {
        <app-loading variant="detail" [label]="t('common.loading')" />
      } @else if (state() === 'error') {
        <app-error-state
          [message]="t('organigram.loadError')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else if (leaders().length === 0 && branches().length === 0) {
        <app-empty-state icon="users" [message]="t('organigram.empty')" />
      } @else {
        @if (topics().length > 0) {
          <div class="help">
            <span id="organigram-help" class="help__label">{{ t('organigram.needHelp') }}</span>
            <div class="help__chips" role="group" aria-labelledby="organigram-help">
              @for (topic of topics(); track topic.key) {
                <button
                  type="button"
                  class="topic"
                  [attr.aria-pressed]="selected() === topic.key"
                  (click)="pick(topic.key)"
                >
                  {{ topic.label }}
                </button>
              }
            </div>
            <p class="help__answer" aria-live="polite" data-testid="help-answer">
              @if (answer(); as text) {
                <strong>{{ text }}</strong> · {{ t('organigram.pathHint') }}
              } @else {
                {{ t('organigram.pickTopic') }}
              }
            </p>
          </div>
        }

        <section
          class="board"
          [class.board--path]="selected()"
          [attr.aria-label]="t('organigram.title')"
        >
          @if (leaders().length > 0) {
            <div class="council">
              <h2 id="organigram-leadership" class="label">{{ t('organigram.leadership') }}</h2>
              <ul class="council__people" aria-labelledby="organigram-leadership">
                @for (leader of leaders(); track leader.userId) {
                  <li class="leader" [class.leader--top]="leader.top">
                    <span class="ring">
                      <app-avatar [userId]="leader.userId" [username]="leader.name" size="md" />
                    </span>
                    <span class="who">
                      <span class="who__name">
                        {{ leader.name }}
                        @if (leader.top) {
                          <app-icon name="crown" size="0.875rem" />
                        }
                      </span>
                      <span class="who__sub">{{ leader.role }}</span>
                    </span>
                  </li>
                }
              </ul>
            </div>
            @if (branches().length > 0) {
              <div class="trunk" aria-hidden="true"></div>
            }
          }

          @if (branches().length > 0) {
            <ul
              class="branches"
              [class.branches--rooted]="leaders().length > 0"
              [attr.aria-label]="t('organigram.logistics')"
            >
              @for (branch of branches(); track branch.unit.id) {
                <li
                  class="branch"
                  [class.branch--path]="branch.onPath"
                  [class.branch--gold-left]="branch.goldLeft"
                  [class.branch--gold-right]="branch.goldRight"
                  [style.--unit-tone]="branch.tone"
                  [attr.data-unit]="branch.unit.id"
                >
                  <span class="branch__drop" aria-hidden="true"></span>
                  <article
                    class="unit"
                    [attr.aria-labelledby]="'organigram-unit-' + branch.unit.id"
                  >
                    <div class="unit__head">
                      <h3 class="unit__name" [id]="'organigram-unit-' + branch.unit.id">
                        <app-icon [name]="icon(branch.unit)" size="1rem" />
                        {{ branch.unit.name }}
                      </h3>
                      <span class="unit__count">{{ peopleLabel(branch.unit.members.length) }}</span>
                    </div>
                    @if (branch.unit.description) {
                      <p class="unit__desc">{{ branch.unit.description }}</p>
                    }
                    @if (branch.contacts.length === 0) {
                      <p class="unit__empty">{{ t('organigram.unitEmpty') }}</p>
                    } @else {
                      <ul class="people contacts">
                        @for (member of branch.contacts; track member.user_id) {
                          <li class="person" [class.person--target]="isTarget(branch.unit, member)">
                            <span class="ring">
                              <app-avatar
                                [userId]="member.user_id"
                                [username]="member.display_name"
                                size="md"
                              />
                            </span>
                            <span class="who">
                              <span class="who__name">{{ member.display_name }}</span>
                              @if (contactLine(member); as line) {
                                <span class="who__sub">{{ line }}</span>
                              }
                            </span>
                          </li>
                        }
                      </ul>
                    }
                  </article>
                  @if (branch.others.length > 0) {
                    <ul
                      class="crew"
                      [attr.aria-label]="t('organigram.crewOf', { unit: branch.unit.name })"
                    >
                      @for (member of branch.others; track member.user_id) {
                        <li class="person" [class.person--target]="isTarget(branch.unit, member)">
                          <span class="ring">
                            <app-avatar
                              [userId]="member.user_id"
                              [username]="member.display_name"
                              size="sm"
                            />
                          </span>
                          <span class="who">
                            <span class="who__name">{{ member.display_name }}</span>
                            @if (member.duty || member.role_name; as line) {
                              <span class="who__sub">{{ line }}</span>
                            }
                          </span>
                        </li>
                      }
                    </ul>
                  }
                </li>
              }
            </ul>
          }
        </section>
      }
    </div>
  `,
})
export class Organigram {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  protected readonly view = signal<OrganigramView | null>(null);
  protected readonly state = signal<'loading' | 'error' | 'ready'>('loading');
  /** The picked help topic's key. */
  protected readonly selected = signal<string | null>(null);

  protected readonly topics = computed(() => helpTopics(this.view()?.logistics ?? []));

  private readonly selectedTopic = computed(
    () => this.topics().find((topic) => topic.key === this.selected()) ?? null,
  );

  /** `unitId:userId` of the people to ask about the picked topic. */
  private readonly targets = computed(
    () =>
      new Set(
        (this.selectedTopic()?.targets ?? []).map((target) => `${target.unitId}:${target.userId}`),
      ),
  );

  /** "N people · 1 Guild Master · 2 Council · …" */
  protected readonly summary = computed(() => {
    const v = this.view();
    if (!v) return '';
    const people = new Set<number>();
    for (const role of v.roles) for (const member of role.members) people.add(member.user_id);
    for (const unit of v.logistics) for (const member of unit.members) people.add(member.user_id);
    const roles = v.roles
      .filter((role) => role.members.length > 0)
      .map((role) => `${role.members.length} ${role.role_name}`);
    return [this.peopleLabel(people.size), ...roles].join(' · ');
  });

  /**
   * The staff who run no unit, top role first, each once under their highest role. Whoever holds
   * the top role stays here even when they also run a unit.
   */
  protected readonly leaders = computed<Leader[]>(() => {
    const v = this.view();
    if (!v) return [];
    const inUnits = new Set(v.logistics.flatMap((unit) => unit.members.map((m) => m.user_id)));
    const seen = new Set<number>();
    const leaders: Leader[] = [];
    v.roles.forEach((role, rank) => {
      for (const member of role.members) {
        if (seen.has(member.user_id)) continue;
        seen.add(member.user_id);
        if (rank > 0 && inUnits.has(member.user_id)) continue;
        leaders.push({
          userId: member.user_id,
          name: member.display_name,
          role: role.role_name,
          top: rank === 0,
        });
      }
    });
    return leaders;
  });

  protected readonly branches = computed<Branch[]>(() => {
    const units = this.view()?.logistics ?? [];
    const lit = new Set((this.selectedTopic()?.targets ?? []).map((target) => target.unitId));
    const litIndexes = units.flatMap((unit, index) => (lit.has(unit.id) ? [index] : []));
    return units.map((unit, index) => {
      const contacts = contactsOf(unit);
      const halves = busHalves(index, units.length, litIndexes);
      return {
        unit,
        tone: unitTone(index),
        contacts,
        others: unit.members.filter((member) => !contacts.includes(member)),
        onPath: lit.has(unit.id),
        goldLeft: halves.left,
        goldRight: halves.right,
      };
    });
  });

  /** "Ask Aurik in Treasury", or several joined with "or". */
  protected readonly answer = computed(() => {
    const topic = this.selectedTopic();
    if (!topic) return null;
    return topic.targets
      .map((target) => this.t('organigram.askIn', { name: target.name, unit: target.unitName }))
      .join(` ${this.t('organigram.or')} `);
  });

  constructor() {
    void this.load();
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected icon = logisticsIcon;

  protected peopleLabel(count: number): string {
    return count === 1
      ? this.t('organigram.people.one')
      : this.t('organigram.people.other', { count });
  }

  /** Role and duty under a name in a unit card. */
  protected contactLine(member: LogisticsMemberView): string {
    return [member.role_name, member.duty].filter(Boolean).join(' · ');
  }

  protected isTarget(unit: LogisticsView, member: LogisticsMemberView): boolean {
    return this.targets().has(`${unit.id}:${member.user_id}`);
  }

  /** Picks a topic; picking it again clears it. */
  protected pick(key: string): void {
    this.selected.update((current) => (current === key ? null : key));
  }

  async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.view.set(await firstValueFrom(this.api.get<OrganigramView>('api/organigram')));
      this.state.set('ready');
    } catch {
      this.state.set('error');
    }
  }
}
