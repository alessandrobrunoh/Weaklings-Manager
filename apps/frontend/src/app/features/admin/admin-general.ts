import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import {
  discordGuildIconUrl,
  type BrandColors,
  type DiscordLocale,
  type GuildSettingsView,
  type UpdateGuildSettingsRequest,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { BrandingService, normalizeHex } from '../../core/services/branding.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { PageStack } from '../../shared/components/page-stack/page-stack';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '../../shared/components/searchable-select/searchable-select';
import { Select } from '../../shared/components/select/select';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { ADMIN_SETTINGS_STYLES } from './admin-settings.styles';

/** The three editable slots, in the order they read on the page. */
const SLOTS = [
  { key: 'primary', labelKey: 'admin.general.primary', hintKey: 'admin.general.primaryHint' },
  { key: 'secondary', labelKey: 'admin.general.secondary', hintKey: 'admin.general.secondaryHint' },
  { key: 'tertiary', labelKey: 'admin.general.tertiary', hintKey: 'admin.general.tertiaryHint' },
] as const satisfies readonly {
  key: keyof BrandColors;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
}[];

/** Fallbacks shown in the colour inputs when a slot is on the product default. */
const DEFAULTS: Record<keyof BrandColors, string> = {
  primary: '#5865f2',
  secondary: '#8b31a0',
  tertiary: '#eb459e',
};

/** One-click colours offered beside every slot (the design's swatch row); any hex still works. */
const PRESETS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7'] as const;

/** What the save state line shows. `saved` lasts until the next edit. */
type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

const SAVE_STATE_TONE: Record<SaveState, 'neutral' | 'warning' | 'info' | 'success' | 'error'> = {
  clean: 'neutral',
  dirty: 'warning',
  saving: 'info',
  saved: 'success',
  error: 'error',
};

const SAVE_STATE_LABEL: Record<SaveState, TranslationKey> = {
  clean: 'admin.general.stateClean',
  dirty: 'admin.general.stateDirty',
  saving: 'admin.general.stateSaving',
  saved: 'admin.general.stateSaved',
  error: 'admin.general.stateError',
};

/** Guild-wide language and time zone, edited here and stored with the guild settings. */
interface GuildDraft {
  locale: DiscordLocale;
  timezone: string;
}

/** An entered colour that is not a hex value. Empty means "product default", which is valid. */
function isInvalidColour(value: string | null | undefined): boolean {
  return !!value && !normalizeHex(value);
}

/** Every IANA zone the browser knows, or none on runtimes without `Intl.supportedValuesOf`. */
function knownTimeZones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    return intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

/**
 * General guild settings: how the guild looks across the app and Discord.
 *
 * Three cards, as in the design: the guild logo (the Discord server icon, read only), the guild
 * itself (name, message language, time zone) and its colours. One Save in the header writes the
 * colours to `api/admin/branding` and the language and time zone to `api/admin/settings`, each only
 * when it changed. Editing a colour previews it live across the whole app; leaving with unsaved
 * edits drops the preview, while saved colours stay painted for the rest of the session.
 */
@Component({
  selector: 'app-admin-general',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorState, Icon, Loading, PageHeader, PageStack, SearchableSelect, Select, StatusChip],
  styles: [
    ADMIN_SETTINGS_STYLES,
    `
      .header-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: 0.5rem 0.75rem;
      }
      .logo-card {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1.5rem 2.5rem;
        padding: 2rem;
        border-radius: var(--radius-panels);
        background: var(--color-surface);
      }
      .logo-card__art {
        display: grid;
        flex-shrink: 0;
        place-items: center;
        inline-size: 9rem;
        block-size: 9rem;
        overflow: hidden;
        border-radius: var(--radius-panels);
        background: var(--color-surface-2);
        color: var(--color-text);
        font-size: 3rem;
        font-weight: 800;
      }
      .logo-card__art img,
      .logo-card__small img {
        inline-size: 100%;
        block-size: 100%;
        object-fit: cover;
      }
      .logo-card__body {
        display: grid;
        flex: 1 1 16rem;
        gap: 0.5rem;
        min-width: 0;
      }
      .logo-card__title {
        margin: 0;
        color: var(--color-text);
        font-size: 1.25rem;
        font-weight: 700;
      }
      .logo-card__hint {
        margin: 0;
        max-width: 32rem;
        color: var(--color-text-secondary);
        font-size: 0.875rem;
        font-weight: 500;
        line-height: 1.5;
      }
      .logo-card__aside {
        display: grid;
        justify-items: center;
        gap: 0.5rem;
        color: var(--color-text-muted);
        font-size: 0.8125rem;
        font-weight: 500;
      }
      .logo-card__small {
        display: grid;
        place-items: center;
        inline-size: 7.5rem;
        block-size: 7.5rem;
        overflow: hidden;
        border-radius: var(--radius-panels);
        background: var(--color-surface-2);
        color: var(--color-text);
        font-size: 2rem;
        font-weight: 800;
      }
      @media (max-width: 640px) {
        .logo-card {
          padding: 1.25rem;
        }
        .logo-card__aside {
          display: none;
        }
      }
      .colour-control {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: 0.625rem;
      }
      .swatches {
        display: flex;
        flex-wrap: wrap;
        gap: 0.625rem;
      }
      .swatch {
        inline-size: 1.75rem;
        block-size: 1.75rem;
        padding: 0;
        border: 2px solid transparent;
        border-radius: 50%;
        cursor: pointer;
      }
      .swatch[aria-pressed='true'] {
        outline: 2px solid var(--color-text);
        outline-offset: 2px;
      }
      .swatch:focus-visible {
        outline: 2px solid var(--color-primary);
        outline-offset: 2px;
      }
      /* A colour input styled as a swatch: the native control is the picker, so it stays the
         thing that opens, and only its chrome is replaced. */
      .slot__picker {
        inline-size: 2.25rem;
        block-size: 2.25rem;
        flex-shrink: 0;
        padding: 0;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-inputs);
        background: transparent;
        cursor: pointer;
      }
      .slot__picker::-webkit-color-swatch-wrapper {
        padding: 2px;
      }
      .slot__picker::-webkit-color-swatch,
      .slot__picker::-moz-color-swatch {
        border: none;
        border-radius: calc(var(--radius-inputs) - 2px);
      }
      .slot__hex {
        inline-size: 7.5rem;
        font-family: var(--font-mono);
        text-transform: uppercase;
      }
      @media (max-width: 640px) {
        .colour-control {
          justify-content: flex-start;
        }
      }
    `,
  ],
  template: `
    <app-page-header [title]="t('admin.general.title')" [subtitle]="t('admin.general.subtitle')">
      <div pageActions class="header-actions">
        @if (!loading() && !loadFailed()) {
          <div role="status" aria-live="polite">
            <app-status-chip [value]="saveState()" [toneOverride]="saveTone()" [label]="stateLabel()" />
          </div>
          @if (dirty()) {
            <button type="button" class="btn btn--ghost" [disabled]="saving()" (click)="onRevert()">
              {{ t('admin.general.discard') }}
            </button>
          }
        }
        <button
          type="submit"
          form="general-form"
          class="btn btn--primary"
          [disabled]="loading() || saving() || invalid() || !dirty()"
        >
          <app-icon name="check" size="1.125rem" />
          {{ t('common.save') }}
        </button>
      </div>
    </app-page-header>

    <app-page-stack>
      @if (loading()) {
        <app-loading variant="detail" />
      } @else if (loadFailed()) {
        <app-error-state
          [message]="t('admin.general.loadError')"
          [retryLabel]="t('common.retry')"
          (retry)="load()"
        />
      } @else {
        <section class="logo-card" aria-labelledby="general-logo-heading">
          <div class="logo-card__art" aria-hidden="true">
            @if (iconUrl(); as url) {
              <img [src]="url" alt="" width="144" height="144" />
            } @else {
              {{ initial() }}
            }
          </div>
          <div class="logo-card__body">
            <h2 id="general-logo-heading" class="logo-card__title">{{ t('admin.general.logoTitle') }}</h2>
            <p class="logo-card__hint">{{ t('admin.general.logoHint') }}</p>
          </div>
          <div class="logo-card__aside" aria-hidden="true">
            <div class="logo-card__small">
              @if (iconUrl(); as url) {
                <img [src]="url" alt="" width="120" height="120" />
              } @else {
                {{ initial() }}
              }
            </div>
            <span>{{ t('admin.general.logoSmall') }}</span>
          </div>
        </section>

        <form id="general-form" class="grid gap-[var(--page-gap,2rem)]" novalidate (submit)="onSave($event)">
          <section class="set-card" aria-labelledby="general-guild-heading">
            <div class="set-head">
              <h2 id="general-guild-heading" class="set-head__title">{{ t('admin.general.guildTitle') }}</h2>
            </div>
            <div class="set-row">
              <div class="set-row__text">
                <span class="set-row__label">{{ t('admin.general.guildName') }}</span>
                <p class="set-row__hint">{{ t('admin.general.guildNameHint') }}</p>
              </div>
              <div class="set-row__control">
                <span class="set-row__value">{{ guildName() }}</span>
              </div>
            </div>

            @if (guildSettingsFailed()) {
              <div class="set-row">
                <p class="set-error" role="alert">{{ t('admin.general.guildSettingsError') }}</p>
              </div>
            } @else {
              <div class="set-row">
                <div class="set-row__text">
                  <span id="general-locale-label" class="set-row__label">{{ t('admin.discord.locale') }}</span>
                  <p id="general-locale-hint" class="set-row__hint">{{ t('admin.discord.localeHint') }}</p>
                </div>
                <div class="set-row__control">
                  <app-select
                    [options]="localeOptions()"
                    [value]="guildDraft().locale"
                    [ariaLabelledBy]="'general-locale-label'"
                    [ariaDescribedBy]="'general-locale-hint'"
                    (valueChange)="setLocale($event)"
                  />
                </div>
              </div>
              <div class="set-row">
                <div class="set-row__text">
                  <span class="set-row__label">{{ t('admin.discord.eventTimezone') }}</span>
                  <p class="set-row__hint">{{ t('admin.discord.eventTimezoneHint') }}</p>
                </div>
                <div class="set-row__control">
                  @if (timeZoneOptions().length > 1) {
                    <app-searchable-select
                      [options]="timeZoneOptions()"
                      [value]="guildDraft().timezone"
                      [allowEmpty]="false"
                      [searchPlaceholder]="t('common.search')"
                      [noMatchesLabel]="t('picker.noMatches')"
                      [emptyOptionsLabel]="t('picker.empty')"
                      [ariaLabel]="t('admin.discord.eventTimezone')"
                      (valueChange)="setTimezone($event)"
                    />
                  } @else {
                    <input
                      class="input"
                      type="text"
                      maxlength="64"
                      autocomplete="off"
                      [value]="guildDraft().timezone"
                      [attr.aria-label]="t('admin.discord.eventTimezone')"
                      (input)="onTimezoneInput($event)"
                    />
                  }
                </div>
              </div>
            }
          </section>

          <section class="set-card" aria-labelledby="brand-colors-heading">
            <div class="set-head">
              <div>
                <h2 id="brand-colors-heading" class="set-head__title">{{ t('admin.general.colorsTitle') }}</h2>
                <p class="set-head__hint">{{ t('admin.general.membersHint') }}</p>
              </div>
              <span class="chip chip--neutral">
                <app-icon name="users" size="0.875rem" />
                {{ t('admin.general.affectsMembers') }}
              </span>
            </div>

            @for (slot of slots; track slot.key; let first = $first) {
              <div class="set-row" [class.set-row--first]="first">
                <div class="set-row__text">
                  <label class="set-row__label" [attr.for]="'brand-' + slot.key + '-hex'">{{ t(slot.labelKey) }}</label>
                  <p class="set-row__hint" [id]="'brand-' + slot.key + '-hint'">{{ t(slot.hintKey) }}</p>
                  @if (isInvalid(slot.key)) {
                    <p class="set-error" role="alert" [id]="'brand-' + slot.key + '-error'">
                      {{ t('admin.general.invalid') }}
                    </p>
                  }
                </div>
                <div class="set-row__control set-row__control--auto">
                  <div class="colour-control">
                    <div class="swatches" role="group" [attr.aria-label]="t('admin.general.presets')">
                      @for (preset of presets; track preset) {
                        <button
                          type="button"
                          class="swatch"
                          [style.background-color]="preset"
                          [attr.aria-pressed]="isPreset(slot.key, preset)"
                          [attr.aria-label]="presetLabel(preset)"
                          (click)="setSlot(slot.key, preset)"
                        ></button>
                      }
                    </div>
                    <input
                      type="color"
                      class="slot__picker"
                      [attr.aria-label]="t('admin.general.customColour') + ' · ' + t(slot.labelKey)"
                      [value]="swatchValue(slot.key)"
                      (input)="onColor(slot.key, $event)"
                    />
                    <input
                      type="text"
                      class="input slot__hex"
                      spellcheck="false"
                      autocomplete="off"
                      [id]="'brand-' + slot.key + '-hex'"
                      [value]="draft()[slot.key] ?? ''"
                      [attr.placeholder]="defaults[slot.key]"
                      [attr.aria-invalid]="isInvalid(slot.key)"
                      [attr.aria-describedby]="describedBy(slot.key)"
                      (input)="onHex(slot.key, $event)"
                    />
                    @if (draft()[slot.key]) {
                      <button type="button" class="btn btn--ghost btn--sm" (click)="onReset(slot.key)">
                        {{ t('admin.general.useDefault') }}
                      </button>
                    } @else {
                      <span class="chip chip--neutral">{{ t('admin.general.defaultChip') }}</span>
                    }
                  </div>
                </div>
              </div>
            }
          </section>

          @if (saveError()) {
            <p class="set-error" role="alert">{{ t('admin.general.saveError') }}</p>
          }
        </form>
      }
    </app-page-stack>
  `,
})
export class AdminGeneral implements OnDestroy {
  private readonly api = inject(ApiService);
  private readonly branding = inject(BrandingService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);
  protected readonly auth = inject(AuthService);

