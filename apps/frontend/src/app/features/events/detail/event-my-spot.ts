import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type { BuildSlot } from '../../../core/models/api.models';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { Icon } from '../../../shared/components/icon/icon';
import { SLOT_LABEL_KEYS } from '../../comps/build-loadouts';
import { EventGlyph, roleGlyphName } from './event-glyph';
import { roleColorVar } from './roster-lobby';

/** A chosen ability of an item: its key ("Q", "Passive"), name and icon. */
export interface BringSpell {
  readonly key: string;
  readonly name: string;
  readonly iconUrl: string;
}

/** One item the member brings. */
export interface BringItem {
  readonly slot: BuildSlot;
  readonly name: string;
  readonly iconUrl: string;
  /** Tier label, e.g. "T8.2"; empty when unknown. */
  readonly tier: string;
  readonly spells: readonly BringSpell[];
}

/** The member's build, split the way the "What to bring" checklist reads it. */
export interface BringList {
  readonly buildName: string;
  readonly weapon: BringItem | null;
  /** Off-hand and armour pieces. */
  readonly gear: readonly BringItem[];
  /** Food, potion, bag and mount. */
  readonly extras: readonly BringItem[];
  /** The swap loadout. */
  readonly swaps: readonly BringItem[];
}

/** One seat of the member's party. */
export interface PartyMate {
  readonly key: string;
  /** `null` for an open seat. */
  readonly username: string | null;
  readonly buildName: string;
  readonly iconUrl: string;
  readonly role: string;
  readonly isMe: boolean;
}

/** Seats per role in the member's party, for the "5 Tank · 4 Healer" summary. */
export interface PartyRoleTotal {
  readonly role: string;
  readonly label: string;
  readonly count: number;
}

/**
 * The signed-up member's view: a status hero ("You're in — Tank, Party 1" or "waiting for a
 * seat") with Change build / Can't make it, the "What to bring" checklist of their build (weapon
 * with its abilities, armour, consumables, swaps) and their party. Presentational; the page
 * derives every value from the roster and the build details.
 */
