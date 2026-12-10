import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import {
  ChristmasSettings, defaultLayers, intensities, ornamentKeys, ornaments, presets,
  type ChristmasDefaults, type Ornament,
} from '../../layout/christmas-settings';
import { Icon } from '../../shared/components/icon/icon';
import { PlatformSwitch } from './platform-switch';
import { PLATFORM_STYLES } from './platform.styles';

/**
 * Platform-wide Christmas decoration defaults, shown on the hub as a settings panel. Everyone can
 * still override them in their own browser. Edits stay local until saved; ornament, preset and
 * intensity names come from the shared layout catalog.
 */
@Component({
  selector: 'app-platform-christmas',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, PlatformSwitch],
  styles: [
    PLATFORM_STYLES,
    `
      .xmas-head {
        display: flex;
        align-items: flex-start;
        gap: 1rem;
      }
      .xmas-fields {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
        gap: 1rem;
      }
      fieldset {
        margin: 0;
        padding: 0;
        border: 0;
      }
      legend {
        padding: 0;
      }
    `,
  ],
  template: `
    <section class="pf-panel" aria-labelledby="christmas-title">
      <div class="xmas-head">
        <span class="pf-icon-box" aria-hidden="true"><app-icon name="sparkles" size="1.1875rem" /></span>
        <div class="grid gap-1">
          <h2 id="christmas-title" class="pf-panel__title">{{ t('platform.christmas.title') }}</h2>
          <p class="pf-panel__hint">{{ t('platform.christmas.hint') }}</p>
        </div>
      </div>

      @if (settings.defaults(); as defaults) {
        <form class="grid gap-4" (submit)="save($event, defaults)">
          <fieldset class="grid gap-4" [disabled]="saving()">
            <app-platform-switch
              inputId="christmas-enabled"
              [label]="t('platform.christmas.enable')"
              [checked]="enabled(defaults)"
              [disabled]="saving()"
              (checkedChange)="enabledDraft.set($event)"
            />

            <div class="xmas-fields">
              <label class="grid gap-1" for="christmas-preset">
                <span class="label">{{ t('platform.christmas.preset') }}</span>
                <select id="christmas-preset" class="select" (change)="onPreset($event)">
                  @for (item of presets; track item.name; let i = $index) {
                    <option [value]="i + 1" [selected]="config(defaults).preset === i + 1">{{ item.name }}</option>
                  }
                </select>
              </label>
              <label class="grid gap-1" for="christmas-intensity">
                <span class="label">{{ t('platform.christmas.intensity') }}</span>
                <select id="christmas-intensity" class="select" (change)="onIntensity($event)">
                  @for (name of intensities; track name; let i = $index) {
                    <option [value]="i + 1" [selected]="intensity(defaults) === i + 1">{{ name }}</option>
                  }
                </select>
              </label>
            </div>

            <fieldset class="grid gap-2">
              <legend class="label">{{ t('platform.christmas.layers') }}</legend>
              <p class="pf-panel__hint">{{ t('platform.christmas.layersHint') }}</p>
              <div class="pf-chips">
                @for (key of keys; track key; let i = $index) {
                  <button
                    type="button"
                    class="pf-chip"
                    [attr.aria-pressed]="selected(defaults).includes(key)"
                    (click)="toggle(defaults, i, !selected(defaults).includes(key))"
                  >
                    @if (selected(defaults).includes(key)) {
                      <app-icon name="check" size="0.875rem" />
                    }
                    {{ ornaments[key] }}
                  </button>
                }
              </div>
            </fieldset>

            <div class="pf-panel__actions">
              <p class="hint" role="status">{{ message() }}</p>
              <button class="btn btn--primary" type="submit">{{ t('platform.christmas.save') }}</button>
            </div>
          </fieldset>
        </form>
      } @else if (settings.failed()) {
        <p class="pf-panel__hint" role="status">{{ t('platform.christmas.loadFailed') }}</p>
        <div>
          <button class="btn btn--soft" type="button" (click)="settings.load()">{{ t('common.retry') }}</button>
        </div>
      } @else {
        <p class="pf-panel__hint" role="status">{{ t('common.loading') }}</p>
      }
    </section>
  `,
})
export class PlatformChristmas {
  protected readonly settings = inject(ChristmasSettings);
  private readonly translate = inject(TranslateService);
  protected readonly presets = presets;
  protected readonly intensities = intensities;
  protected readonly keys = ornamentKeys;
  protected readonly ornaments = ornaments;
  protected readonly draft = signal<Pick<ChristmasDefaults, 'preset' | 'layers'> | null>(null);
  protected readonly enabledDraft = signal<boolean | null>(null);
  protected readonly intensityDraft = signal<number | null>(null);
  protected readonly saving = signal(false);
  private readonly messageKey = signal<TranslationKey | null>(null);
  protected readonly message = computed(() => {
    const key = this.messageKey();
    return key ? this.t(key) : '';
  });

  protected t = (key: TranslationKey) => this.translate.t(key);

  protected config(defaults: ChristmasDefaults): ChristmasDefaults {
    return { ...defaults, ...this.draft() };
  }

  protected enabled(defaults: ChristmasDefaults): boolean {
    return this.enabledDraft() ?? defaults.enabled;
  }

  protected intensity(defaults: ChristmasDefaults): number {
    return this.intensityDraft() ?? defaults.intensity;
  }

  protected selected(defaults: ChristmasDefaults): readonly Ornament[] {
    return defaultLayers(this.config(defaults));
  }

  protected onPreset(event: Event): void {
    this.draft.set({ preset: +(event.target as HTMLSelectElement).value, layers: null });
  }

  protected onIntensity(event: Event): void {
    this.intensityDraft.set(+(event.target as HTMLSelectElement).value);
  }

  protected toggle(defaults: ChristmasDefaults, index: number, checked: boolean): void {
    const config = this.config(defaults);
    const selected = defaultLayers(config);
    const mask = ornamentKeys.reduce((value, key, i) =>
      selected.includes(key) ? value | (1 << i) : value, 0);
    const bit = 1 << index;
    this.draft.set({ preset: config.preset, layers: checked ? mask | bit : mask & ~bit });
  }

  protected async save(event: Event, defaults: ChristmasDefaults): Promise<void> {
    event.preventDefault();
    this.saving.set(true);
    this.messageKey.set(null);
    const config = this.config(defaults);
    try {
      await this.settings.save({
        enabled: this.enabled(defaults),
        preset: config.preset,
        intensity: this.intensity(defaults),
        layers: config.layers,
      });
      this.draft.set(null);
      this.enabledDraft.set(null);
      this.intensityDraft.set(null);
      this.messageKey.set('platform.christmas.saved');
    } catch {
      this.messageKey.set('platform.christmas.saveFailed');
    } finally {
      this.saving.set(false);
    }
  }
}
