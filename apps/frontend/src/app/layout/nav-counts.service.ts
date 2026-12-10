import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import type { PaginatedData } from '../core/models/api.models';
import { ApiService } from '../core/services/api.service';
import { AuthService } from '../core/services/auth.service';
import type { NavCountKey } from './nav';

/** Minimum time between two refreshes, so route changes do not hammer the API. */
const REFRESH_INTERVAL_MS = 60_000;

/**
 * "Needs action" counters shown as badges in the Guild menu, the guild tabs and the admin
 * sidebar: pending splits, requested withdrawals and open regear requests.
 *
 * Each count is fetched only when the session holds the permission that gates the queue
 * (the same queries the admin hub uses), and a failure simply hides the badge. The shell
 * calls {@link refresh} on navigation; refreshes are throttled and reset on tenant change.
 */
@Injectable({ providedIn: 'root' })
export class NavCounts {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  private readonly counts = signal<Partial<Record<NavCountKey, number>>>({});
  private lastTenantId: string | null = null;
  private lastRefresh = 0;
  private inFlight = false;

  /** Count for a key, or null when unknown / zero (no badge). */
  count(key: NavCountKey | undefined): number | null {
    if (!key) {
      return null;
    }
    const value = this.counts()[key];
    return value && value > 0 ? value : null;
  }

  /** Re-fetch the counters if the tenant changed or the last refresh is stale. */
  async refresh(force = false): Promise<void> {
    const profile = this.auth.profile();
    const tenantId = profile?.tenant_id ?? null;
    if (!tenantId) {
      this.counts.set({});
      this.lastTenantId = null;
      return;
    }
    const now = Date.now();
    const tenantChanged = tenantId !== this.lastTenantId;
    if (!force && !tenantChanged && now - this.lastRefresh < REFRESH_INTERVAL_MS) {
      return;
    }
    if (this.inFlight && !tenantChanged) {
      return;
    }
    if (tenantChanged) {
      this.counts.set({});
    }
    this.lastTenantId = tenantId;
    this.lastRefresh = now;
    this.inFlight = true;
    const features = profile?.features ?? [];
    const next: Partial<Record<NavCountKey, number>> = {};
    const total = (url: string, params: Record<string, string | number | boolean>) =>
      firstValueFrom(this.api.get<PaginatedData<unknown>>(url, params)).then(
        (res) => res?.total_items ?? 0,
      );
    const jobs: Promise<void>[] = [];
    if (features.includes('splits') && this.auth.hasPermission('splits.edit')) {
      jobs.push(
        total('api/splits', { status: 'pending', page: 1, limit: 1 })
          .then((value) => void (next.splits = value))
          .catch(() => undefined),
      );
    }
    if (this.auth.hasPermission('bank.withdraw.accept')) {
      jobs.push(
        total('api/bank/transactions', { global: true, status: 'requested', page: 1, limit: 1 })
          .then((value) => void (next.withdrawals = value))
          .catch(() => undefined),
      );
    }
    if (features.includes('regears') && this.auth.hasPermission('regear.adjudicate')) {
      jobs.push(
        total('api/regear/requests', { page: 1, limit: 1 })
          .then((value) => void (next.regears = value))
          .catch(() => undefined),
      );
    }
    try {
      await Promise.all(jobs);
      if (this.lastTenantId === tenantId) {
        this.counts.set(next);
      }
    } finally {
      this.inFlight = false;
    }
  }
}
