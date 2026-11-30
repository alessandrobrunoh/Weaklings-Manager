import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { UserBuffsView } from '../../../core/models/api.models';
import { ApiService } from '../../../core/services/api.service';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { BuffChips } from './buff-chips';
import { activeBuffChips } from './buff-format';

let nextHeadingId = 0;

/**
 * A member's live buffs and debuffs, loaded from `GET /api/progression/buffs/users/{id}`.
 *
 * Renders nothing while loading, on error (no permission, feature off) and when the member has no
 * active buff, so a profile can drop it in without an empty frame.
 */
@Component({
  selector: 'app-user-buff-chips',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BuffChips],
  template: `
    @if (chips().length > 0) {
      <section class="grid gap-1.5" [attr.aria-labelledby]="headingId">
        <h3 [id]="headingId" class="label">{{ t('buffs.title') }}</h3>
        <app-buff-chips [buffs]="chips()" [showExpiry]="true" [ariaLabel]="t('buffs.title')" />
      </section>
    }
  `,
})
export class UserBuffChips {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  readonly userId = input.required<number | string>();

  protected readonly headingId = `user-buffs-${++nextHeadingId}`;
  private readonly view = signal<UserBuffsView | null>(null);
  private request = 0;

  protected readonly chips = computed(() => activeBuffChips(this.view()?.buffs ?? []));

  constructor() {
    effect(() => {
      const id = Number(this.userId());
      void this.load(id);
    });
  }

  protected t(key: TranslationKey): string {
    return this.translate.t(key);
  }

  private async load(userId: number): Promise<void> {
    const request = ++this.request;
    this.view.set(null);
    if (!Number.isFinite(userId) || userId <= 0) {
      return;
    }
    try {
      const view = await firstValueFrom(
        this.api.get<UserBuffsView>(`api/progression/buffs/users/${userId}`),
      );
      if (request === this.request) {
        this.view.set(view);
      }
    } catch {
      // No permission or the feature is off: show nothing.
    }
  }
}
