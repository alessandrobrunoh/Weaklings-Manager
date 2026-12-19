import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionLinkStatus,
  AlbionPlayer,
  AlbionSearchResult,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ThemeService, type ThemePreference } from '../../core/services/theme.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService, type Language } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { ProfileHeader } from './profile-header';

/** Debounce for the Albion player lookup while the member types. */
const PLAYER_SEARCH_DELAY_MS = 300;

/** The device's time zone; event times are shown in it. */
function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

/**
 * Settings (`/settings`): the member's account (Albion character, Discord, email, role, time
 * zone), appearance and language, as label-and-control rows under eyebrow headings. Theme and
 * language are saved on this device only.
 */
@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      p,
      h2 {
        margin: 0;
      }

      .set-group {
        display: flex;
        flex-direction: column;
      }

      .set-group__title {
        margin-bottom: 0.5rem;
        color: var(--color-text-tertiary);
        font-size: var(--ui-text-sm);
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }

      .set-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem 1.25rem;
        padding: 1.125rem 0;
        border-bottom: 1px solid var(--color-border);
      }

      .set-row__text {
        display: flex;
        flex: 1 1 14rem;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
      }

      .set-row__label {
        font-size: var(--ui-text-lg);
        font-weight: 600;
        color: var(--color-text);
      }

      .set-row__hint {
        font-size: var(--ui-text-md);
        font-weight: 500;
        color: var(--color-text-secondary);
      }

      .set-row__control {
        display: flex;
        flex: 0 1 auto;
        justify-content: flex-end;
        min-width: 0;
        max-width: 100%;
      }

      .set-row__value {
        font-size: var(--ui-text-lg);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      @media (max-width: 40rem) {
        .set-row__control {
          flex-basis: 100%;
          justify-content: flex-start;
        }

        .albion {
          justify-content: flex-start;
        }
      }

      :host {
        display: flex;
        flex-direction: column;
        gap: 2.25rem;
        color: var(--color-text);
      }

      .settings {
        display: flex;
        flex-direction: column;
        gap: 2.25rem;
        width: 100%;
        max-width: 47.5rem;
      }

      .settings-field {
        display: grid;
        gap: 0.375rem;
      }

      .albion {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: 0.5rem 0.75rem;
      }

      .albion__name {
        font-size: var(--ui-text-lg);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .discord {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        font-size: var(--ui-text-lg);
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .discord app-icon {
        color: var(--color-discord, var(--color-blurple));
      }

      .pill {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.375rem 0.75rem;
        border-radius: var(--radius-pills);
        font-size: var(--ui-text-sm);
        font-weight: 700;
      }

      .pill--success {
        background: var(--color-success-container);
        color: var(--color-success);
      }

      .pill--warning {
        background: var(--color-warning-container);
        color: var(--color-warning);
      }
    `,
  ],
  imports: [Dialog, ErrorState, Icon, Loading, ProfileHeader, SearchableSelect, Tabs],
  template: `
    <app-profile-header active="settings" [compact]="true" />

    <h1 class="sr-only">{{ t('settings.title') }}</h1>

    @if (loading()) {
      <app-loading variant="detail" [label]="t('common.loading')" />
    } @else if (loadFailed()) {
      <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else {
      <div class="settings">
        <!-- Account -->
        <section class="set-group" aria-labelledby="settings-account-title">
          <h2 class="set-group__title" id="settings-account-title">{{ t('settings.account.title') }}</h2>

          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label" id="settings-albion-title">{{ t('settings.account.nameInGame') }}</p>
              <p class="set-row__hint">{{ t('settings.account.nameInGameHint') }}</p>
            </div>
            <div class="set-row__control albion">
              @if (albionLinked()) {
                <span class="albion__name">{{ albionLink()?.albion_player_name }}</span>
                <span class="pill pill--success">
                  <app-icon name="shield-check" size="0.875rem" />
                  {{ t('settings.albion.linked') }}
                </span>
                <button type="button" class="btn btn--ghost btn--sm" (click)="unlinkConfirmOpen.set(true)">
                  {{ t('albion.unlink') }}
                </button>
              } @else {
                <span class="pill pill--warning">
                  <app-icon name="alert" size="0.875rem" />
                  {{ t('albion.not_linked') }}
                </span>
                <button type="button" class="btn btn--primary btn--sm" (click)="openLinkDialog()">
                  <app-icon name="link" size="0.875rem" />
                  {{ t('dashboard.attention.link_albion_action') }}
                </button>
              }
            </div>
          </div>

          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label">{{ t('settings.account.discord') }}</p>
              <p class="set-row__hint">{{ t('settings.account.discordHint') }}</p>
            </div>
            <div class="set-row__control">
              <span class="discord">
                <app-icon name="discord" size="1rem" />
                {{ profile()?.username }}
              </span>
            </div>
          </div>

          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label">{{ t('common.email') }}</p>
              <p class="set-row__hint">{{ t('settings.profile.hint') }}</p>
            </div>
            <div class="set-row__control set-row__value">{{ profile()?.email || t('common.noEmail') }}</div>
          </div>

          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label">{{ t('common.role') }}</p>
              <p class="set-row__hint">{{ t('settings.account.roleHint', { id: profile()?.user_id ?? '—' }) }}</p>
            </div>
            <div class="set-row__control">
              <span [class]="roleChip()">{{ profile()?.highest_role || 'User' }}</span>
            </div>
          </div>

          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label">{{ t('settings.account.timeZone') }}</p>
              <p class="set-row__hint">{{ t('settings.account.timeZoneHint') }}</p>
            </div>
            <div class="set-row__control set-row__value num">{{ timeZone || '—' }}</div>
          </div>

          @if (profile()?.tenant_id) {
            <div class="set-row">
              <div class="set-row__text">
                <p class="set-row__label">{{ t('settings.account.tutorial') }}</p>
                <p class="set-row__hint">{{ t('settings.account.tutorialHint') }}</p>
              </div>
              <div class="set-row__control">
                <button type="button" class="btn btn--soft btn--sm" data-testid="replay-tutorial" (click)="replayTutorial()">
                  <app-icon name="repeat" size="0.875rem" />
                  {{ t('settings.account.tutorialAction') }}
                </button>
              </div>
            </div>
          }
        </section>

        <!-- Appearance -->
        <section class="set-group" aria-labelledby="settings-appearance-title">
          <h2 class="set-group__title" id="settings-appearance-title">{{ t('settings.appearance') }}</h2>
          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label">{{ t('settings.account.theme') }}</p>
              <p class="set-row__hint">{{ t('settings.appearance.hint') }}</p>
            </div>
            <div class="set-row__control">
              <app-tabs
                variant="segmented"
                [ariaLabel]="t('settings.appearance')"
                [options]="themeTabs()"
                [active]="theme.preference()"
                (activeChange)="onThemeChange($event)"
              />
            </div>
          </div>
        </section>

        <!-- Language -->
        <section class="set-group" aria-labelledby="settings-language-title">
          <h2 class="set-group__title" id="settings-language-title">{{ t('language.label') }}</h2>
          <div class="set-row">
            <div class="set-row__text">
              <p class="set-row__label">{{ t('language.label') }}</p>
              <p class="set-row__hint">{{ t('settings.language.hint') }}</p>
            </div>
            <div class="set-row__control">
              <app-tabs
                variant="segmented"
                [ariaLabel]="t('language.label')"
                [options]="languageTabs"
                [active]="translate.language()"
                (activeChange)="onLanguageChange($event)"
              />
            </div>
          </div>
        </section>
      </div>
    }

    <!-- Link Albion character dialog -->
    @if (linkDialogOpen()) {
      <app-dialog [title]="t('albion.required.title')" (closed)="closeLinkDialog()">
        <div class="settings-field">
          <p class="label" id="albion-link-label">{{ t('settings.albion.searchLabel') }}</p>
          <app-searchable-select
            [options]="playerOptions()"
            [remote]="true"
            [loading]="playerSearchLoading()"
            [allowEmpty]="false"
            [emptyLabel]="t('settings.albion.searchPlaceholder')"
            [searchPlaceholder]="t('settings.albion.searchPlaceholder')"
            [emptyOptionsLabel]="playerSearchDone() ? t('settings.albion.noPlayers') : t('settings.albion.typeToSearch')"
            [noMatchesLabel]="t('settings.albion.noPlayers')"
            [disabled]="savingLink()"
            [ariaLabel]="t('settings.albion.searchLabel')"
            (searchChange)="onPlayerSearch($event)"
            (valueChange)="onPlayerPicked($event)"
          />
          <p class="hint">{{ t('settings.albion.searchHint') }}</p>
        </div>

        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost btn--sm" (click)="closeLinkDialog()">
            {{ t('common.cancel') }}
          </button>
        </div>
      </app-dialog>
    }

    <!-- Unlink confirmation dialog -->
    @if (unlinkConfirmOpen()) {
      <app-dialog [title]="t('settings.albion.unlinkConfirmTitle')" (closed)="unlinkConfirmOpen.set(false)">
        <p class="text-sm" style="color: var(--color-text-secondary)">
          {{ t('settings.albion.unlinkConfirmBody', { name: albionLink()?.albion_player_name ?? '' }) }}
        </p>
        <div dialogFooter class="flex justify-end gap-2">
          <button type="button" class="btn btn--ghost btn--sm" (click)="unlinkConfirmOpen.set(false)">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="btn btn--danger btn--sm" (click)="confirmUnlink()" [disabled]="savingLink()">
            {{ t('settings.albion.unlinkConfirmTitle') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class Settings {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  protected readonly theme = inject(ThemeService);
  protected readonly translate = inject(TranslateService);
  private readonly toasts = inject(ToastService);

  protected readonly profile = this.auth.profile;
  protected readonly timeZone = deviceTimeZone();

  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly albionLink = signal<AlbionLinkStatus | null>(null);
  protected readonly albionLinked = computed(() => this.albionLink()?.linked === true);

  // Albion link state
  protected readonly linkDialogOpen = signal(false);
  protected readonly unlinkConfirmOpen = signal(false);
  protected readonly playerSearchLoading = signal(false);
  protected readonly playerSearchDone = signal(false);
  protected readonly savingLink = signal(false);
  protected readonly playerSearchResults = signal<AlbionPlayer[]>([]);
  protected readonly playerOptions = computed<SearchableSelectOption[]>(() =>
    this.playerSearchResults().map((player) => ({
      id: player.id,
      label: player.name,
      hint: player.guild_name ?? this.t('albionSettings.lookup.noGuild'),
    })),
  );
  private playerSearchTimer: ReturnType<typeof setTimeout> | undefined;
  private playerSearchSeq = 0;

  protected readonly themeTabs = computed<readonly TabOption[]>(() => [
    { id: 'light', label: this.t('theme.light') },
    { id: 'dark', label: this.t('theme.dark') },
    { id: 'system', label: this.t('theme.system') },
  ]);

  /** Language names are written in their own language, so they never need translating. */
  protected readonly languageTabs: readonly TabOption[] = this.translate.supportedLanguages.map(
    (language) => ({ id: language, label: this.translate.languageLabels[language] }),
  );

  protected readonly roleChip = computed(() => {
    const role = this.profile()?.highest_role;
    if (role === 'SuperAdmin') return 'chip chip--error';
    if (role === 'Admin') return 'chip chip--warning';
    if (role === 'Officer') return 'chip chip--success';
    return 'chip';
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.playerSearchTimer));
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      this.albionLink.set(await firstValueFrom(this.api.get<AlbionLinkStatus>('api/albion/link/me')));
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected onThemeChange(value: string): void {
    const preference = value as ThemePreference;
    this.theme.setPreference(preference);
    this.toasts.success(
      this.t(
        preference === 'light' ? 'theme.light' : preference === 'dark' ? 'theme.dark' : 'theme.system',
      ),
    );
  }

  protected onLanguageChange(value: string): void {
    const language = value as Language;
    this.translate.use(language);
    this.toasts.success(this.translate.languageLabels[language]);
  }

  /** Opens the first-login tutorial again; closing it stores the flag as before. */
  protected replayTutorial(): void {
    const profile = this.auth.profile();
    if (profile) this.auth.setProfile({ ...profile, onboarding_pending: true });
  }

  protected openLinkDialog(): void {
    this.linkDialogOpen.set(true);
    this.resetPlayerSearch();
  }

  protected closeLinkDialog(): void {
    this.linkDialogOpen.set(false);
    this.resetPlayerSearch();
  }

  /** Called on every keystroke of the lookup; searches once the text is long enough, debounced. */
  protected onPlayerSearch(query: string): void {
    clearTimeout(this.playerSearchTimer);
    const q = query.trim();
    if (q.length < 2) {
      this.resetPlayerSearch();
      return;
    }
    this.playerSearchTimer = setTimeout(() => void this.runPlayerSearch(q), PLAYER_SEARCH_DELAY_MS);
  }

  /** Picking a result links that character. */
  protected onPlayerPicked(id: string): void {
    const player = this.playerSearchResults().find((candidate) => candidate.id === id);
    if (player) void this.confirmLink(player);
  }

  private async runPlayerSearch(q: string): Promise<void> {
    const seq = ++this.playerSearchSeq;
    this.playerSearchLoading.set(true);
    this.playerSearchDone.set(false);
    try {
      const result = await firstValueFrom(
        this.api.get<AlbionSearchResult>('api/albion/search', { q }),
      );
      if (seq === this.playerSearchSeq) {
        this.playerSearchResults.set(result.players);
        this.playerSearchDone.set(true);
      }
    } catch {
      if (seq === this.playerSearchSeq) {
        this.playerSearchResults.set([]);
        this.toasts.error(this.t('settings.albion.searchFailed'));
      }
    } finally {
      if (seq === this.playerSearchSeq) this.playerSearchLoading.set(false);
    }
  }

  private resetPlayerSearch(): void {
    clearTimeout(this.playerSearchTimer);
    this.playerSearchSeq += 1;
    this.playerSearchLoading.set(false);
    this.playerSearchDone.set(false);
    this.playerSearchResults.set([]);
  }

  protected async confirmLink(player: AlbionPlayer): Promise<void> {
    if (this.savingLink()) return;
    this.savingLink.set(true);
    try {
      const linkStatus = await firstValueFrom(
        this.api.post<AlbionLinkStatus>('api/albion/link', {
          albion_player_id: player.id,
          albion_player_name: player.name,
        }),
      );
      this.albionLink.set(linkStatus);
      this.closeLinkDialog();
      this.toasts.success(this.t('albion.linked', { name: player.name }));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.savingLink.set(false);
    }
  }

  protected async confirmUnlink(): Promise<void> {
    if (this.savingLink()) return;
    this.savingLink.set(true);
    try {
      await firstValueFrom(this.api.delete<void>('api/albion/link'));
      this.albionLink.set(null);
      this.unlinkConfirmOpen.set(false);
      this.toasts.success(this.t('albionSettings.link.unlinked'));
      await this.load();
    } catch {
      this.toasts.error(this.t('common.error'));
    } finally {
      this.savingLink.set(false);
    }
  }
}
