import { effect, signal, untracked } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';

import type { IntelPeriodQuery } from '../../core/services/intel.service';

/**
 * One Intel response that follows the shared period: it reloads whenever `query` changes and
 * ignores any response that is not for the latest request, so switching the period quickly can
 * never show stale numbers. Must be created in an injection context (a component field).
 *
 * @example
 * ```ts
 * protected readonly res = new IntelResource((q) => this.intel.fights(q), this.period.query);
 * ```
 */
export class IntelResource<T, Q extends IntelPeriodQuery = IntelPeriodQuery> {
  readonly data = signal<T | null>(null);
  readonly loading = signal(true);
  readonly failed = signal(false);
  private requestId = 0;

  /** `query` may carry more than the period (a member, say); any change reloads. */
  constructor(
    private readonly fetch: (query: Q) => Observable<T>,
    private readonly query: () => Q,
  ) {
    effect(() => {
      const current = this.query();
      untracked(() => void this.load(current));
    });
  }

  reload(): void {
    void this.load(this.query());
  }

  private async load(query: Q): Promise<void> {
    const id = ++this.requestId;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const value = await firstValueFrom(this.fetch(query));
      if (id === this.requestId) {
        this.data.set(value);
      }
    } catch {
      if (id === this.requestId) {
        this.failed.set(true);
        this.data.set(null);
      }
    } finally {
      if (id === this.requestId) {
        this.loading.set(false);
      }
    }
  }
}
