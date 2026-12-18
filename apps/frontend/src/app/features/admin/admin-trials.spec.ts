import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AdminTrials, type TrialView } from './admin-trials';

function trial(overrides: Partial<TrialView> = {}): TrialView {
  return {
    id: 7,
    discord_id: '123456789012345678',
    user_id: 3,
    username: 'Rookie',
    ingame_name: 'RookieAlbion',
    started_at: '2026-12-01T10:00:00Z',
    ends_at: '2026-12-15T10:00:00Z',
    status: 'active',
    overdue: true,
    stats: {
      events_total: 4,
      events_attended: 3,
      attendance_rate: 75,
      fights: 12,
      kills: 9,
      deaths: 2,
      kill_fame: 1_250_000,
      death_fame: 300_000,
      avg_item_power: 1320.4,
      last_fight_at: '2026-12-14T20:00:00Z',
      character: 'RookieAlbion',
    },
    ...overrides,
  };
}

/** jsdom has no `<dialog>` modal API. */
function stubDialogApi(): void {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

async function render(rows: TrialView[]) {
  stubDialogApi();
  const api = {
    get: vi.fn(() => of(rows)),
    post: vi.fn((path: string, _body: unknown) => {
      const base = rows[0];
      if (path.endsWith('/extend')) {
        return of({ trial: { ...base, ends_at: '2026-12-22T10:00:00Z', overdue: false }, roles_updated: false });
      }
      const status = path.endsWith('/keep') ? 'converted' : 'removed';
      return of({ trial: { ...base, status, ended_at: '2026-12-17T10:00:00Z' }, roles_updated: true });
    }),
  };
  const toasts = { success: vi.fn(), error: vi.fn() };
  await TestBed.configureTestingModule({
    imports: [AdminTrials],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: ApiService, useValue: api },
      { provide: ToastService, useValue: toasts },
      {
        provide: TranslateService,
        useValue: {
          t: (key: string, params?: Record<string, unknown>) =>
            params ? `${key} ${JSON.stringify(params)}` : key,
          locale: () => 'en',
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(AdminTrials);
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, api, toasts };
}

describe('AdminTrials', () => {
  it('lists active trials with the record and flags an overdue one', async () => {
    const { el, api } = await render([trial()]);
    expect(api.get).toHaveBeenCalledWith('api/trials', { status: 'active' });
    const card = el.querySelector('[data-trial="7"]');
    expect(card?.classList).toContain('trial--overdue');
    expect(card?.textContent).toContain('Rookie');
    expect(card?.textContent).toContain('3 / 4');
    expect(card?.textContent).toContain('75%');
    expect(card?.textContent).toContain('1,250,000');
    expect(card?.textContent).toContain('admin.trials.statusOverdue');
  });

  it('keeps a member and drops the card from the active list', async () => {
    const { fixture, el, api, toasts } = await render([trial()]);
    const keep = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('admin.trials.keep'),
    );
    keep?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledWith('api/trials/7/keep', {});
    expect(toasts.success).toHaveBeenCalled();
    expect(el.querySelector('[data-trial="7"]')).toBeNull();
  });

  it('asks before not keeping a member', async () => {
    const { fixture, el, api } = await render([trial()]);
    const remove = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('admin.trials.remove'),
    );
    remove?.click();
    fixture.detectChanges();
    expect(api.post).not.toHaveBeenCalled();
    const confirm = document.querySelector<HTMLButtonElement>('[data-testid="confirm-remove"]');
    expect(confirm).not.toBeNull();
    confirm?.click();
    await fixture.whenStable();
    expect(api.post).toHaveBeenCalledWith('api/trials/7/remove', {});
  });

  it('shows no actions on a decided trial', async () => {
    const { el } = await render([trial({ status: 'converted', overdue: false, ended_at: '2026-12-16T10:00:00Z' })]);
    expect(el.textContent).toContain('admin.trials.statusKept');
    const keep = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('admin.trials.keep'),
    );
    expect(keep).toBeUndefined();
  });

  it('shows the empty state when nobody is on trial', async () => {
    const { el } = await render([]);
    expect(el.textContent).toContain('admin.trials.emptyActive');
  });
});
