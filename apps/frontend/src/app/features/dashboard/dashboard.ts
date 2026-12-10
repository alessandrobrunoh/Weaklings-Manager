import { isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionLinkStatus,
  BalanceSummary,
  EventRosterView,
  EventView,
  ProgressionPassView,
  UserMetrics,
} from '../../core/models/api.models';
import type { TranslationKey } from '../../i18n/en';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Dialog } from '../../shared/components/dialog/dialog';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import {
  countEventsWithin,
  etaDays,
  eventMassAt,
  formatCompactSilver,
  formatMassEta,
  levelProgressPercent,
  roleColor,
  roleIcon,
  roleLabelKey,
  type MassEta,
  type RoleNeed,
  type RosterGlance,
  selectUpcomingEvents,
  summarizeRoster,
  weaponArtUrl,
} from './dashboard.data';

/** A roster snapshot for one event: loaded, failed, or still on its way (absent). */
type RosterEntry = RosterGlance | 'error';

interface HeaderStat {
  readonly id: string;
  readonly value: string;
  readonly label: string;
}

interface Notice {
  readonly id: string;
  readonly icon: IconName;
  readonly text: string;
  readonly action: string;
  readonly link: string;
}

/** One "Coming up" row, already formatted. */
interface UpcomingRow {
  readonly id: number;
  readonly title: string;
  readonly weekday: string;
  readonly day: string;
  readonly meta: string;
  readonly going: string | null;
  readonly joined: boolean;
  readonly needs: readonly RoleNeed[];
}

const COMING_UP_LIMIT = 4;
const NEEDS_LIMIT = 3;
const WEEK_DAYS = 7;
const CLOCK_TICK_MS = 60_000;
const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false };

/**
 * Member home.
 *
 * A greeting with a few season figures, then the next event (when, the viewer's seat and build, and
 * what to do about it), the events after it with their open seats, and the viewer's silver and
 * season level. Every figure comes from the viewer's own endpoints plus one roster snapshot per
 * event shown; guild-wide figures live on `/intel`, finance and officer queues on `/admin`.
 */