@Component({
  selector: 'app-event-my-spot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventGlyph, Icon],
  template: `
    <section
      class="hero"
      [class.hero--waiting]="!seated()"
      [style.--accent]="accent()"
      aria-labelledby="my-spot-title"
    >
      <span class="hero__badge" aria-hidden="true">
        <app-event-glyph [name]="glyph()" size="2.25rem" />
      </span>
      <div class="hero__text">
        <h2 id="my-spot-title" class="hero__title">
          @if (seated()) {
            <span class="hero__title-main">{{ t('events.page.youreIn') }}</span>
            <span class="hero__title-sep"> — </span>
            <span class="hero__title-seat">{{ t('events.page.roleInParty', { role: roleLabel(), party: partyName() }) }}</span>
          } @else if (fill()) {
            {{ t('events.page.signedUpFill') }}
          } @else {
            {{ t('events.page.signedUpWaiting') }}
          }
        </h2>
        @if (seated()) {
          <p class="hero__seat-mobile" aria-hidden="true">{{ roleLabel() }} · {{ partyName() }}</p>
        }
        <p class="hero__meta">
          @if (!seated()) {
            {{ t('events.page.waitingHint') }}
          } @else if (schedule()) {
            {{ schedule() }}
          }
        </p>
        @if (!seated() && !fill() && choicesLabel()) {
          <p class="hero__choices">{{ t('events.signup.yourChoices') }}: {{ choicesLabel() }}</p>
        }
        @if (countdown()) {
          <p class="hero__countdown">
            <app-event-glyph name="timer" size="1rem" />
            {{ countdown() }}
          </p>
        }
      </div>
      @if (!archived()) {
        <div class="hero__actions">
          <button type="button" class="btn btn--ghost hero__leave" [disabled]="busy()" (click)="leave.emit()">
            {{ t('events.page.cantMakeIt') }}
          </button>
          <button type="button" class="btn btn--soft" [disabled]="busy()" (click)="changeBuild.emit()">
            <app-icon name="edit" size="1rem" />
            {{ t('events.detail.change_build') }}
          </button>
        </div>
      }
    </section>

    @if (bring(); as list) {
      <section class="bring" aria-labelledby="my-spot-bring">
        <h2 id="my-spot-bring" class="section-title">{{ t('events.page.whatToBring') }}</h2>

        @if (list.weapon; as weapon) {
          <article class="weapon">
            @if (weapon.iconUrl) {
              <img class="weapon__icon" [src]="weapon.iconUrl" alt="" width="128" height="128" />
            }
            <div class="weapon__text">
              <div>
                <h3 class="weapon__name">{{ weapon.name }}</h3>
                <p class="weapon__sub">
                  {{ list.buildName }}@if (weapon.tier) {<span> · {{ t('events.page.tierOrBetter', { tier: weapon.tier }) }}</span>}
                </p>
              </div>
              @if (weapon.spells.length > 0) {
                <ul class="spells">
                  @for (spell of weapon.spells; track spell.key + spell.name) {
                    <li class="spell">
                      @if (spell.iconUrl) {
                        <img class="spell__icon" [src]="spell.iconUrl" alt="" width="40" height="40" loading="lazy" />
                      }
                      <span class="spell__text">
                        <span class="spell__key">{{ spellKey(spell.key) }}</span>
                        <span class="spell__name">{{ spell.name }}</span>
                      </span>
                    </li>
                  }
                </ul>
              }
            </div>
          </article>
        }

        @if (list.gear.length > 0 || list.extras.length > 0) {
          <div class="loadout">
            @if (list.gear.length > 0) {
              <ul class="gear" [attr.aria-label]="t('events.lobby.equipment')">
                @for (item of list.gear; track item.slot) {
                  <li class="gear__item">
                    @if (item.iconUrl) {
                      <img class="gear__icon" [src]="item.iconUrl" alt="" width="72" height="72" loading="lazy" />
                    }
                    <div class="gear__text">
                      <span class="gear__name">{{ item.name }}</span>
                      @if (item.spells[0]; as spell) {
                        <span class="gear__spell">
                          @if (spell.iconUrl) {
                            <img [src]="spell.iconUrl" alt="" width="24" height="24" loading="lazy" />
                          }
                          {{ spell.name }}
                        </span>
                      } @else {
                        <span class="gear__spell gear__spell--muted">{{ slotLabel(item.slot) }}</span>
                      }
                    </div>
                  </li>
                }
              </ul>
            }
            @if (list.extras.length > 0) {
              <div class="extras">
                <span id="my-spot-extras" class="extras__label">{{ t('events.page.alsoBring') }}</span>
                <ul class="extras__list" aria-labelledby="my-spot-extras">
                  @for (item of list.extras; track item.slot) {
                    <li class="extras__item">
                      @if (item.iconUrl) {
                        <img [src]="item.iconUrl" alt="" width="44" height="44" loading="lazy" />
                      }
                      <span class="extras__text">
                        <span class="extras__name">{{ item.name }}</span>
                        <span class="extras__slot">{{ slotLabel(item.slot) }}</span>
                      </span>
                    </li>
                  }
                </ul>
              </div>
            }
          </div>
        }

        @if (list.swaps.length > 0) {
          <section class="swaps" aria-labelledby="my-spot-swaps">
            <h2 id="my-spot-swaps" class="section-title swaps__title">{{ t('events.page.swaps') }}</h2>
            <h3 class="swaps__title-mobile" aria-hidden="true">{{ t('events.page.inYourBag') }}</h3>
            <ul class="swaps__list">
              @for (item of list.swaps; track item.slot + item.name) {
                <li class="swap">
                  @if (item.iconUrl) {
                    <img class="swap__icon" [src]="item.iconUrl" alt="" width="56" height="56" loading="lazy" />
                  }
                  <div class="swap__text">
                    <span class="swap__name">{{ item.name }}</span>
                    <span class="swap__hint">{{ slotLabel(item.slot) }}</span>
                  </div>
                </li>
              }
            </ul>
          </section>
        }
      </section>
    } @else if (fill()) {
      <p class="note">{{ t('events.page.fillNoBuild') }}</p>
    }

    @if (seated() && partySeats().length > 0) {
      <section class="party" aria-labelledby="my-spot-party">
        <header class="party__head">
          <h2 id="my-spot-party" class="section-title">{{ t('events.page.yourParty') }}</h2>
          <span class="party__pill">
            <app-event-glyph name="users" size="0.875rem" />
            {{ partyLabel() }}
          </span>
          <ul class="party__roles">
            @for (total of roleTotals(); track total.role) {
              <li [style.color]="roleColor(total.role)">
                <app-event-glyph [name]="roleGlyph(total.role)" size="0.9375rem" />
                {{ total.count }} {{ total.label }}
              </li>
            }
          </ul>
          <button type="button" class="btn btn--ghost btn--sm party__show" (click)="showInParty.emit()">
            {{ t('events.lobby.showInParty') }}
          </button>
        </header>
        <ul class="party__grid">
          @for (mate of partySeats(); track mate.key) {
            <li
              class="mate"
              [class.mate--me]="mate.isMe"
              [class.mate--open]="mate.username === null"
            >
              @if (mate.iconUrl) {
                <img class="mate__icon" [src]="mate.iconUrl" alt="" width="48" height="48" loading="lazy" />
              } @else {
                <span class="mate__icon mate__icon--glyph" [style.color]="roleColor(mate.role)">
                  <app-event-glyph [name]="roleGlyph(mate.role)" size="1.25rem" />
                </span>
              }
              <span class="mate__text">
                <span class="mate__name">
                  {{ mate.isMe ? t('events.lobby.you') : mate.username ?? t('events.page.openSeat') }}
                </span>
                <span class="mate__build">
                  <span class="mate__dot" [style.background]="roleColor(mate.role)" aria-hidden="true"></span>
                  {{ mate.buildName }}
                </span>
              </span>
            </li>
          }
        </ul>
      </section>
    }

    @if (!archived()) {
      <button type="button" class="leave-mobile" [disabled]="busy()" (click)="leave.emit()">
        {{ t('events.page.cantMakeItQuestion') }}
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 2.5rem;
      min-width: 0;
    }
    .section-title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.375rem;
      font-weight: 700;
    }
    .hero {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1.25rem 1.75rem;
      padding: 2rem;
      border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
      border-radius: var(--radius-panels);
      background: color-mix(in srgb, var(--accent) 7%, var(--color-surface));
    }
    .hero--waiting {
      border-color: var(--color-border);
      background: var(--color-surface);
    }
    .hero__badge {
      display: grid;
      place-items: center;
      flex-shrink: 0;
      width: 4.5rem;
      height: 4.5rem;
      border-radius: var(--radius-panels);
      background: color-mix(in srgb, var(--accent) 15%, transparent);
      color: var(--accent);
    }
    .hero__text {
      display: grid;
      gap: 0.5rem;
      flex: 1 1 18rem;
      min-width: 0;
    }
    .hero__title {
      margin: 0;
      color: var(--color-text);
      font-size: clamp(1.5rem, 3vw, 2rem);
      font-weight: 800;
      line-height: 1.15;
    }
    .hero__meta {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 1.0625rem;
      font-weight: 500;
    }
    .hero__choices {
      margin: 0;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .hero__seat-mobile {
      display: none;
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
      font-weight: 500;
    }
    .hero__countdown {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      color: var(--color-warning);
      font-size: 0.9375rem;
      font-weight: 600;
    }
    .hero__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    .bring {
      display: grid;
      gap: 1.75rem;
      min-width: 0;
    }
    .weapon {
      display: flex;
      align-items: flex-start;
      gap: 1.75rem;
      padding: 1.75rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .weapon__icon {
      flex-shrink: 0;
      width: 8rem;
      height: 8rem;
      border-radius: var(--radius-xl);
      object-fit: contain;
    }
    .weapon__text {
      display: grid;
      gap: 1rem;
      flex: 1;
      min-width: 0;
    }
    .weapon__name {
      margin: 0;
      color: var(--color-text);
      font-size: 1.625rem;
      font-weight: 800;
    }
    .weapon__sub {
      margin: 0.25rem 0 0;
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
      font-weight: 500;
    }
    .spells {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .spell {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-width: 0;
      padding: 0.75rem;
      border-radius: var(--radius-lg);
      background: var(--color-surface-2);
    }
    .spell__icon {
      flex-shrink: 0;
      width: 2.5rem;
      height: 2.5rem;
      border-radius: var(--radius-8);
    }
    .spell__text {
      display: grid;
      min-width: 0;
    }
    .spell__key {
      color: var(--color-text-tertiary);
      font-size: 0.6875rem;
      font-weight: 700;
    }
    .spell__name {
      color: var(--color-text);
      font-size: 0.875rem;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .gear {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .gear__item {
      display: grid;
      align-content: start;
      gap: 0.75rem;
      padding: 1.25rem;
      border-radius: var(--radius-stat);
      background: var(--color-surface);
    }
    .loadout {
      display: grid;
      gap: 1.75rem;
    }
    .gear__icon {
      width: 4.5rem;
      height: 4.5rem;
      border-radius: var(--radius-lg);
      object-fit: contain;
    }
    .gear__text {
      display: grid;
      gap: 0.5rem;
      min-width: 0;
    }
    .gear__name {
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 700;
    }
    .gear__spell {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 500;
    }
    .gear__spell img {
      width: 1.5rem;
      height: 1.5rem;
      border-radius: var(--radius-chip);
    }
    .gear__spell--muted {
      color: var(--color-text-tertiary);
    }
    .extras {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem 1rem;
      padding: 1.125rem 1.25rem;
      border-radius: var(--radius-stat);
      background: var(--color-surface);
    }
    .extras__label {
      color: var(--color-text-tertiary);
      font-size: 0.875rem;
      font-weight: 600;
    }
    .extras__list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem 1.25rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .extras__item {
      display: inline-flex;
      align-items: center;
      gap: 0.625rem;
      color: var(--color-text);
      font-size: 0.875rem;
      font-weight: 600;
    }
    .extras__item img {
      width: 2.75rem;
      height: 2.75rem;
      border-radius: var(--radius-8);
    }
    .extras__text {
      display: grid;
    }
    .extras__slot {
      display: none;
    }
    .swaps {
      display: grid;
      gap: 1.25rem;
    }
    .swaps__title-mobile {
      display: none;
    }
    .swaps__list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .swap {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding: 1.125rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-stat);
    }
    .swap__icon {
      flex-shrink: 0;
      width: 3.5rem;
      height: 3.5rem;
      border-radius: var(--radius-md);
    }
    .swap__text {
      display: grid;
      gap: 0.25rem;
      min-width: 0;
    }
    .swap__name {
      color: var(--color-text);
      font-size: 1rem;
      font-weight: 700;
    }
    .swap__hint {
      color: var(--color-text-secondary);
      font-size: 0.875rem;
      font-weight: 500;
    }
    .note {
      margin: 0;
      padding: 1.25rem;
      border-radius: var(--radius-cards);
      background: var(--color-surface);
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
    }
    .party {
      display: grid;
      gap: 1.125rem;
    }
    .party__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem 1rem;
    }
    .party__pill {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.375rem 0.75rem;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--color-text-secondary) 12%, transparent);
      color: var(--color-text-secondary);
      font-size: 0.8125rem;
      font-weight: 700;
    }
    .party__roles {
      display: flex;
      flex-wrap: wrap;
      gap: 1rem;
      margin: 0 0 0 auto;
      padding: 0;
      list-style: none;
      font-size: 0.875rem;
      font-weight: 600;
    }
    .party__roles li {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
    }
    .party__grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr));
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .mate {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
      padding: 0.75rem 0.875rem;
      border: 1px solid transparent;
      border-radius: var(--radius-menu);
      background: var(--color-surface);
    }
    .mate--me {
      border-color: var(--color-primary);
      background: color-mix(in srgb, var(--color-primary) 8%, var(--color-surface));
    }
    .mate--open {
      border: 1px dashed var(--color-border);
      background: transparent;
    }
    .mate--open .mate__icon,
    .mate--open .mate__name {
      opacity: 0.55;
    }
    .mate__icon {
      flex-shrink: 0;
      width: 3rem;
      height: 3rem;
      border-radius: var(--radius-md);
      object-fit: contain;
    }
    .mate__icon--glyph {
      display: grid;
      place-items: center;
      background: var(--color-surface-2);
    }
    .mate__text {
      display: grid;
      gap: 0.1875rem;
      min-width: 0;
    }
    .mate__name {
      overflow: hidden;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 700;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mate__build {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-width: 0;
      overflow: hidden;
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      font-weight: 500;
      white-space: nowrap;
    }
    .mate__dot {
      flex-shrink: 0;
      width: 0.4375rem;
      height: 0.4375rem;
      border-radius: 50%;
    }
    .leave-mobile {
      display: none;
      justify-self: center;
      min-height: 2.75rem;
      border: 0;
      background: transparent;
      color: var(--color-text-secondary);
      font-size: 0.9375rem;
      font-weight: 600;
      cursor: pointer;
    }
    .leave-mobile:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    /* Phone (chNk1): one-column hero with a full-width action, gear as one list card. */
    @media (max-width: 40rem) {
      :host {
        gap: 1.5rem;
      }
      .section-title {
        font-size: 1.25rem;
      }
      .hero {
        gap: 1rem;
        padding: 1.25rem;
      }
      .hero__badge {
        width: 3.5rem;
        height: 3.5rem;
        border-radius: var(--radius-menu);
      }
      .hero__text {
        flex-basis: 0;
      }
      .hero__title-sep,
      .hero__title-seat {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      .hero__seat-mobile {
        display: block;
      }
      .hero:not(.hero--waiting) .hero__meta {
        display: none;
      }
      .hero__meta {
        font-size: 0.9375rem;
      }
      .hero__actions {
        width: 100%;
      }
      .hero__actions .btn {
        flex: 1;
        justify-content: center;
      }
      .hero__leave {
        display: none;
      }
      .bring {
        gap: 1rem;
      }
      .weapon {
        flex-wrap: wrap;
        gap: 1rem;
        padding: 1.25rem;
      }
      .weapon__icon {
        width: 3.5rem;
        height: 3.5rem;
        border-radius: var(--radius-md);
      }
      .weapon__text {
        display: contents;
      }
      .weapon__text > div:first-child {
        flex: 1;
        min-width: 0;
        align-self: center;
      }
      .weapon__name {
        font-size: 1.25rem;
      }
      .spells {
        width: 100%;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 0.5rem;
      }
      .spell {
        flex-direction: column;
        gap: 0.375rem;
        padding: 0.625rem 0.25rem;
        text-align: center;
      }
      .spell__icon {
        width: 2rem;
        height: 2rem;
      }
      .spell__name {
        display: none;
      }
      .spell__key {
        color: var(--color-text-secondary);
        font-size: 0.75rem;
      }
      .loadout {
        gap: 0;
        padding: 0.5rem 1.25rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }
      .gear {
        grid-template-columns: minmax(0, 1fr);
        gap: 0;
      }
      .extras {
        display: block;
        padding: 0;
        background: transparent;
      }
      .extras__label {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      .extras__list {
        display: grid;
        gap: 0;
      }
      .extras__item {
        gap: 1rem;
        padding: 0.75rem 0;
      }
      .extras__item img {
        width: 2.5rem;
        height: 2.5rem;
      }
      .extras__text {
        gap: 0.125rem;
      }
      .extras__name {
        font-size: 0.9375rem;
        font-weight: 700;
      }
      .extras__slot {
        display: block;
        color: var(--color-text-secondary);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .gear__item {
        display: flex;
        align-items: center;
        gap: 1rem;
        padding: 0.75rem 0;
        border-radius: 0;
        background: transparent;
      }
      .gear__icon {
        width: 2.5rem;
        height: 2.5rem;
        border-radius: var(--radius-8);
      }
      .gear__text {
        gap: 0.125rem;
      }
      .gear__spell img {
        display: none;
      }
      .swaps {
        gap: 0.75rem;
        padding: 1.125rem 1.25rem;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-panels);
      }
      .swaps__title {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      .swaps__title-mobile {
        display: block;
        margin: 0;
        color: var(--color-text);
        font-size: 0.9375rem;
        font-weight: 700;
      }
      .swaps__list {
        grid-template-columns: minmax(0, 1fr);
        gap: 0.5rem;
      }
      .swap {
        padding: 0.25rem 0;
        border: 0;
        border-radius: 0;
      }
      .swap__icon {
        width: 2.25rem;
        height: 2.25rem;
      }
      .swap__text {
        display: flex;
        flex: 1;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.25rem 0.75rem;
      }
      .swap__name {
        font-size: 0.9375rem;
      }
      .swap__hint {
        font-size: 0.8125rem;
      }
      .party__roles {
        margin-left: 0;
        width: 100%;
      }
      .party__show {
        display: none;
      }
      .party__grid {
        grid-template-columns: minmax(0, 1fr);
      }
      .leave-mobile {
        display: block;
      }
    }
  `,
})
export class EventMySpot {
  private readonly translate = inject(TranslateService);

