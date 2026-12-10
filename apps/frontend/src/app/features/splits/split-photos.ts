import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { SplitPhoto } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { Dialog } from '../../shared/components/dialog/dialog';

/**
 * Photos members posted in the split's Discord Forum post. The bot records them; the website
 * only shows the Discord images, whose URLs the backend refreshes before they expire.
 */
@Component({
  selector: 'app-split-photos',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
        @if (loading()) {
          <p class="sp-muted" role="status">{{ t('splits.photos.loading') }}</p>
        } @else if (failed()) {
          <p class="sp-muted" role="alert">{{ t('splits.photos.error') }}</p>
        } @else if (photos().length === 0) {
          <p class="sp-muted">{{ t('splits.photos.empty') }}</p>
        } @else {
          <ul class="sp-grid" [attr.aria-label]="t('splits.photos.title')">
            @for (photo of photos(); track photo.id; let i = $index) {
              <li>
                <button
                  type="button"
                  class="sp-thumb"
                  [attr.aria-label]="t('splits.photos.open', { name: photo.filename })"
                  [attr.title]="caption(photo)"
                  (click)="selected.set(i)"
                >
                  <img
                    [src]="photo.url"
                    [alt]="photo.filename"
                    loading="lazy"
                    decoding="async"
                    referrerpolicy="no-referrer"
                    [attr.width]="photo.width"
                    [attr.height]="photo.height"
                  />
                </button>
                <p class="sp-caption sr-only">
                  {{ photo.author_username ?? t('splits.photos.unknownAuthor') }} ·
                  {{ formatDate(photo.posted_at) }}
                </p>
              </li>
            }
          </ul>
        }

    @if (current(); as photo) {
      <app-dialog
        [title]="photo.filename"
        [subtitle]="caption(photo)"
        size="xl"
        (closed)="selected.set(null)"
      >
        <figure class="sp-view">
          <img [src]="photo.url" [alt]="photo.filename" referrerpolicy="no-referrer" />
        </figure>
        <div dialogFooter class="sp-view__actions">
          <button type="button" class="btn btn--soft btn--sm" [disabled]="!hasPrevious()" (click)="step(-1)">
            {{ t('splits.photos.previous') }}
          </button>
          <a class="btn btn--soft btn--sm" [href]="photo.url" target="_blank" rel="noopener noreferrer">
            {{ t('splits.photos.openOriginal') }}
          </a>
          <button type="button" class="btn btn--soft btn--sm" [disabled]="!hasNext()" (click)="step(1)">
            {{ t('splits.photos.next') }}
          </button>
        </div>
      </app-dialog>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .sp-muted {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: var(--ui-text-sm);
    }
    .sp-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(4rem, 1fr));
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sp-thumb {
      display: block;
      width: 100%;
      aspect-ratio: 1;
      overflow: hidden;
      padding: 0;
      border: 0;
      border-radius: var(--radius-md);
      background: var(--color-surface-2);
      cursor: zoom-in;
    }
    .sp-thumb:hover img {
      opacity: 0.85;
    }
    .sp-thumb:focus-visible {
      outline: 2px solid var(--color-focus, var(--color-primary));
      outline-offset: 2px;
    }
    .sp-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .sp-caption {
      margin: 0.25rem 0 0;
      overflow: hidden;
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sp-view {
      display: flex;
      justify-content: center;
      margin: 0;
    }
    .sp-view img {
      max-width: 100%;
      max-height: 70vh;
      object-fit: contain;
      border-radius: var(--radius-md);
    }
    .sp-view__actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem;
      width: 100%;
    }
  `,
})
export class SplitPhotos {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  readonly splitId = input.required<number>();
  /** How many photos loaded (0 while loading or on failure), for the heading the parent draws. */
  readonly countChange = output<number>();

  protected readonly photos = signal<SplitPhoto[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly selected = signal<number | null>(null);

  protected readonly current = computed(() => {
    const index = this.selected();
    return index === null ? null : (this.photos()[index] ?? null);
  });
  protected readonly hasPrevious = computed(() => (this.selected() ?? 0) > 0);
  protected readonly hasNext = computed(
    () => (this.selected() ?? Number.MAX_SAFE_INTEGER) < this.photos().length - 1,
  );

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  constructor() {
    effect(() => {
      const splitId = this.splitId();
      untracked(() => void this.load(splitId));
    });
  }

  protected step(delta: number): void {
    const index = this.selected();
    if (index === null) return;
    const next = index + delta;
    if (next >= 0 && next < this.photos().length) this.selected.set(next);
  }

  protected caption(photo: SplitPhoto): string {
    const author = photo.author_username ?? this.t('splits.photos.unknownAuthor');
    return `${author} · ${this.formatDate(photo.posted_at)}`;
  }

  protected formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? iso
      : date.toLocaleString(this.translate.locale(), { dateStyle: 'medium', timeStyle: 'short' });
  }

  private async load(splitId: number): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    this.selected.set(null);
    try {
      const photos = await firstValueFrom(this.api.get<SplitPhoto[]>(`api/splits/${splitId}/photos`));
      if (splitId !== this.splitId()) return;
      this.photos.set(Array.isArray(photos) ? photos : []);
      this.countChange.emit(this.photos().length);
    } catch {
      if (splitId !== this.splitId()) return;
      this.photos.set([]);
      this.failed.set(true);
      this.countChange.emit(0);
    } finally {
      if (splitId === this.splitId()) this.loading.set(false);
    }
  }
}