@Component({
  selector: 'app-dashboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, EmptyState, ErrorState, Icon, Loading, RouterLink, WeaponIcon],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 2.5rem;
      width: 100%;
      max-width: 90rem;
      margin-inline: auto;
      padding-block: 0.5rem 3rem;
    }

    /* ---- Greeting banner ---- */
    .banner {
      display: flex;
      align-items: center;
      gap: 1.5rem;
    }
    .banner__logo {
      flex: 0 0 auto;
      width: 7.5rem;
      height: 6.875rem;
      object-fit: contain;
    }
    .banner__text {
      display: flex;
      flex: 1 1 0;
      flex-direction: column;
      gap: 0.5rem;
      min-width: 0;
    }
    .banner__title {
      margin: 0;
      color: var(--color-text);
      font-size: 2.5rem;
      font-weight: 800;
      line-height: 1.15;
      overflow-wrap: anywhere;
    }
    .banner__subtitle {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 1.125rem;
      font-weight: 500;
    }
    .stats {
      display: flex;
      gap: 1.75rem;
      margin: 0;
    }
    .stat {
      display: flex;
      flex-direction: column-reverse;
      align-items: flex-end;
      gap: 0.125rem;
    }
    .stat__value {
      margin: 0;
      color: var(--color-text);
      font-size: 1.375rem;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .stat__label {
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 500;
      white-space: nowrap;
    }

    /* ---- Notices ---- */
    .notices {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      margin: -1.25rem 0 0;
      padding: 0;
      list-style: none;
    }
    .notice {
      display: inline-flex;
      align-items: center;
      gap: 0.625rem;
      padding: 0.5rem 0.875rem;
      border-radius: var(--radius-pills);
      background: color-mix(in oklab, var(--color-warning) 12%, transparent);
      color: var(--color-text);
      font-size: 0.875rem;
      font-weight: 500;
      text-decoration: none;
    }
    .notice:hover {
      background: color-mix(in oklab, var(--color-warning) 18%, transparent);
    }
    .notice app-icon {
      color: var(--color-warning);
    }
    .notice__action {
      color: var(--color-warning);
      font-weight: 700;
    }

    /* ---- Next event ---- */
    .hero {
      display: flex;
      align-items: center;
      gap: 2.5rem;
      padding: 2.5rem;
      overflow: hidden;
      border: 1px solid color-mix(in oklab, var(--color-primary) 33%, transparent);
      border-radius: var(--radius-2xl);
      background: var(--color-surface);
    }
    .hero--plain {
      display: block;
      border-color: var(--color-border);
    }
    .hero__body {
      display: flex;
      flex: 1 1 0;
      flex-direction: column;
      align-items: flex-start;
      gap: 1.25rem;
      min-width: 0;
    }
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.625rem;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.375rem 0.75rem;
      border-radius: var(--radius-pills);
      font-size: 0.8125rem;
      font-weight: 700;
      white-space: nowrap;
    }
    .pill--primary {
      background: color-mix(in oklab, var(--color-primary) 12%, transparent);
      color: var(--color-primary);
      text-transform: uppercase;
    }
    .pill--warning {
      background: color-mix(in oklab, var(--color-warning) 12%, transparent);
      color: var(--color-warning);
    }
    .pill--success {
      background: color-mix(in oklab, var(--color-success) 12%, transparent);
      color: var(--color-success);
    }
    .hero__heading {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      min-width: 0;
    }
    .hero__title {
      margin: 0;
      color: var(--color-text);
      font-size: 2.75rem;
      font-weight: 800;
      line-height: 1.1;
      overflow-wrap: anywhere;
    }
    .hero__title a {
      color: inherit;
      text-decoration: none;
    }
    .hero__title a:hover {
      text-decoration: underline;
    }
    .hero__meta {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 1.0625rem;
      font-weight: 500;
    }
    .spot {
      display: flex;
      align-items: center;
      gap: 1rem;
      max-width: 100%;
      padding: 0.875rem 1.25rem 0.875rem 0.875rem;
      border-radius: var(--radius-menu);
      background: var(--color-surface-2);
    }
    .spot app-weapon-icon {
      width: 3.5rem;
      height: 3.5rem;
      border: 0;
      border-radius: var(--radius-md);
    }
    .spot__badge {
      display: grid;
      flex: 0 0 auto;
      place-items: center;
      width: 3.5rem;
      height: 3.5rem;
      border-radius: var(--radius-md);
      background: var(--color-surface);
      color: var(--color-text-secondary);
    }
    .spot__text {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
    }
    .spot__title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.0625rem;
      font-weight: 700;
    }
    .spot__role {
      color: var(--spot-role, var(--color-text));
    }
    .spot__sub {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    .actions .btn {
      text-decoration: none;
    }
    .hero__art {
      display: grid;
      flex: 0 0 auto;
      place-items: center;
      width: 18.75rem;
      height: 18.75rem;
    }
    .hero__art img {
      width: 17.5rem;
      height: 17.5rem;
      object-fit: contain;
    }

    /* ---- Lower row ---- */
    .lower {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 22.5rem;
      align-items: start;
      gap: 2.5rem;
    }
    .upcoming {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      min-width: 0;
    }
    .upcoming__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .upcoming__title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.375rem;
      font-weight: 700;
    }
    .see-all {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 600;
      text-decoration: none;
    }
    .see-all:hover {
      color: var(--color-text);
    }
    .rows {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 1.25rem;
      padding: 1rem 0;
      border-bottom: 1px solid var(--color-border);
    }
    .date {
      display: flex;
      flex: 0 0 auto;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      width: 4rem;
      height: 4rem;
      border-radius: var(--radius-menu);
      background: var(--color-surface);
    }
    .date__weekday {
      color: var(--color-primary);
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: uppercase;
    }
    .date__day {
      color: var(--color-text);
      font-size: 1.5rem;
      font-weight: 800;
      line-height: 1.1;
    }
    .row__body {
      display: flex;
      flex: 1 1 0;
      flex-direction: column;
      gap: 0.375rem;
      min-width: 0;
    }
    .row__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .row__title a {
      color: var(--color-text);
      text-decoration: none;
    }
    .row__title a:hover {
      text-decoration: underline;
    }
    .row__meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.75rem;
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .row__dot {
      color: var(--color-text-muted);
    }
    .row__in {
      color: var(--color-success);
      font-weight: 600;
    }
    .needs {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 0.8125rem;
    }
    .needs__label {
      color: var(--color-text-muted);
      font-weight: 500;
    }
    .need {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      color: var(--need-color);
      font-weight: 600;
    }
    .row__action {
      flex: 0 0 auto;
      text-decoration: none;
    }

    /* ---- Side cards ---- */
    .side {
      display: flex;
      flex-direction: column;
      gap: 1.25rem;
    }
    .side-card {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 0.875rem;
      padding: 1.75rem;
      border-radius: var(--radius-2xl);
      background: var(--color-surface);
      color: var(--color-text);
      text-decoration: none;
    }
    a.side-card:hover {
      background: var(--color-surface-2);
    }
    .side-card > app-loading,
    .side-card > app-error-state {
      align-self: stretch;
    }
    .side-card__head {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      align-self: stretch;
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
      font-weight: 600;
    }
    .side-card__head-text {
      flex: 1 1 0;
      min-width: 0;
    }
    .side-card__rank {
      color: var(--color-warning);
      font-weight: 800;
      white-space: nowrap;
    }
    .side-card__amount {
      margin: 0;
      font-size: 2.25rem;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .side-card__level {
      margin: 0;
      font-size: 1.5rem;
      font-weight: 800;
    }
    .side-card__line {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .side-card__line--success {
      color: var(--color-success);
    }
    .side-card__line--warning {
      color: var(--color-warning);
    }
    .side-card .btn {
      text-decoration: none;
    }
    .progress {
      align-self: stretch;
      height: 0.5rem;
      overflow: hidden;
      border-radius: var(--radius-sm);
      background: var(--color-surface-2);
    }
    .progress__fill {
      height: 100%;
      border-radius: var(--radius-sm);
      background: var(--color-warning);
    }

    @media (max-width: 1100px) {
      .lower {
        grid-template-columns: minmax(0, 1fr);
      }
      .side {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      }
    }

    @media (max-width: 900px) {
      .hero__art {
        display: none;
      }
      .banner {
        flex-wrap: wrap;
      }
      .stats {
        flex-basis: 100%;
        justify-content: flex-start;
      }
      .stat {
        align-items: flex-start;
      }
    }

    @media (max-width: 640px) {
      :host {
        gap: 1.75rem;
      }
      .banner__logo {
        width: 4rem;
        height: 3.75rem;
      }
      .banner {
        gap: 1rem;
      }
      .banner__title {
        font-size: 1.75rem;
      }
      .banner__subtitle {
        font-size: 1rem;
      }
      .stats {
        flex-wrap: wrap;
        gap: 1rem 1.5rem;
      }
      .notices {
        margin-top: -0.75rem;
      }
      .hero {
        padding: 1.5rem;
        border-radius: var(--radius-xl);
      }
      .hero__title {
        font-size: 2rem;
      }
      .actions,
      .actions .btn {
        width: 100%;
      }
      .row {
        flex-wrap: wrap;
        gap: 0.75rem 1rem;
      }
      .row__action {
        margin-left: 5rem;
      }
      .side-card {
        padding: 1.25rem;
        border-radius: var(--radius-xl);
      }
    }
  `,
  template: `
    <header class="banner">
      @if (!logoFailed()) {
        <img class="banner__logo" src="/brand/logo-full.png" alt="" (error)="logoFailed.set(true)" />
      }
      <div class="banner__text">
        <h1 class="banner__title">{{ greeting() }}, {{ username() }}</h1>
        <p class="banner__subtitle">{{ subtitle() }}</p>
      </div>
      <dl class="stats" [attr.aria-label]="t('dashboard.kpis')">
        @for (stat of headerStats(); track stat.id) {
          <div class="stat">
            <dt class="stat__label">{{ stat.label }}</dt>
            <dd class="stat__value">{{ stat.value }}</dd>
          </div>
        }
      </dl>
    </header>

    @if (notices().length > 0) {
      <ul class="notices" [attr.aria-label]="t('dashboard.notices')">
        @for (notice of notices(); track notice.id) {
          <li>
            <a class="notice" [routerLink]="notice.link">
              <app-icon [name]="notice.icon" size="1rem" />
              <span>{{ notice.text }}</span>
              <span class="notice__action">{{ notice.action }}</span>
            </a>
          </li>
        }
      </ul>
    }

    @if (loading()) {
      <section class="hero hero--plain" [attr.aria-label]="t('dashboard.hero.label')">
        <app-loading variant="lines" [rows]="4" [label]="t('common.loading')" />
      </section>
    } @else if (eventsIncomplete()) {
      <section class="hero hero--plain" [attr.aria-label]="t('dashboard.hero.label')">
        <app-error-state
          [message]="t('common.error')"
          [retryLabel]="t('common.retry')"
          (retry)="refreshNow()"
        />
      </section>
    } @else if (hero(); as event) {
      <section class="hero" aria-labelledby="home-hero-title">
        <div class="hero__body">
          <div class="tags">
            @if (event.status === 'live') {
              <span class="pill pill--primary">
                <app-icon name="activity" size="0.875rem" />
                {{ t('dashboard.hero.live') }}
              </span>
            } @else {
              <span class="pill pill--primary">
                <app-icon name="calendar" size="0.875rem" />
                {{ heroWhen() }}
              </span>
              @if (heroEta(); as eta) {
                <span class="pill pill--warning">
                  <app-icon name="zap" size="0.875rem" />
                  {{ eta }}
                </span>
              }
            }
          </div>

          <div class="hero__heading">
            <h2 class="hero__title" id="home-hero-title">
              <a [routerLink]="['/events', event.id]">{{ event.title }}</a>
            </h2>
            <p class="hero__meta">{{ heroMeta() }}</p>
          </div>

          @switch (heroRosterState()) {
            @case ('pending') {
              <app-loading variant="lines" [rows]="1" [label]="t('common.loading')" />
            }
            @case ('ready') {
              @if (heroRoster(); as roster) {
                <div class="spot">
                  @switch (roster.spot.state) {
                    @case ('seated') {
                      @if (seatOf(roster); as seat) {
                        <app-weapon-icon [weaponKey]="seat.weapon_key" [fallback]="seat.build_name.charAt(0)" />
                        <div class="spot__text">
                          <p class="spot__title" [style.--spot-role]="roleColorOf(seat.role)">
                            {{ seatedText(seat.role, seat.party_name, seat.party_position) }}
                          </p>
                          <p class="spot__sub">{{ seat.build_name }}</p>
                        </div>
                      }
                    }
                    @case ('waiting') {
                      <span class="spot__badge" aria-hidden="true"><app-icon name="loader" size="1.5rem" /></span>
                      <div class="spot__text">
                        <p class="spot__title">{{ t('dashboard.hero.waiting') }}</p>
                        <p class="spot__sub">{{ waitingText(roster) }}</p>
                      </div>
                    }
                    @default {
                      <span class="spot__badge" aria-hidden="true"><app-icon name="users" size="1.5rem" /></span>
                      <div class="spot__text">
                        <p class="spot__title">{{ t('dashboard.hero.not_joined') }}</p>
                        <p class="spot__sub">{{ t('dashboard.hero.not_joined_hint') }}</p>
                      </div>
                    }
                  }
                </div>
              }
            }
          }

          <div class="actions">
            @if (heroJoined()) {
              <a class="btn btn--primary btn--lg" [routerLink]="['/events', event.id]">
                <app-icon name="package" size="1.125rem" />
                {{ t('dashboard.hero.bring') }}
              </a>
              <button type="button" class="btn btn--ghost btn--lg" (click)="leaveTarget.set(event)">
                {{ t('dashboard.hero.cant_make_it') }}
              </button>
            } @else {
              <a class="btn btn--primary btn--lg" [routerLink]="['/events', event.id]">
                <app-icon name="plus" size="1.125rem" />
                {{ t('dashboard.sign_up') }}
              </a>
            }
          </div>
        </div>

        @if (heroArt(); as art) {
          <div class="hero__art" aria-hidden="true">
            <img [src]="art" alt="" (error)="failedArt.set(art)" />
          </div>
        }
      </section>
    } @else {
      <section class="hero hero--plain" [attr.aria-label]="t('dashboard.hero.label')">
        <app-empty-state
          icon="calendar"
          [message]="t('dashboard.events.empty')"
          [hint]="t('dashboard.next_mass.empty_hint')"
        />
      </section>
    }

    <div class="lower">
      <section class="upcoming" aria-labelledby="home-upcoming-title">
        <div class="upcoming__head">
          <h2 class="upcoming__title" id="home-upcoming-title">{{ t('dashboard.coming_up') }}</h2>
          <a routerLink="/events" class="see-all">
            {{ t('dashboard.all_events') }}
            <app-icon name="arrow-right" size="1rem" />
          </a>
        </div>
        @if (loading()) {
          <app-loading variant="lines" [rows]="3" [label]="t('common.loading')" />
        } @else if (eventsIncomplete()) {
          <app-error-state
            [message]="t('common.error')"
            [retryLabel]="t('common.retry')"
            (retry)="refreshNow()"
          />
        } @else if (upcomingRows().length === 0) {
          <app-empty-state [compact]="true" icon="calendar" [message]="t('dashboard.coming_up.empty')" />
        } @else {
          <ul class="rows">
            @for (row of upcomingRows(); track row.id) {
              <li class="row">
                <span class="date" aria-hidden="true">
                  <span class="date__weekday">{{ row.weekday }}</span>
                  <span class="date__day">{{ row.day }}</span>
                </span>
                <div class="row__body">
                  <h3 class="row__title">
                    <a [routerLink]="['/events', row.id]">{{ row.title }}</a>
                  </h3>
                  <p class="row__meta">
                    <span>{{ row.meta }}</span>
                    @if (row.joined) {
                      <span class="row__dot" aria-hidden="true">·</span>
                      <span class="row__in">{{ t('dashboard.youre_in') }}</span>
                    } @else if (row.going) {
                      <span class="row__dot" aria-hidden="true">·</span>
                      <span>{{ row.going }}</span>
                    }
                  </p>
                  @if (!row.joined && row.needs.length > 0) {
                    <ul class="needs" [attr.aria-label]="t('dashboard.needs')">
                      <li class="needs__label" aria-hidden="true">{{ t('dashboard.needs') }}</li>
                      @for (need of row.needs; track need.role) {
                        <li class="need" [style.--need-color]="roleColorOf(need.role)">
                          <app-icon [name]="roleIconOf(need.role)" size="0.875rem" />
                          {{ needText(need) }}
                        </li>
                      }
                    </ul>
                  }
                </div>
                @if (row.joined) {
                  <span class="pill pill--success row__action">
                    <app-icon name="check" size="0.875rem" />
                    {{ t('dashboard.youre_in') }}
                  </span>
                } @else {
                  <a class="btn btn--soft btn--lg row__action" [routerLink]="['/events', row.id]">
                    {{ t('dashboard.sign_up') }}
                  </a>
                }
              </li>
            }
          </ul>
        }
      </section>

      <aside class="side">
        <section class="side-card" aria-labelledby="home-wallet-title">
          <h2 class="side-card__head" id="home-wallet-title">
            <app-icon name="coins" size="1.125rem" />
            <span class="side-card__head-text">{{ t('dashboard.wallet.title') }}</span>
          </h2>
          @if (loading()) {
            <app-loading variant="lines" [rows]="2" [label]="t('common.loading')" />
          } @else if (bankBalance(); as balance) {
            <p class="side-card__amount">{{ formatAmount(balance.pending_total) }}</p>
            @if (earningsLine(); as earnings) {
              <p class="side-card__line side-card__line--success">{{ earnings }}</p>
            }
            @if (balance.requested_count > 0) {
              <p class="side-card__line side-card__line--warning">
                {{ t('dashboard.attention.requested', { count: balance.requested_count }) }}
              </p>
            }
            <a routerLink="/bank" class="btn btn--soft btn--lg">
              <app-icon name="bank" size="1.125rem" />
              {{ t('dashboard.wallet.withdraw') }}
            </a>
          } @else {
            <app-error-state
              [message]="t('common.error')"
              [retryLabel]="t('common.retry')"
              (retry)="refreshNow()"
            />
          }
        </section>

        @if (showSeason()) {
          @if (pass(); as current) {
            <a routerLink="/season" class="side-card">
              <h2 class="side-card__head" id="home-season-title">
                <app-icon name="trophy" size="1.125rem" />
                <span class="side-card__head-text">{{ current.season?.name || t('profile.xp.noSeason') }}</span>
                @if (current.me.rank != null) {
                  <span class="side-card__rank">{{ t('dashboard.season.rank', { rank: current.me.rank }) }}</span>
                }
              </h2>
              <p class="side-card__level">
                {{ t('dashboard.season.level', { level: current.me.level, xp: formatAmount(current.me.xp) }) }}
              </p>
              <div
                class="progress"
                role="progressbar"
                aria-valuemin="0"
                aria-valuemax="100"
                [attr.aria-valuenow]="levelPercent()"
                [attr.aria-label]="t('dashboard.season.progress_label')"
              >
                <div class="progress__fill" [style.width.%]="levelPercent()"></div>
              </div>
              <p class="side-card__line">{{ levelEta() }}</p>
            </a>
          } @else {
            <section class="side-card" [attr.aria-label]="t('dashboard.summary.season')">
              @if (loading()) {
                <app-loading variant="lines" [rows]="2" [label]="t('common.loading')" />
              } @else {
                <app-error-state
                  [message]="t('common.error')"
                  [retryLabel]="t('common.retry')"
                  (retry)="refreshNow()"
                />
              }
            </section>
          }
        }
      </aside>
    </div>

    @if (leaveTarget(); as target) {
      <app-dialog
        size="sm"
        icon="user-x"
        [title]="t('dashboard.leave.title', { title: target.title })"
        (closed)="leaveTarget.set(null)"
      >
        <p class="m-0">{{ t('dashboard.leave.body') }}</p>
        <div dialogFooter>
          <button type="button" class="btn btn--ghost" [disabled]="leaving()" (click)="leaveTarget.set(null)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger" [disabled]="leaving()" (click)="confirmLeave(target)">
            {{ t('dashboard.leave.confirm') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Dashboard {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  protected readonly translate = inject(TranslateService);

  protected readonly bankBalance = signal<BalanceSummary | null>(null);
  protected readonly metrics = signal<UserMetrics | null>(null);
  protected readonly pass = signal<ProgressionPassView | null>(null);
  protected readonly albionLink = signal<AlbionLinkStatus | null>(null);
  /** Live and scheduled events: the next-event card, "Coming up" and the week count. */
  protected readonly events = signal<ReadonlyArray<EventView>>([]);
  /** Roster snapshot per shown event id; absent while it loads. */
  protected readonly rosters = signal<ReadonlyMap<number, RosterEntry>>(new Map());
  protected readonly loading = signal(true);
  protected readonly eventsIncomplete = signal(false);
  protected readonly leaveTarget = signal<EventView | null>(null);
  protected readonly leaving = signal(false);
  protected readonly logoFailed = signal(false);
  protected readonly failedArt = signal<string | null>(null);
  /** Ticks once a minute so "Mass in …" and the next event stay current. */
  protected readonly now = signal(new Date());

  protected readonly username = computed(() => this.auth.profile()?.username ?? '');
  private readonly userId = computed(() => this.auth.profile()?.user_id ?? null);
  /** The season pass is a guild feature; alliance tenants have no `/season`. */
  protected readonly showSeason = computed(() => this.auth.profile()?.tenant_kind !== 'alliance');

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly greeting = computed(() => {
    const hour = this.now().getHours();
    if (hour >= 5 && hour < 12) return this.t('dashboard.greeting.morning');
    if (hour >= 12 && hour < 18) return this.t('dashboard.greeting.afternoon');
    return this.t('dashboard.greeting.evening');
  });

  private readonly upcoming = computed(() => selectUpcomingEvents(this.events(), this.now()));
  protected readonly hero = computed<EventView | null>(() => this.upcoming()[0] ?? null);
  private readonly comingUp = computed(() => {
    const heroId = this.hero()?.id;
    return this.upcoming()
      .filter((event) => event.id !== heroId)
      .slice(0, COMING_UP_LIMIT);
  });

  protected readonly heroRosterState = computed<'pending' | 'ready' | 'error' | 'none'>(() => {
    const hero = this.hero();
    if (!hero) return 'none';
    const entry = this.rosters().get(hero.id);
    if (entry === undefined) return 'pending';
    return entry === 'error' ? 'error' : 'ready';
  });

  protected readonly heroRoster = computed<RosterGlance | null>(() => {
    const hero = this.hero();
    const entry = hero ? this.rosters().get(hero.id) : undefined;
    return entry && entry !== 'error' ? entry : null;
  });

  /** Signed up for the next event, seated or waiting for a seat. */
  protected readonly heroJoined = computed(() => {
    const state = this.heroRoster()?.spot.state;
    return state === 'seated' || state === 'waiting';
  });

  protected readonly heroWhen = computed(() => {
    const hero = this.hero();
    const massAt = hero ? eventMassAt(hero) : null;
    if (!massAt) return '—';
    return `${this.dayLabel(massAt)} · ${this.timeLabel(massAt)}`;
  });

  protected readonly heroEta = computed<string | null>(() => {
    const hero = this.hero();
    const massAt = hero ? eventMassAt(hero) : null;
    if (!massAt) return null;
    const eta = formatMassEta(massAt, this.now());
    if (eta.unit === 'now') return null;
    return this.t('dashboard.hero.mass_in', { eta: this.formatEtaLabel(eta) });
  });

  /** Comp, cap and caller, joined by dots. */
  protected readonly heroMeta = computed(() => {
    const hero = this.hero();
    if (!hero) return '';
    const parts = [hero.event_kind === 'flash' ? this.t('events.flashMass') : (hero.comp_name ?? '')];
    if (hero.player_cap) parts.push(this.t('dashboard.next_mass.cap', { count: hero.player_cap }));
    const caller = this.callerName(hero);
    if (caller) parts.push(this.t('dashboard.hero.called_by', { name: caller }));
    return parts.filter((part) => part !== '').join(' · ');
  });

  /** Big weapon render of the viewer's seat, when they hold one. */
  protected readonly heroArt = computed<string | null>(() => {
    const spot = this.heroRoster()?.spot;
    if (spot?.state !== 'seated' || !spot.seat.weapon_key) return null;
    const url = weaponArtUrl(spot.seat.weapon_key);
    return this.failedArt() === url ? null : url;
  });

  protected readonly subtitle = computed(() => {
    const balance = this.bankBalance();
    const silver = balance && balance.pending_total > 0 ? formatCompactSilver(balance.pending_total) : null;
    const hero = this.hero();
    const massAt = hero ? eventMassAt(hero) : null;
    const playingToday =
      this.heroJoined() &&
      (hero?.status === 'live' || (massAt !== null && massAt.toDateString() === this.now().toDateString()));
    if (playingToday && silver) return this.t('dashboard.subtitle.playing_silver', { silver });
    if (playingToday) return this.t('dashboard.subtitle.playing');
    if (silver) return this.t('dashboard.subtitle.silver', { silver });
    const link = this.albionLink();
    if (link?.linked && link.albion_player_name) {
      return this.t('dashboard.albion.character', { name: link.albion_player_name });
    }
    return link ? this.t('dashboard.albion.unlinked') : '';
  });

  protected readonly headerStats = computed<HeaderStat[]>(() => {
    const stats: HeaderStat[] = [];
    const ready = !this.loading();
    if (this.showSeason()) {
      const pass = this.pass();
      stats.push({
        id: 'season',
        value: pass ? (pass.season?.name || this.t('profile.xp.noSeason')) : '—',
        label:
          pass?.days_left != null
            ? this.t('dashboard.stats.days_left', { count: pass.days_left })
            : this.t('dashboard.summary.season'),
      });
    }
    stats.push({
      id: 'events',
      value: ready && !this.eventsIncomplete() ? String(countEventsWithin(this.events(), WEEK_DAYS, this.now())) : '—',
      label: this.t('dashboard.stats.events_week'),
    });
    const rate = this.metrics()?.attendance_rate;
    stats.push({
      id: 'attendance',
      value: rate == null ? '—' : `${Math.round(rate)}%`,
      label: this.t('dashboard.stats.attendance'),
    });
    return stats;
  });

  /** Personal things to act on that the cards below do not already show. */
  protected readonly notices = computed<Notice[]>(() => {
    const notices: Notice[] = [];
    const metrics = this.metrics();
    if (metrics && metrics.regears_pending > 0) {
      notices.push({
        id: 'regears',
        icon: 'shield',
        text: this.t('dashboard.attention.regears', { count: metrics.regears_pending }),
        action: this.t('dashboard.attention.regears_action'),
        link: '/regears',
      });
    }
    const link = this.albionLink();
    if (link && !link.linked) {
      notices.push({
        id: 'albion',
        icon: 'link',
        text: this.t('dashboard.attention.link_albion'),
        action: this.t('dashboard.attention.link_albion_action'),
        link: '/profile',
      });
    }
    return notices;
  });

  protected readonly upcomingRows = computed<UpcomingRow[]>(() => {
    const locale = this.translate.locale();
    const rosters = this.rosters();
    return this.comingUp().map((event) => {
      const massAt = eventMassAt(event);
      const entry = rosters.get(event.id);
      const roster = entry && entry !== 'error' ? entry : null;
      const comp = event.event_kind === 'flash' ? this.t('events.flashMass') : event.comp_name;
      const meta = [massAt ? this.timeLabel(massAt) : null, comp].filter(Boolean).join(' · ');
      const total = event.player_cap ?? roster?.seatTotal ?? 0;
      const joined = roster?.spot.state === 'seated' || roster?.spot.state === 'waiting';
      return {
        id: event.id,
        title: event.title,
        weekday: massAt ? massAt.toLocaleDateString(locale, { weekday: 'short' }) : '—',
        day: massAt ? String(massAt.getDate()) : '',
        meta,
        going: roster
          ? total > 0
            ? this.t('dashboard.going', { count: roster.going, total })
            : this.t('dashboard.going_open', { count: roster.going })
          : null,
        joined,
        needs: roster ? roster.needs.slice(0, NEEDS_LIMIT) : [],
      };
    });
  });

  protected readonly earningsLine = computed<string | null>(() => {
    const metrics = this.metrics();
    if (!metrics || metrics.splits_joined <= 0) return null;
    return this.t('dashboard.wallet.earned', {
      amount: formatCompactSilver(metrics.split_earnings),
      count: metrics.splits_joined,
    });
  });

  protected readonly levelPercent = computed(() => {
    const me = this.pass()?.me;
    return me ? levelProgressPercent(me.xp, me.level_floor_xp, me.next_level_at) : 0;
  });

  protected readonly levelEta = computed(() => {
    const pass = this.pass();
    if (!pass) return '';
    const me = pass.me;
    if (me.level >= pass.max_level || me.xp_to_next <= 0) return this.t('dashboard.season.max');
    const days = etaDays(me.xp_to_next, me.pace_xp_per_day);
    if (days === null) {
      return this.t('dashboard.season.to_next', { xp: this.formatAmount(me.xp_to_next), level: me.level + 1 });
    }
    return days <= 1
      ? this.t('dashboard.season.eta_day')
      : this.t('dashboard.season.eta_days', { count: days });
  });

  constructor() {
    if (isPlatformBrowser(inject(PLATFORM_ID))) {
      const timer = setInterval(() => this.now.set(new Date()), CLOCK_TICK_MS);
      inject(DestroyRef).onDestroy(() => clearInterval(timer));
    }
    void this.refreshNow();
  }

  protected async refreshNow(): Promise<void> {
    this.loading.set(true);
    this.bankBalance.set(null);
    this.metrics.set(null);
    this.pass.set(null);
    this.albionLink.set(null);
    this.events.set([]);
    this.rosters.set(new Map());
    this.now.set(new Date());
    try {
      await this.loadSnapshot();
    } finally {
      this.loading.set(false);
    }
    await this.loadRosters([this.hero(), ...this.comingUp()].filter((event) => event !== null));
  }

  protected async confirmLeave(event: EventView): Promise<void> {
    if (this.leaving()) return;
    this.leaving.set(true);
    try {
      await firstValueFrom(this.api.delete(`api/events/${event.id}/participate`));
      this.leaveTarget.set(null);
      this.toasts.success(this.t('events.detail.left'));
      await this.loadRosters([event]);
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.leaving.set(false);
    }
  }

  protected seatOf(roster: RosterGlance) {
    return roster.spot.state === 'seated' ? roster.spot.seat : null;
  }

  protected seatedText(role: string, partyName: string | null, partyPosition: number): string {
    return this.t('dashboard.hero.seated', {
      role: this.roleName(role),
      party: partyName || this.t('dashboard.hero.party', { number: partyPosition }),
    });
  }

  protected waitingText(roster: RosterGlance): string {
    const spot = roster.spot;
    if (spot.state !== 'waiting') return '';
    return this.t('dashboard.hero.first_choice', { build: spot.participant.primary_build_name });
  }

  protected needText(need: RoleNeed): string {
    return this.t('dashboard.need', { count: need.count, role: this.roleName(need.role) });
  }

  protected roleColorOf(role: string): string {
    return roleColor(role);
  }

  protected roleIconOf(role: string): IconName {
    return roleIcon(role);
  }

  /** Silver and XP are whole numbers; Decimal strings from the API can carry fractions. */
  protected formatAmount(value: number | string): string {
    const num = Math.round(Number(value ?? 0)) || 0;
    return new Intl.NumberFormat(this.translate.locale(), { maximumFractionDigits: 0 }).format(num);
  }

  private roleName(role: string): string {
    const key = roleLabelKey(role);
    return key ? this.t(key) : role;
  }

  /** The member who calls the event: the creator unless an officer picked someone on the roster. */
  private callerName(event: EventView): string | null {
    const callerId = event.caller_user_id;
    if (callerId === undefined || callerId === event.created_by) return event.created_by_username || null;
    return this.heroRoster()?.usernames.get(callerId) ?? null;
  }

  private async loadSnapshot(): Promise<void> {
    const [balance, metrics, pass, albion, scheduledEvents, liveEvents] = await Promise.allSettled([
      firstValueFrom(this.api.get<BalanceSummary>('api/bank/balance')),
      firstValueFrom(this.api.get<UserMetrics>('api/users/me/metrics')),
      this.showSeason()
        ? firstValueFrom(this.api.get<ProgressionPassView>('api/progression/pass'))
        : Promise.resolve(null),
      firstValueFrom(this.api.get<AlbionLinkStatus>('api/albion/link/me')),
      firstValueFrom(
        this.api.get<{ items: EventView[] }>('api/events', {
          page: 1,
          limit: 20,
          status: 'scheduled',
          sort: 'mass_time_utc',
          order: 'asc',
        }),
      ),
      firstValueFrom(
        this.api.get<{ items: EventView[] }>('api/events', {
          page: 1,
          limit: 10,
          status: 'live',
          sort: 'mass_time_utc',
          order: 'asc',
        }),
      ),
    ]);

    if (balance.status === 'fulfilled') this.bankBalance.set(balance.value);
    if (metrics.status === 'fulfilled') this.metrics.set(metrics.value);
    if (pass.status === 'fulfilled') this.pass.set(pass.value);
    if (albion.status === 'fulfilled') this.albionLink.set(albion.value);

    this.eventsIncomplete.set(scheduledEvents.status === 'rejected' || liveEvents.status === 'rejected');
    const upcoming: EventView[] = [];
    if (liveEvents.status === 'fulfilled') upcoming.push(...liveEvents.value.items);
    if (scheduledEvents.status === 'fulfilled') upcoming.push(...scheduledEvents.value.items);
    this.events.set(upcoming);
  }

  /** One roster snapshot per event: the viewer's seat, how many are going and the open seats. */
  private async loadRosters(events: readonly EventView[]): Promise<void> {
    if (events.length === 0) return;
    const userId = this.userId();
    const results = await Promise.allSettled(
      events.map((event) => firstValueFrom(this.api.get<EventRosterView>(`api/events/${event.id}/roster`))),
    );
    const next = new Map(this.rosters());
    events.forEach((event, index) => {
      const result = results[index];
      next.set(
        event.id,
        result.status === 'fulfilled' && result.value ? summarizeRoster(result.value, userId) : 'error',
      );
    });
    this.rosters.set(next);
  }

  /** "Today", "Tomorrow" or "Sat 12 Dec" for the next-event pill. */
  private dayLabel(date: Date): string {
    const today = this.now();
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    if (date.toDateString() === today.toDateString()) return this.t('dashboard.next_mass.today');
    if (date.toDateString() === tomorrow.toDateString()) return this.t('dashboard.hero.tomorrow');
    return date.toLocaleDateString(this.translate.locale(), { weekday: 'short', day: 'numeric', month: 'short' });
  }

  private timeLabel(date: Date): string {
    return date.toLocaleTimeString(this.translate.locale(), TIME_OPTIONS);
  }

  private formatEtaLabel(eta: MassEta): string {
    if (eta.unit === 'minutes') return this.t('dashboard.eta.minutes', { count: eta.count });
    if (eta.unit === 'hours') return this.t('dashboard.eta.hours', { count: eta.count });
    return this.t('dashboard.eta.days', { count: eta.count });
  }
}
