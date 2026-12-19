import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  LogisticsMemberView,
  LogisticsView,
  OrganigramRoleView,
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
import { contactsOf, logisticsIcon, matchesQuery, unitTone } from './organigram-shared';

/** A staff tier as shown: the role and the members left after the search filter. */
interface TierView {
  readonly role: OrganigramRoleView;
  readonly members: OrganigramRoleView['members'];
  /** 0 for the top of the chain. */
  readonly rank: number;
}

/** A unit as shown: its contacts (leads, else everyone) and the rest of its members. */
interface UnitCard {
  readonly unit: LogisticsView;
  readonly tone: string;
  readonly contacts: LogisticsMemberView[];
  readonly others: LogisticsMemberView[];
  readonly hasLeads: boolean;
}

/**
 * The guild organigram for every member: the chain of command (staff roles, top first) and the
 * logistics units with whom to ask, so anyone knows where to turn. Read-only; the officers edit it
 * on `/admin/organigram`.
 */
@Component({
  selector: 'app-organigram',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, EmptyState, ErrorState, Icon, Loading],
  styles: `
    :host {
      display: block;
    }
    p,
    h1,
    h2,
    h3 {
      margin: 0;
    }
    .page {
      display: flex;
      flex-direction: column;
      gap: 2.5rem;
      width: 100%;
      max-width: 90rem;
      margin-inline: auto;
      padding-block: 0.5rem 3rem;
    }

    /* ---- Hero ---- */
    .hero {
      position: relative;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1.5rem 2rem;
      padding: clamp(1.5rem, 3vw, 2.5rem);
      overflow: hidden;
      border-radius: var(--radius-panels);
      background:
        radial-gradient(
          120% 140% at 100% 0%,
          color-mix(in oklab, var(--color-warning) 14%, transparent) 0%,
          transparent 55%
        ),
        var(--color-surface);
    }
    .emblem {
      display: grid;
      flex: 0 0 auto;
      place-items: center;
      width: 5.5rem;
      height: 5.5rem;
      border: 0.25rem solid var(--color-warning);
      border-radius: var(--radius-dialogs);
      background: color-mix(in oklab, var(--color-warning) 12%, var(--color-surface-2));
      color: var(--color-warning);
      transform: rotate(-4deg);
    }
    .hero__text {
      display: flex;
      flex: 1 1 18rem;
      flex-direction: column;
      gap: 0.5rem;
      min-width: 0;
    }
    .hero__title {
      color: var(--color-text);
      font-size: clamp(2rem, 5vw, 2.75rem);
      font-weight: 800;
      line-height: 1.1;
    }
    .hero__subtitle {
      max-width: 40rem;
      color: var(--color-text-secondary);
      font-size: 1.0625rem;
      font-weight: 500;
    }
    .stats {
      display: flex;
      flex-wrap: wrap;
      gap: 1rem 2rem;
      margin: 0;
    }
    .stat {
      display: flex;
      flex-direction: column-reverse;
      gap: 0.125rem;
    }
    .stat dd {
      margin: 0;
      color: var(--color-text);
      font-size: 1.75rem;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      line-height: 1.1;
    }
    .stat dt {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 600;
    }

    /* ---- Search ---- */
    .search {
      position: relative;
      max-width: 32rem;
    }
    .search app-icon {
      position: absolute;
      top: 50%;
      left: 1rem;
      color: var(--color-text-tertiary);
      transform: translateY(-50%);
      pointer-events: none;
    }
    .search .input {
      width: 100%;
      padding-left: 2.75rem;
    }

    /* ---- Sections ---- */
    .section {
      display: flex;
      flex-direction: column;
      gap: 1.25rem;
      min-width: 0;
    }
    .section__head {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .section__title {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      color: var(--color-text);
      font-size: 1.5rem;
      font-weight: 800;
    }
    .section__hint {
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
    }

    /* ---- Chain of command ---- */
    .chain {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tier {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 1rem;
      padding: 1.5rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
      text-align: center;
    }
    .tier + .tier {
      margin-top: 2rem;
    }
    /* The link between two tiers: the chain reads top-down. */
    .tier + .tier::before {
      content: '';
      position: absolute;
      top: -2rem;
      left: 50%;
      width: 0.25rem;
      height: 2rem;
      border-radius: var(--radius-full);
      background: color-mix(in oklab, var(--tier-tone) 45%, var(--color-surface-3));
      transform: translateX(-50%);
    }
    .tier--top {
      background:
        linear-gradient(
          180deg,
          color-mix(in oklab, var(--color-warning) 12%, transparent),
          transparent 70%
        ),
        var(--color-surface);
      box-shadow: inset 0 0 0 2px color-mix(in oklab, var(--color-warning) 55%, transparent);
    }
    .tier__head {
      display: inline-flex;
      align-items: center;
      gap: 0.625rem;
    }
    .tier__badge {
      display: grid;
      place-items: center;
      width: 2.25rem;
      height: 2.25rem;
      border-radius: var(--radius-lg);
      background: color-mix(in oklab, var(--tier-tone) 18%, transparent);
      color: var(--tier-tone);
    }
    .tier__name {
      color: var(--color-text);
      font-size: 1.25rem;
      font-weight: 800;
    }
    .tier__count {
      padding: 0.125rem 0.625rem;
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .people {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 1rem 1.25rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .person {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.5rem;
      width: 7.5rem;
      min-width: 0;
    }
    .person__ring {
      padding: 0.1875rem;
      border-radius: var(--radius-full);
      background: var(--tier-tone);
    }
    .person__ring app-avatar {
      display: block;
      border: 0.1875rem solid var(--color-surface);
      border-radius: var(--radius-full);
    }
    .person__name {
      max-width: 100%;
      overflow: hidden;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 700;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tier__empty {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
    }

    /* ---- Logistics ---- */
    .units {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .unit {
      display: flex;
      flex-direction: column;
      gap: 1.25rem;
      min-width: 0;
      padding: 1.5rem;
      border-radius: var(--radius-panels);
      background:
        linear-gradient(
          160deg,
          color-mix(in oklab, var(--unit-tone) 12%, transparent) 0%,
          transparent 45%
        ),
        var(--color-surface);
    }
    .unit__head {
      display: flex;
      align-items: flex-start;
      gap: 1rem;
    }
    .unit__icon {
      display: grid;
      flex: 0 0 auto;
      place-items: center;
      width: 3.25rem;
      height: 3.25rem;
      border-radius: var(--radius-xl);
      background: color-mix(in oklab, var(--unit-tone) 20%, transparent);
      color: var(--unit-tone);
    }
    .unit__title {
      color: var(--color-text);
      font-size: 1.1875rem;
      font-weight: 800;
      line-height: 1.25;
    }
    .unit__desc {
      margin-top: 0.25rem;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      line-height: 1.35;
    }
    .label {
      color: var(--color-text-tertiary);
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .contacts,
    .crew {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .contact {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
      padding: 0.625rem 0.75rem;
      border-radius: var(--radius-lg);
      background: var(--color-surface-2);
    }
    .contact__text {
      display: flex;
      flex: 1 1 auto;
      flex-direction: column;
      min-width: 0;
    }
    .contact__name {
      overflow: hidden;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 700;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .contact__role {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
    }
    .lead-tag {
      display: inline-flex;
      flex: 0 0 auto;
      align-items: center;
      gap: 0.25rem;
      padding: 0.125rem 0.5rem;
      border-radius: var(--radius-pills);
      background: color-mix(in oklab, var(--color-warning) 16%, transparent);
      color: var(--color-text);
      font-size: 0.75rem;
      font-weight: 700;
    }
    .lead-tag app-icon {
      color: var(--color-warning);
    }
    .crew {
      flex-direction: row;
      flex-wrap: wrap;
    }
    .crew__member {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      max-width: 100%;
      padding: 0.25rem 0.75rem 0.25rem 0.25rem;
      border-radius: var(--radius-pills);
      background: var(--color-surface-2);
      font-size: 0.8125rem;
      font-weight: 600;
    }
    .crew__member span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .crew__role {
      color: var(--color-text-secondary);
      font-weight: 500;
    }
    .unit__empty {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
    }

    @media (max-width: 40rem) {
      .emblem {
        width: 4.25rem;
        height: 4.25rem;
      }
      .person {
        width: 6rem;
      }
    }
  `,
  template: `
    <div class="page">
      <header class="hero">
        <div class="emblem" aria-hidden="true">
          <app-icon name="landmark" size="2.5rem" />
        </div>
        <div class="hero__text">
          <h1 class="hero__title">{{ t('organigram.title') }}</h1>
          <p class="hero__subtitle">{{ t('organigram.subtitle') }}</p>
        </div>
        @if (view(); as v) {
          <dl class="stats">
            <div class="stat">
              <dt>{{ t('organigram.stats.staff') }}</dt>
              <dd>{{ staffCount() }}</dd>
            </div>
            <div class="stat">
              <dt>{{ t('organigram.stats.logistics') }}</dt>
              <dd>{{ v.logistics.length }}</dd>
            </div>
          </dl>
        }
      </header>

      @if (state() === 'loading') {
        <app-loading variant="detail" [label]="t('common.loading')" />
      } @else if (state() === 'error') {
        <app-error-state
          [message]="t('organigram.loadError')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else {
        <div class="search" role="search">
          <app-icon name="search" size="1.125rem" />
          <label class="sr-only" for="organigram-search">{{ t('organigram.search') }}</label>
          <input
            id="organigram-search"
            class="input"
            type="search"
            autocomplete="off"
            [placeholder]="t('organigram.search')"
            [value]="query()"
            (input)="onQuery($event)"
          />
        </div>

        @if (query().trim() && tiers().length === 0 && units().length === 0) {
          <app-empty-state
            icon="search"
            [message]="t('organigram.noMatches')"
            [hint]="t('organigram.noMatchesHint')"
          />
        }

        @if (!query().trim() || tiers().length > 0) {
          <section class="section" aria-labelledby="organigram-command">
            <div class="section__head">
              <h2 id="organigram-command" class="section__title">
                <app-icon name="award" size="1.375rem" />
                {{ t('organigram.command') }}
              </h2>
              <p class="section__hint">{{ t('organigram.commandHint') }}</p>
            </div>
            @if (tiers().length === 0) {
              <app-empty-state icon="users" [message]="t('organigram.commandEmpty')" />
            } @else {
              <ol class="chain">
                @for (tier of tiers(); track tier.role.role_id) {
                  <li
                    class="tier"
                    [class.tier--top]="tier.rank === 0"
                    [style.--tier-tone]="tierTone(tier.rank)"
                    [attr.data-role]="tier.role.role_id"
                  >
                    <div class="tier__head">
                      <span class="tier__badge" aria-hidden="true">
                        <app-icon [name]="tier.rank === 0 ? 'award' : 'shield'" size="1.125rem" />
                      </span>
                      <h3 class="tier__name">{{ tier.role.role_name }}</h3>
                      <span class="tier__count">
                        <span class="sr-only">{{ t('organigram.memberCount') }}:</span>
                        {{ tier.members.length }}
                      </span>
                    </div>
                    @if (tier.members.length === 0) {
                      <p class="tier__empty">{{ t('organigram.roleVacant') }}</p>
                    } @else {
                      <ul class="people">
                        @for (member of tier.members; track member.user_id) {
                          <li class="person">
                            <span class="person__ring">
                              <app-avatar
                                [userId]="member.user_id"
                                [username]="member.display_name"
                                [size]="tier.rank === 0 ? 'xl' : 'lg'"
                              />
                            </span>
                            <span class="person__name" [title]="member.display_name">
                              {{ member.display_name }}
                            </span>
                          </li>
                        }
                      </ul>
                    }
                  </li>
                }
              </ol>
            }
          </section>
        }

        @if (!query().trim() || units().length > 0) {
          <section class="section" aria-labelledby="organigram-logistics">
            <div class="section__head">
              <h2 id="organigram-logistics" class="section__title">
                <app-icon name="blocks" size="1.375rem" />
                {{ t('organigram.logistics') }}
              </h2>
              <p class="section__hint">{{ t('organigram.logisticsHint') }}</p>
            </div>
            @if (units().length === 0) {
              <app-empty-state icon="building" [message]="t('organigram.logisticsEmpty')" />
            } @else {
              <ul class="units">
                @for (card of units(); track card.unit.id) {
                  <li class="unit" [style.--unit-tone]="card.tone" [attr.data-unit]="card.unit.id">
                    <div class="unit__head">
                      <span class="unit__icon" aria-hidden="true">
                        <app-icon [name]="icon(card.unit)" size="1.5rem" />
                      </span>
                      <div>
                        <h3 class="unit__title">{{ card.unit.name }}</h3>
                        @if (card.unit.description) {
                          <p class="unit__desc">{{ card.unit.description }}</p>
                        }
                      </div>
                    </div>

                    @if (card.contacts.length === 0) {
                      <p class="unit__empty">{{ t('organigram.unitEmpty') }}</p>
                    } @else {
                      <div class="contacts-block">
                        <p class="label" [id]="'unit-ask-' + card.unit.id">
                          {{ t(card.hasLeads ? 'organigram.askFirst' : 'organigram.members') }}
                        </p>
                        <ul
                          class="contacts mt-2"
                          [attr.aria-labelledby]="'unit-ask-' + card.unit.id"
                        >
                          @for (member of card.contacts; track member.user_id) {
                            <li class="contact">
                              <app-avatar
                                [userId]="member.user_id"
                                [username]="member.display_name"
                                size="md"
                              />
                              <span class="contact__text">
                                <span class="contact__name">{{ member.display_name }}</span>
                                @if (member.role_name) {
                                  <span class="contact__role">{{ member.role_name }}</span>
                                }
                              </span>
                              @if (member.is_lead) {
                                <span class="lead-tag">
                                  <app-icon name="award" size="0.875rem" />
                                  {{ t('organigram.lead') }}
                                </span>
                              }
                            </li>
                          }
                        </ul>
                      </div>
                    }

                    @if (card.others.length > 0) {
                      <div>
                        <p class="label" [id]="'unit-crew-' + card.unit.id">
                          {{ t('organigram.crew') }}
                        </p>
                        <ul class="crew mt-2" [attr.aria-labelledby]="'unit-crew-' + card.unit.id">
                          @for (member of card.others; track member.user_id) {
                            <li class="crew__member">
                              <app-avatar
                                [userId]="member.user_id"
                                [username]="member.display_name"
                                size="sm"
                              />
                              <span>{{ member.display_name }}</span>
                              @if (member.role_name) {
                                <span class="crew__role">· {{ member.role_name }}</span>
                              }
                            </li>
                          }
                        </ul>
                      </div>
                    }
                  </li>
                }
              </ul>
            }
          </section>
        }
      }
    </div>
  `,
})
export class Organigram {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  protected readonly view = signal<OrganigramView | null>(null);
  protected readonly state = signal<'loading' | 'error' | 'ready'>('loading');
  protected readonly query = signal('');