  protected readonly slots = SLOTS;
  protected readonly defaults = DEFAULTS;
  protected readonly presets = PRESETS;

  /** Colours as last read from the server. */
  private readonly saved = signal<BrandColors>({});
  /** Colours as edited, `null`/absent meaning "product default". */
  protected readonly draft = signal<BrandColors>({});
  /** Language and time zone as last read; `null` when they could not be read. */
  private readonly savedGuild = signal<GuildDraft | null>(null);
  protected readonly guildDraft = signal<GuildDraft>({ locale: 'auto', timezone: '' });
  protected readonly guildSettingsFailed = signal(false);
  protected readonly iconUrl = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly saving = signal(false);
  protected readonly saveError = signal(false);
  /** Set by a successful save, cleared by the next edit, revert or reload. */
  private readonly justSaved = signal(false);

  protected readonly guildName = computed(
    () => this.auth.profile()?.tenant_name ?? this.t('app.title'),
  );
  protected readonly initial = computed(() => this.guildName().trim().charAt(0).toUpperCase());

  private readonly coloursDirty = computed(() =>
    SLOTS.some((slot) => (this.draft()[slot.key] ?? '') !== (this.saved()[slot.key] ?? '')),
  );

  private readonly guildDirty = computed(() => {
    const saved = this.savedGuild();
    const draft = this.guildDraft();
    return !!saved && (saved.locale !== draft.locale || saved.timezone !== draft.timezone.trim());
  });