  /** Placed in a seat (otherwise signed up and waiting). */
  readonly seated = input(false);
  /** Signed up as Fill, without a build. */
  readonly fill = input(false);
  readonly role = input('');
  readonly roleLabel = input('');
  readonly partyName = input('');
  /** Date and mass time, e.g. "Sat 12 · Mass 19:30". */
  readonly schedule = input('');
  /** "Starts in 42 min", or empty once it started. */
  readonly countdown = input('');
  /** The member's build choices in order while they wait, e.g. "1. Tank · 2. Healer". */
  readonly choicesLabel = input('');
  readonly bring = input<BringList | null>(null);
  /** "Party 1 · 18 / 20". */
  readonly partyLabel = input('');
  readonly partySeats = input<readonly PartyMate[]>([]);
  readonly roleTotals = input<readonly PartyRoleTotal[]>([]);
  readonly archived = input(false);
  readonly busy = input(false);

  readonly changeBuild = output<void>();
  readonly leave = output<void>();
  readonly showInParty = output<void>();

  protected readonly accent = computed(() =>
    this.seated() ? roleColorVar(this.role()) : 'var(--color-text-secondary)',
  );

  protected readonly glyph = computed(() =>
    this.seated() || !this.fill() ? roleGlyphName(this.role()) : 'shuffle',
  );

  protected roleColor(role: string): string {
    return roleColorVar(role);
  }

  protected roleGlyph(role: string) {
    return roleGlyphName(role);
  }

  protected slotLabel(slot: BuildSlot): string {
    return this.t(SLOT_LABEL_KEYS[slot]);
  }

  /** "Key Q" for an active slot; a passive keeps its own label. */
  protected spellKey(key: string): string {
    return key.length <= 2 ? this.t('events.page.spellKey', { key }) : key;
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
