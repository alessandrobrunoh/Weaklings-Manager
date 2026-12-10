import { AUTH_LAYOUT_STYLES } from './auth-layout.styles';
import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import type {
  AlbionAllianceChoice,
  AlbionGuild,
  AlbionSearchResult,
  AttachableGuild,
  RegisterTenantRequest,
  TenantStatus,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { AuthArt } from './auth-art';

const REGIONS = [
  { id: 'europe', labelKey: 'register.region.europe' as const },
  { id: 'americas', labelKey: 'register.region.americas' as const },
  { id: 'asia', labelKey: 'register.region.asia' as const },
] as const;

const STEP_COUNT = 3;

/**
 * First-time tenant onboarding wizard. The Discord user who completes it
 * becomes Super Admin of this tenant (`owner_discord_id`), not a platform admin.
 */
@Component({
  selector: 'app-register-tenant',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [AUTH_LAYOUT_STYLES],
  imports: [AuthArt, Checkbox, Icon, Loading, RouterLink],
  template: `
    <div class="auth-page">
      <app-auth-art class="auth-art" [compact]="true" />

      <main class="auth-panel">
        <section class="auth-content" aria-labelledby="register-title">
          @if (inWizard()) {
            <div class="auth-steps">
              <p class="auth-eyebrow">{{ t('register.step', { current: step(), total: stepCount }) }}</p>
              <ol class="auth-steps__bar" aria-hidden="true">
                @for (n of stepNumbers; track n) {
                  <li
                    class="auth-steps__segment"
                    [class.auth-steps__segment--reached]="n <= step()"
                  ></li>
                }
              </ol>
            </div>
          }
          <header class="auth-head">
            <h1 id="register-title" class="auth-title">{{ t('register.title') }}</h1>
            <p class="auth-hint">{{ t('register.subtitle') }}</p>
          </header>

          @if (alreadyRegistered()) {
            <div class="auth-banner auth-banner--info" role="status">
              <app-icon name="info" size="1.125rem" />
              <p class="auth-banner__body m-0">{{ t('register.already') }}</p>
            </div>
            <div>
              <a routerLink="/dashboard" class="btn btn--primary auth-cta no-underline">
                {{ t('nav.dashboard') }}
                <app-icon name="arrow-right" size="1.125rem" />
              </a>
            </div>
          } @else if (!guildId) {
            <div class="auth-banner" role="alert">
              <app-icon name="alert" size="1.125rem" />
              <p class="auth-banner__body m-0">{{ t('register.missingGuild') }}</p>
            </div>
          } @else {
            @if (step() === 1) {
              <form class="auth-stack" ngNativeValidate (submit)="nextFromWelcome($event)">
                <p class="auth-meta">{{ t('register.welcome') }}</p>
                <p class="auth-meta">
                  {{ t('register.discordServer') }}: <span class="num">{{ guildId }}</span>
                </p>
                <p class="hint">{{ t('validation.requiredLegend') }}</p>
                <label class="auth-field" for="tenant-display-name">
                  <span class="label">
                    {{ t('register.displayName') }} <span class="auth-required" aria-hidden="true">*</span>
                  </span>
                  <input
                    id="tenant-display-name"
                    class="input"
                    name="name"
                    type="text"
                    required
                    autocomplete="organization"
                    [value]="displayName()"
                    (input)="onDisplayName($event)"
                  />
                </label>
                <div class="auth-choices">
                  <span class="label" id="register-kind-label">
                    {{ t('register.kind') }} <span class="auth-required" aria-hidden="true">*</span>
                  </span>
                  <div
                    class="auth-tiles"
                    role="radiogroup"
                    aria-labelledby="register-kind-label"
                    aria-required="true"
                    (keydown)="onRadioKeydown($event)"
                  >
                    <button
                      type="button"
                      role="radio"
                      class="auth-tile"
                      id="kind-guild"
                      [attr.aria-checked]="kind() === 'guild'"
                      [attr.tabindex]="kind() === 'guild' ? 0 : -1"
                      (click)="kind.set('guild')"
                    >
                      <span class="auth-tile__head" aria-hidden="true">
                        <span class="auth-tile__icon"><app-icon name="shield" size="1.125rem" /></span>
                        <app-icon class="auth-tile__check" name="check" size="1.125rem" />
                      </span>
                      <span class="auth-tile__title">{{ t('register.kind.guild') }}</span>
                      <span class="auth-tile__hint">{{ t('register.kind.guild_hint') }}</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      class="auth-tile"
                      id="kind-alliance"
                      [attr.aria-checked]="kind() === 'alliance'"
                      [attr.tabindex]="kind() === 'alliance' ? 0 : -1"
                      (click)="kind.set('alliance')"
                    >
                      <span class="auth-tile__head" aria-hidden="true">
                        <span class="auth-tile__icon"><app-icon name="users" size="1.125rem" /></span>
                        <app-icon class="auth-tile__check" name="check" size="1.125rem" />
                      </span>
                      <span class="auth-tile__title">{{ t('register.kind.alliance') }}</span>
                      <span class="auth-tile__hint">{{ t('register.kind.alliance_hint') }}</span>
                    </button>
                  </div>
                </div>
                @if (kind() === 'alliance') {
                  <p class="hint">{{ t('register.memberGuildsAfterAlliance') }}</p>
                }
                <div class="auth-actions auth-actions--split">
                  <button type="submit" class="btn btn--primary btn--lg">
                    {{ t('common.next') }}
                    <app-icon name="arrow-right" size="1rem" />
                  </button>
                </div>
              </form>
            } @else if (step() === 2 && kind() === 'alliance') {
              <form class="auth-stack" ngNativeValidate (submit)="nextFromAlliance($event)">
                <div class="auth-choices">
                  <span class="label" id="alliance-region-label">{{ t('register.region') }}</span>
                  <div
                    class="auth-pills"
                    role="radiogroup"
                    aria-labelledby="alliance-region-label"
                    (keydown)="onRadioKeydown($event)"
                  >
                    @for (region of regions; track region.id) {
                      <button
                        type="button"
                        role="radio"
                        class="auth-pill"
                        [id]="'alliance-region-' + region.id"
                        [attr.aria-checked]="regionId() === region.id"
                        [attr.tabindex]="regionId() === region.id ? 0 : -1"
                        (click)="selectRegion(region.id)"
                      >
                        {{ t(region.labelKey) }}
                      </button>
                    }
                  </div>
                </div>
                <label class="auth-field" for="albion-alliance-search">
                  <span class="label">{{ t('register.albionAlliance') }}</span>
                  <input
                    id="albion-alliance-search"
                    class="input"
                    type="search"
                    autocomplete="off"
                    [value]="searchQ()"
                    (input)="onAllianceSearch($event)"
                    [attr.placeholder]="t('register.albionAllianceHint')"
                  />
                </label>
                @if (searching()) {
                  <app-loading variant="spinner" [label]="t('common.loading')" />
                }
                @if (allianceHits().length) {
                  <ul class="auth-list" [attr.aria-label]="t('register.albionAlliance')">
                    @for (alliance of allianceHits(); track alliance.id) {
                      <li>
                        <button
                          type="button"
                          class="auth-row"
                          [attr.aria-pressed]="pickedAlliance()?.id === alliance.id"
                          (click)="pickAlliance(alliance)"
                        >
                          <span class="auth-row__name">{{ alliance.name }}</span>
                          <span class="auth-row__meta num">{{ alliance.id }}</span>
                          @if (pickedAlliance()?.id === alliance.id) {
                            <span class="auth-row__chevron" aria-hidden="true">
                              <app-icon name="check" size="1.125rem" />
                            </span>
                          }
                        </button>
                      </li>
                    }
                  </ul>
                }
                @if (pickedAlliance() && attachableGuilds().length === 0 && !searching()) {
                  <div class="auth-banner auth-banner--info" role="status">
                    <app-icon name="info" size="1.125rem" />
                    <p class="auth-banner__body m-0">{{ t('register.allianceNeedsGuilds') }}</p>
                  </div>
                }
                @if (attachableGuilds().length) {
                  <fieldset class="auth-choices">
                    <legend class="label">{{ t('register.memberGuilds') }}</legend>
                    @for (guild of attachableGuilds(); track guild.id) {
                      <app-checkbox
                        [inputId]="'member-' + guild.id"
                        [label]="guild.name"
                        [checked]="selectedMemberIds().includes(guild.id)"
                        (checkedChange)="toggleMember(guild.id)"
                      />
                    }
                  </fieldset>
                }
                <div class="auth-actions auth-actions--split">
                  <button type="button" class="btn btn--ghost btn--lg" (click)="step.set(1)">
                    {{ t('common.prev') }}
                  </button>
                  <button
                    type="submit"
                    class="btn btn--primary btn--lg"
                    [disabled]="selectedMemberIds().length === 0"
                  >
                    {{ t('common.next') }}
                    <app-icon name="arrow-right" size="1rem" />
                  </button>
                </div>
              </form>
            } @else if (step() === 2) {
              <form class="auth-stack" ngNativeValidate (submit)="nextFromAlbion($event)">
                <p class="hint">{{ t('validation.requiredLegend') }}</p>
                <div class="auth-choices">
                  <span class="label" id="guild-region-label">
                    {{ t('register.region') }} <span class="auth-required" aria-hidden="true">*</span>
                  </span>
                  <div
                    class="auth-pills"
                    role="radiogroup"
                    aria-labelledby="guild-region-label"
                    aria-required="true"
                    (keydown)="onRadioKeydown($event)"
                  >
                    @for (region of regions; track region.id) {
                      <button
                        type="button"
                        role="radio"
                        class="auth-pill"
                        [id]="'region-' + region.id"
                        [attr.aria-checked]="regionId() === region.id"
                        [attr.tabindex]="regionId() === region.id ? 0 : -1"
                        (click)="selectRegion(region.id)"
                      >
                        {{ t(region.labelKey) }}
                      </button>
                    }
                  </div>
                </div>
                <label class="auth-field" for="albion-guild-search">
                  <span class="label">{{ t('register.albionGuild') }}</span>
                  <input
                    id="albion-guild-search"
                    class="input"
                    name="q"
                    type="search"
                    autocomplete="off"
                    [value]="searchQ()"
                    (input)="onSearchInput($event)"
                    [attr.placeholder]="t('register.albionGuildHint')"
                  />
                </label>
                @if (searching()) {
                  <app-loading variant="spinner" [label]="t('common.loading')" />
                }
                @if (guildHits().length) {
                  <ul class="auth-list auth-list--scroll" [attr.aria-label]="t('register.albionGuild')">
                    @for (guild of guildHits(); track guild.id) {
                      <li>
                        <button
                          type="button"
                          class="auth-row"
                          [attr.aria-pressed]="pickedGuild()?.id === guild.id"
                          (click)="pickedGuild.set(guild)"
                        >
                          <span class="auth-row__name">{{ guild.name }}</span>
                          <span class="auth-row__meta num">{{ guild.id }}</span>
                          @if (pickedGuild()?.id === guild.id) {
                            <span class="auth-row__chevron" aria-hidden="true">
                              <app-icon name="check" size="1.125rem" />
                            </span>
                          }
                        </button>
                      </li>
                    }
                  </ul>
                }
                <div class="auth-actions auth-actions--split">
                  <button type="button" class="btn btn--ghost btn--lg" (click)="step.set(1)">
                    {{ t('common.prev') }}
                  </button>
                  <button type="submit" class="btn btn--primary btn--lg" [disabled]="!pickedGuild()">
                    {{ t('common.next') }}
                    <app-icon name="arrow-right" size="1rem" />
                  </button>
                </div>
              </form>
            } @else {
              <form class="auth-stack" (submit)="submit($event)">
                <dl class="auth-review">
                  <div>
                    <dt>{{ t('register.displayName') }}</dt>
                    <dd>{{ displayName() }}</dd>
                  </div>
                  <div>
                    <dt>{{ t('register.kind') }}</dt>
                    <dd>{{ t(kind() === 'alliance' ? 'register.kind.alliance' : 'register.kind.guild') }}</dd>
                  </div>
                  @if (kind() === 'guild') {
                    <div>
                      <dt>{{ t('register.region') }}</dt>
                      <dd>{{ t(regionLabelKey()) }}</dd>
                    </div>
                    <div>
                      <dt>{{ t('register.albionGuild') }}</dt>
                      <dd>{{ pickedGuild()?.name }} ({{ pickedGuild()?.id }})</dd>
                    </div>
                  } @else {
                    <div>
                      <dt>{{ t('register.albionAlliance') }}</dt>
                      <dd>{{ pickedAlliance()?.name }} ({{ pickedAlliance()?.id }})</dd>
                    </div>
                    <div>
                      <dt>{{ t('register.memberGuilds') }}</dt>
                      <dd>{{ selectedMemberNames() }}</dd>
                    </div>
                  }
                </dl>
                <p class="auth-note">
                  <app-icon name="shield-check" size="0.9375rem" />
                  <span>{{ t('register.superadminHint') }}</span>
                </p>
                @if (error()) {
                  <div class="auth-banner" role="alert">
                    <app-icon name="alert" size="1.125rem" />
                    <p class="auth-banner__body m-0">{{ error() }}</p>
                  </div>
                }
                <div class="auth-actions auth-actions--split">
                  <button type="button" class="btn btn--ghost btn--lg" (click)="step.set(2)">
                    {{ t('common.prev') }}
                  </button>
                  <button type="submit" class="btn btn--primary btn--lg" [disabled]="submitting()">
                    @if (submitting()) {
                      <app-icon name="loader" size="1rem" />
                    }
                    {{ submitting() ? t('common.loading') : t('register.submit') }}
                  </button>
                </div>
              </form>
            }
          }
        </section>
      </main>
    </div>
  `,
})
export class RegisterTenant implements OnInit {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  protected readonly regions = REGIONS;
  protected readonly stepCount = STEP_COUNT;
  protected readonly stepNumbers = Array.from({ length: STEP_COUNT }, (_, index) => index + 1);
  protected readonly guildId = this.route.snapshot.queryParamMap.get('guild') ?? '';
  protected readonly queryName = this.route.snapshot.queryParamMap.get('name') ?? '';
  protected readonly step = signal(1);
  protected readonly kind = signal<'guild' | 'alliance'>('guild');
  protected readonly attachableGuilds = signal<AttachableGuild[]>([]);
  protected readonly selectedMemberIds = signal<string[]>([]);
  protected readonly displayName = signal('');
  protected readonly regionId = signal<'europe' | 'americas' | 'asia'>('europe');
  protected readonly searchQ = signal('');
  protected readonly searching = signal(false);
  protected readonly guildHits = signal<AlbionGuild[]>([]);
  protected readonly pickedGuild = signal<AlbionGuild | null>(null);
  protected readonly allianceHits = signal<AlbionAllianceChoice[]>([]);
  protected readonly pickedAlliance = signal<AlbionAllianceChoice | null>(null);
  protected readonly alreadyRegistered = signal(false);
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The step progress shows only while the wizard itself is on screen. */
  protected readonly inWizard = computed(() => !this.alreadyRegistered() && this.guildId !== '');

  protected t = (key: TranslationKey, params?: Record<string, string | number>) => this.translate.t(key, params);

  protected regionLabelKey(): TranslationKey {
    return REGIONS.find((region) => region.id === this.regionId())?.labelKey ?? 'register.region.europe';
  }

  async ngOnInit(): Promise<void> {
    const profile = this.auth.profile() ?? (await this.auth.load());
    if (!profile) {
      const next = `/register-tenant?guild=${encodeURIComponent(this.guildId)}`;
      await this.router.navigate(['/login'], { queryParams: { next } });
      return;
    }
    if (!this.guildId) {
      await this.router.navigateByUrl('/needs-tenant');
      return;
    }
    try {
      const status = await firstValueFrom(
        this.api.get<TenantStatus>(`api/tenants/${this.guildId}/status`),
      );
      if (status.registered) {
        this.alreadyRegistered.set(true);
        return;
      }
      this.displayName.set(status.name || this.queryName);
    } catch {
      this.displayName.set(this.queryName);
    }
  }

  protected onDisplayName(event: Event): void {
    this.displayName.set((event.target as HTMLInputElement).value);
  }

  protected nextFromWelcome(event: SubmitEvent): void {
    event.preventDefault();
    if (!this.displayName().trim()) {
      return;
    }
    this.step.set(2);
  }

  protected toggleMember(id: string): void {
    this.selectedMemberIds.update((ids) =>
      ids.includes(id) ? ids.filter((current) => current !== id) : [...ids, id],
    );
  }

  protected nextFromAlliance(event: SubmitEvent): void {
    event.preventDefault();
    if (!this.pickedAlliance() || this.selectedMemberIds().length === 0) {
      return;
    }
    this.step.set(3);
  }

  protected onAllianceSearch(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchQ.set(value);
    this.searchAlliances(value);
  }

  protected async pickAlliance(alliance: AlbionAllianceChoice): Promise<void> {
    this.pickedAlliance.set(alliance);
    this.selectedMemberIds.set([]);
    try {
      const guilds = await firstValueFrom(
        this.api.get<AttachableGuild[]>('api/tenants/attachable-guilds', {
          albion_alliance_id: alliance.id,
          region: this.regionId(),
        }),
      );
      this.attachableGuilds.set(guilds ?? []);
    } catch {
      this.attachableGuilds.set([]);
    }
  }

  protected selectedMemberNames(): string {
    const selected = new Set(this.selectedMemberIds());
    return this.attachableGuilds()
      .filter((guild) => selected.has(guild.id))
      .map((guild) => guild.name)
      .join(', ');
  }

  protected onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchQ.set(value);
    this.searchGuilds(value);
  }

  /**
   * Radio-group keyboard pattern for the kind tiles and region pills: the arrow keys move focus
   * and the choice together, wrapping at the ends.
   */
  protected onRadioKeydown(event: KeyboardEvent): void {
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !backward) {
      return;
    }
    const group = event.currentTarget as HTMLElement;
    const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
    const index = radios.indexOf(event.target as HTMLElement);
    if (index < 0 || radios.length === 0) {
      return;
    }
    event.preventDefault();
    const next = radios[(index + (forward ? 1 : -1) + radios.length) % radios.length];
    next.focus();
    next.click();
  }

  /** A guild id is only meaningful in the region it was searched in. */
  protected selectRegion(id: 'europe' | 'americas' | 'asia'): void {
    if (this.regionId() === id) {
      return;
    }
    this.regionId.set(id);
    this.pickedGuild.set(null);
    this.pickedAlliance.set(null);
    this.guildHits.set([]);
    this.allianceHits.set([]);
    this.attachableGuilds.set([]);
    this.selectedMemberIds.set([]);
    if (this.kind() === 'alliance') {
      this.searchAlliances(this.searchQ());
    } else {
      this.searchGuilds(this.searchQ());
    }
  }

  protected nextFromAlbion(event: SubmitEvent): void {
    event.preventDefault();
    if (!this.pickedGuild()) {
      return;
    }
    this.step.set(3);
  }

  protected async submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!this.guildId) {
      return;
    }
    const body = this.registerBody();
    if (!body) {
      return;
    }
    this.submitting.set(true);
    this.error.set(null);
    try {
      await firstValueFrom(this.api.post('api/tenants/register', body));
      await this.auth.switchTenant(this.guildId);
      await this.router.navigateByUrl('/dashboard');
    } catch {
      // The API message is not shown: it is English, server-side text. The localised copy says what to do.
      this.error.set(this.t('register.submitFailed'));
    } finally {
      this.submitting.set(false);
    }
  }

  private registerBody(): RegisterTenantRequest | null {
    const name = this.displayName().trim();
    if (!name) {
      return null;
    }
    if (this.kind() === 'alliance') {
      const memberGuildIds = this.selectedMemberIds();
      if (memberGuildIds.length === 0) {
        return null;
      }
      const alliance = this.pickedAlliance();
      if (!alliance) {
        return null;
      }
      return {
        id: this.guildId,
        name,
        kind: 'alliance',
        member_guild_ids: memberGuildIds,
        albion_alliance_id: alliance.id,
        albion_api_region: this.regionId(),
      };
    }
    const guild = this.pickedGuild();
    if (!guild) {
      return null;
    }
    return {
      id: this.guildId,
      name,
      kind: 'guild',
      albion_guild_id: guild.id,
      albion_api_region: this.regionId(),
    };
  }

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every keystroke and region change so a late response cannot win. */
  private searchGeneration = 0;

  private searchAlliances(raw: string): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    const generation = ++this.searchGeneration;
    const region = this.regionId();
    const q = raw.trim();
    if (q.length < 2) {
      this.allianceHits.set([]);
      this.searching.set(false);
      return;
    }
    this.searchTimer = setTimeout(() => {
      void this.runAllianceSearch(q, region, generation);
    }, 250);
  }

  private async runAllianceSearch(
    q: string,
    region: 'europe' | 'americas' | 'asia',
    generation: number,
  ): Promise<void> {
    this.searching.set(true);
    try {
      const result = await firstValueFrom(
        this.api.get<AlbionAllianceChoice[]>('api/tenants/albion-alliances', { q, region }),
      );
      if (generation !== this.searchGeneration) {
        return;
      }
      this.allianceHits.set(result ?? []);
    } catch {
      if (generation === this.searchGeneration) {
        this.allianceHits.set([]);
      }
    } finally {
      if (generation === this.searchGeneration) {
        this.searching.set(false);
      }
    }
  }

  private searchGuilds(raw: string): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    const generation = ++this.searchGeneration;
    const region = this.regionId();
    const q = raw.trim();
    if (q.length < 2) {
      this.guildHits.set([]);
      this.searching.set(false);
      return;
    }
    this.searchTimer = setTimeout(() => {
      void this.runSearch(q, region, generation);
    }, 250);
  }

  private async runSearch(
    q: string,
    region: 'europe' | 'americas' | 'asia',
    generation: number,
  ): Promise<void> {
    this.searching.set(true);
    try {
      const result = await firstValueFrom(
        this.api.get<AlbionSearchResult>('api/tenants/albion-search', {
          q,
          region,
        }),
      );
      if (generation !== this.searchGeneration) {
        return;
      }
      this.guildHits.set(result.guilds ?? []);
    } catch {
      if (generation !== this.searchGeneration) {
        return;
      }
      this.guildHits.set([]);
    } finally {
      if (generation === this.searchGeneration) {
        this.searching.set(false);
      }
    }
  }
}