  protected readonly dirty = computed(() => this.coloursDirty() || this.guildDirty());

  /** True while a slot holds something that is not a hex colour, or the time zone is blank. */
  protected readonly invalid = computed(
    () =>
      SLOTS.some((slot) => isInvalidColour(this.draft()[slot.key])) ||
      (this.savedGuild() !== null && this.guildDraft().timezone.trim() === ''),
  );

  protected readonly saveState = computed<SaveState>(() => {
    if (this.saving()) {
      return 'saving';
    }
    if (this.saveError()) {
      return 'error';
    }
    if (this.dirty()) {
      return 'dirty';
    }
    return this.justSaved() ? 'saved' : 'clean';
  });
  protected readonly saveTone = computed(() => SAVE_STATE_TONE[this.saveState()]);

  protected readonly localeOptions = computed(() => [
    { value: 'auto', label: this.t('admin.discord.localeAuto') },
    { value: 'it', label: this.t('admin.discord.localeIt') },
    { value: 'en', label: this.t('admin.discord.localeEn') },
  ]);

  private readonly zones = knownTimeZones();

  /** IANA zones, keeping the saved value visible even when the browser does not list it. */
  protected readonly timeZoneOptions = computed<SearchableSelectOption[]>(() => {
    const current = this.guildDraft().timezone;
    const zones = current && !this.zones.includes(current) ? [current, ...this.zones] : this.zones;
    return zones.map((zone) => ({ id: zone, label: zone.replaceAll('_', ' ') }));
  });

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    void this.load();
    void this.loadIcon();
  }

  ngOnDestroy(): void {
    // Leaving with unsaved edits must not keep the app in a colour nobody saved.
    // Saved colours stay painted: the session profile still carries the old ones until
    // `/auth/me` refreshes it, and dropping the preview would repaint the old colours.
    if (this.coloursDirty()) {
      this.branding.clearPreview();
    }
  }

  protected stateLabel(): string {
    return this.t(SAVE_STATE_LABEL[this.saveState()]);
  }

  protected isInvalid(key: keyof BrandColors): boolean {
    return isInvalidColour(this.draft()[key]);
  }

  protected isPreset(key: keyof BrandColors, preset: string): boolean {
    return normalizeHex(this.draft()[key]) === preset;
  }

  protected presetLabel(preset: string): string {
    return this.t('admin.general.presetLabel', { colour: preset.toUpperCase() });
  }

  protected describedBy(key: keyof BrandColors): string {
    const hint = `brand-${key}-hint`;
    return this.isInvalid(key) ? `${hint} brand-${key}-error` : hint;
  }

  /** Native colour inputs need a concrete value, so an empty slot shows the default. */
  protected swatchValue(key: keyof BrandColors): string {
    return normalizeHex(this.draft()[key]) ?? this.defaults[key];
  }

  protected onColor(key: keyof BrandColors, event: Event): void {
    this.setSlot(key, (event.target as HTMLInputElement).value);
  }

  protected onHex(key: keyof BrandColors, event: Event): void {
    this.setSlot(key, (event.target as HTMLInputElement).value);
  }

  protected onReset(key: keyof BrandColors): void {
    this.setSlot(key, '');
  }

  protected setLocale(value: string): void {
    if (value !== 'auto' && value !== 'it' && value !== 'en') {
      return;
    }
    this.editGuild({ locale: value });
  }

  protected setTimezone(value: string): void {
    this.editGuild({ timezone: value });
  }

  protected onTimezoneInput(event: Event): void {
    this.editGuild({ timezone: (event.target as HTMLInputElement).value });
  }

  protected onRevert(): void {
    this.draft.set({ ...this.saved() });
    const savedGuild = this.savedGuild();
    if (savedGuild) {
      this.guildDraft.set({ ...savedGuild });
    }
    this.saveError.set(false);
    this.justSaved.set(false);
    this.branding.clearPreview();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    this.saveError.set(false);
    this.justSaved.set(false);
    try {
      const [colors] = await Promise.all([
        firstValueFrom(this.api.get<BrandColors>('api/admin/branding')),
        this.loadGuildSettings(),
      ]);
      this.saved.set(colors ?? {});
      this.draft.set({ ...(colors ?? {}) });
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected async onSave(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.invalid() || !this.dirty() || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.saveError.set(false);
    this.justSaved.set(false);
    try {
      const tasks: Promise<void>[] = [];
      if (this.coloursDirty()) {
        tasks.push(this.saveColours());
      }
      if (this.guildDirty()) {
        tasks.push(this.saveGuild());
      }
      await Promise.all(tasks);
      this.justSaved.set(true);
      this.toasts.success(this.t('admin.general.saved'));
    } catch {
      // The API's own message is not shown: it is not translated. The draft is kept so the
      // admin can retry without re-entering anything.
      this.saveError.set(true);
      this.toasts.error(this.t('admin.general.saveError'));
    } finally {
      this.saving.set(false);
    }
  }

  protected setSlot(key: keyof BrandColors, raw: string): void {
    const value = raw.trim();
    this.saveError.set(false);
    this.justSaved.set(false);
    this.draft.update((current) => ({ ...current, [key]: value || null }));
    this.branding.preview(this.draft());
  }

  private editGuild(patch: Partial<GuildDraft>): void {
    this.saveError.set(false);
    this.justSaved.set(false);
    this.guildDraft.update((current) => ({ ...current, ...patch }));
  }

  private async saveColours(): Promise<void> {
    // `""` is the API's "clear it", which is not the same as omitting the
    // field — omitting would leave the old colour in place.
    const body = Object.fromEntries(SLOTS.map((slot) => [slot.key, this.draft()[slot.key] ?? '']));
    const colors = await firstValueFrom(this.api.put<BrandColors>('api/admin/branding', body));
    this.saved.set(colors ?? {});
    this.draft.set({ ...(colors ?? {}) });
    // Keep the preview so the app stays painted with the saved colours until
    // the next `/auth/me` refreshes the session profile.
    this.branding.preview(colors ?? {});
  }

  private async saveGuild(): Promise<void> {
    const draft = this.guildDraft();
    // Only these two fields are sent; the backend leaves every omitted setting unchanged.
    const body: UpdateGuildSettingsRequest = {
      discord_locale: draft.locale,
      discord_event_timezone: draft.timezone.trim(),
    };
    const updated = await firstValueFrom(
      this.api.put<GuildSettingsView>('api/admin/settings', body),
    );
    const next = toGuildDraft(updated);
    this.savedGuild.set(next);
    this.guildDraft.set({ ...next });
  }

  /** A failure here only hides the language and time zone rows; the colours stay editable. */
  private async loadGuildSettings(): Promise<void> {
    this.guildSettingsFailed.set(false);
    try {
      const settings = await firstValueFrom(this.api.get<GuildSettingsView>('api/admin/settings'));
      const draft = toGuildDraft(settings);
      this.savedGuild.set(draft);
      this.guildDraft.set({ ...draft });
    } catch {
      this.savedGuild.set(null);
      this.guildSettingsFailed.set(true);
    }
  }

  /** The guild logo is the Discord server icon; without one the card shows the initial. */
  private async loadIcon(): Promise<void> {
    const tenantId = this.auth.profile()?.tenant_id;
    if (!tenantId) {
      return;
    }
    try {
      const tenants = await this.auth.myTenants();
      const tenant = tenants.find((choice) => choice.id === tenantId);
      this.iconUrl.set(tenant ? discordGuildIconUrl(tenant.id, tenant.icon_hash) : null);
    } catch {
      this.iconUrl.set(null);
    }
  }
}

function toGuildDraft(settings: GuildSettingsView | null | undefined): GuildDraft {
  return {
    locale: settings?.discord_locale ?? 'auto',
    timezone: settings?.discord_event_timezone ?? 'Europe/Rome',
  };
}
