import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Avatar } from '../../shared/components/avatar/avatar';
import { UserBuffChips } from '../../shared/components/buff-chips/user-buff-chips';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { INVENTORY_URL, PROFILE_URL, SETTINGS_URL, WHAT_I_PLAY_URL } from './profile-routes';

/** Which of the member's own pages is open. */
export type ProfileSection = 'overview' | 'weapons' | 'inventory' | 'settings';

/** Facts the full header shows; every one is optional because each comes from its own request. */
export interface ProfileHeaderFacts {
  readonly level?: number | null;
  readonly guildRank?: string | null;
  readonly role?: string | null;
  readonly albionName?: string | null;
  readonly eventsAttended?: number | null;
  readonly showUpRate?: number | null;
  readonly seasonRank?: number | null;
}

/**
 * Header shared by Profile, What I play and Settings: the member's avatar and name, then the
 * routed tabs between the member's own pages (Inventory too, in guilds with the Guild Pass). The full variant (Profile) adds the chips, the buffs and
 * three headline stats and makes the name the page's `h1`; the compact variant leaves the `h1`
 * to the page.
 */
@Component({
  selector: 'app-profile-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, Tabs, UserBuffChips],
  template: `
    <header class="ph" [class.ph--compact]="compact()">
      <div class="ph__identity">
        <app-avatar
          class="ph__avatar"
          [userId]="profile()?.id"
          [avatar]="profile()?.avatar"
          [username]="name()"
          [size]="compact() ? '2.75rem' : '7rem'"
        />
        <div class="ph__text">
          @if (compact()) {
            <p class="ph__name ph__name--compact">{{ name() }}</p>
          } @else {
            <h1 class="ph__name">{{ name() }}</h1>
            @if (chips().length > 0) {
              <ul class="ph__chips" [attr.aria-label]="t('profile.header.chips')">
                @for (chip of chips(); track chip.key) {
                  <li [class]="'chip ' + chip.tone">
                    <app-icon [name]="chip.icon" size="0.75rem" />
                    {{ chip.label }}
                  </li>
                }
              </ul>
            }
            @if (facts().albionName; as albion) {
              <p class="ph__sub">{{ t('profile.header.playsAs', { name: albion }) }}</p>
            }
            @if (profile()?.user_id; as userId) {
              <app-user-buff-chips class="ph__buffs" [userId]="userId" />
            }
          }
        </div>
      </div>

      @if (!compact()) {
        <dl class="ph__stats">
          <div class="ph__stat">
            <dt>{{ t('profile.header.events') }}</dt>
            <dd class="num">{{ facts().eventsAttended ?? '—' }}</dd>
          </div>
          <div class="ph__stat">
            <dt>{{ t('profile.header.showUp') }}</dt>
            <dd class="num">{{ showUpText() }}</dd>
          </div>
          <div class="ph__stat">
            <dt>{{ t('profile.header.seasonRank') }}</dt>
            <dd class="num">{{ facts().seasonRank ? '#' + facts().seasonRank : '—' }}</dd>
          </div>
        </dl>
      }
    </header>

    <app-tabs class="ph__tabs" [options]="tabs()" [active]="active()" [ariaLabel]="t('profile.nav.label')" />
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        min-width: 0;
      }

      p,
      h1,
      dl,
      dd,
      ul {
        margin: 0;
      }

      .ph {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 1.25rem 2rem;
      }

      .ph__identity {
        display: flex;
        align-items: center;
        gap: 1rem 1.75rem;
        min-width: 0;
      }

      .ph--compact .ph__identity {
        gap: 0.875rem;
      }

      .ph__avatar {
        flex-shrink: 0;
        border-radius: var(--radius-full);
        box-shadow: 0 0 0 3px var(--color-primary);
      }

      .ph--compact .ph__avatar {
        box-shadow: none;
      }

      .ph__text {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
        min-width: 0;
      }

      .ph__name {
        font-size: var(--ui-text-2xl);
        font-weight: 800;
        line-height: 1.1;
        letter-spacing: -0.01em;
        color: var(--color-text);
        overflow-wrap: anywhere;
      }

      .ph__name--compact {
        font-size: var(--ui-text-xl);
        font-weight: 700;
      }

      .ph__chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        padding: 0;
        list-style: none;
      }

      .ph__chips li {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        font-weight: 700;
      }

      .ph__sub {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 500;
      }

      .ph__stats {
        display: flex;
        gap: 2.25rem;
      }

      .ph__stat {
        display: flex;
        flex-direction: column-reverse;
        align-items: center;
        gap: 0.125rem;
      }

      .ph__stat dt {
        color: var(--color-text-secondary);
        font-size: var(--ui-text-md);
        font-weight: 500;
      }

      .ph__stat dd {
        font-size: var(--ui-text-stat, 1.75rem);
        font-weight: 800;
        line-height: 1.2;
        color: var(--color-text);
      }

      @media (max-width: 40rem) {
        .ph__identity {
          align-items: flex-start;
        }

        .ph:not(.ph--compact) .ph__avatar {
          width: 4.5rem;
          height: 4.5rem;
        }

        .ph__name:not(.ph__name--compact) {
          font-size: var(--ui-text-xl);
        }

        .ph__stats {
          width: 100%;
          justify-content: space-between;
          gap: 1rem;
        }

        .ph__stat dd {
          font-size: var(--ui-text-xl);
        }
      }
    `,
  ],
})
export class ProfileHeader {
  private readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);

  /** The page that is open, so its tab reads as current. */
  readonly active = input.required<ProfileSection>();
  /** Compact header for What I play and Settings: avatar and name only. */
  readonly compact = input(false);
  /** Full header facts, from the profile's own requests. */
  readonly facts = input<ProfileHeaderFacts>({});

  protected readonly profile = this.auth.profile;
  protected readonly name = computed(() => this.profile()?.username ?? '');

  /** The inventory holds Guild Pass rewards: guilds with the progression module only. */
  private readonly hasInventory = computed(() => {
    const profile = this.profile();
    return (
      profile?.tenant_kind !== 'alliance' && profile?.features?.includes('progression') === true
    );
  });

  protected readonly tabs = computed<readonly TabOption[]>(() => [
    { id: 'overview', label: this.t('profile.tab.overview'), link: PROFILE_URL },
    { id: 'weapons', label: this.t('profile.tab.play'), link: WHAT_I_PLAY_URL },
    ...(this.hasInventory()
      ? [{ id: 'inventory', label: this.t('nav.inventory'), link: INVENTORY_URL }]
      : []),
    { id: 'settings', label: this.t('settings.title'), link: SETTINGS_URL },
  ]);

  /** Guild rank, season level and app role, each with an icon so colour is never the only signal. */
  protected readonly chips = computed(() => {
    const facts = this.facts();
    const chips: { key: string; label: string; tone: string; icon: IconName }[] = [];
    if (facts.guildRank) {
      chips.push({ key: 'rank', label: facts.guildRank, tone: 'chip--error', icon: 'shield' });
    }
    if (facts.level != null) {
      chips.push({
        key: 'level',
        label: this.t('profile.header.level', { level: facts.level }),
        tone: 'chip--warning',
        icon: 'trophy',
      });
    }
    if (facts.role) {
      chips.push({ key: 'role', label: facts.role, tone: 'chip--info', icon: 'users' });
    }
    return chips;
  });

  protected readonly showUpText = computed(() => {
    const rate = this.facts().showUpRate;
    return rate == null ? '—' : `${Math.round(Math.min(100, Math.max(0, rate)))}%`;
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