  /** Distinct people holding a staff role. */
  protected readonly staffCount = computed(() => {
    const ids = new Set<number>();
    for (const role of this.view()?.roles ?? []) {
      for (const member of role.members) ids.add(member.user_id);
    }
    return ids.size;
  });

  /** Staff tiers, top first. While searching, only tiers with a matching member or role. */
  protected readonly tiers = computed<TierView[]>(() => {
    const roles = this.view()?.roles ?? [];
    const query = this.query().trim();
    const all = roles.map((role, rank) => ({ role, members: role.members, rank }));
    if (!query) return all;
    return all
      .map((tier) =>
        matchesQuery(tier.role.role_name, query)
          ? tier
          : {
              ...tier,
              members: tier.members.filter((member) => matchesQuery(member.display_name, query)),
            },
      )
      .filter((tier) => tier.members.length > 0);
  });

  /** Unit cards in display order. While searching, a unit matches by name, note or member. */
  protected readonly units = computed<UnitCard[]>(() => {
    const units = this.view()?.logistics ?? [];
    const query = this.query().trim();
    const cards: UnitCard[] = [];
    units.forEach((unit, index) => {
      let members = unit.members;
      if (query) {
        const unitHit =
          matchesQuery(unit.name, query) || matchesQuery(unit.description ?? '', query);
        if (!unitHit) {
          members = members.filter(
            (member) =>
              matchesQuery(member.display_name, query) ||
              matchesQuery(member.role_name ?? '', query),
          );
          if (members.length === 0) return;
        }
      }
      const shown = { ...unit, members };
      const contacts = contactsOf(shown);
      const hasLeads = members.some((member) => member.is_lead);
      cards.push({
        unit,
        tone: unitTone(index),
        contacts,
        others: hasLeads ? members.filter((member) => !member.is_lead) : [],
        hasLeads,
      });
    });
    return cards;
  });

  constructor() {
    void this.load();
  }

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected icon = logisticsIcon;

  /** Gold for the top of the chain, then the brand red, then neutral. */
  protected tierTone(rank: number): string {
    if (rank === 0) return 'var(--color-warning)';
    if (rank === 1) return 'var(--color-primary)';
    return 'var(--color-text-secondary)';
  }

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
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
