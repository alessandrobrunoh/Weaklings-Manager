import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { BattleRefreshStatus } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Battles } from './battles';

const IDLE_STATUS: BattleRefreshStatus = {
  available: true,
  running: false,
  current: null,
  last: null,
};

/** Some test DOMs lack `HTMLDialogElement.showModal`, which the shared dialog calls to open. */
function stubDialogApi(): void {
  if (typeof HTMLDialogElement === 'undefined') return;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    Object.defineProperty(this, 'open', { configurable: true, get: () => true });
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    Object.defineProperty(this, 'open', { configurable: true, get: () => false });
    this.dispatchEvent(new Event('close'));
  };
}

function render(queryParams: Record<string, string>, permissions: readonly string[] = []) {
  TestBed.resetTestingModule();
  stubDialogApi();
  const queryParamMap = convertToParamMap(queryParams);
  const api = {
    get: vi.fn((path: string, _params?: Record<string, unknown>) =>
      of(path === 'api/battles/refresh' ? IDLE_STATUS : { items: [], total_items: 0 }),
    ),
    post: vi.fn((_path: string) =>
      of<BattleRefreshStatus>({ ...IDLE_STATUS, outcome: 'cooldown', retry_after_seconds: 60 }),
    ),
  };
  const toasts = { error: vi.fn(), info: vi.fn(), success: vi.fn() };
  TestBed.configureTestingModule({
    imports: [Battles],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap }, queryParamMap: of(queryParamMap) },
      },
      { provide: ApiService, useValue: api },
      {
        provide: AuthService,
        useValue: { hasPermission: (permission: string) => permissions.includes(permission) },
      },
      { provide: ToastService, useValue: toasts },
      TranslateService,
    ],
  });
  TestBed.inject(TranslateService).use('en');
  const fixture = TestBed.createComponent(Battles);
  fixture.detectChanges();
  return { fixture, api, toasts };
}

async function settle(fixture: { detectChanges: () => void }): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  fixture.detectChanges();
}

describe('Battles list', () => {
  it('shows the guild scope by default with the summary band, filter bar and trends link', async () => {
    const { fixture } = render({});
    await settle(fixture);

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Grouped guild fights');
    expect(text).toContain('canonical guild fight');
    expect(fixture.nativeElement.querySelector('app-summary-band')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('app-filter-bar')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('a[href="/intel"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.kpi-card')).toBeNull();
    fixture.destroy();
  });

  it('asks the guild fights endpoint without a minimum player count', async () => {
    const { fixture, api } = render({});
    await settle(fixture);

    const call = api.get.mock.calls.find(([path]) => path === 'api/fights');
    expect(call).toBeDefined();
    expect(call?.[1]).not.toHaveProperty('min_players');
    fixture.destroy();
  });

  it('sends every guild filter from the URL and keeps the advanced row open while one is set', async () => {
    const { fixture, api } = render({
      from: '2026-12-01',
      to: '2026-12-07',
      min_players: '20',
      max_kills: '300',
      min_fame: 'abc',
      participant: 'Kay',
      guild: 'Rivals',
      event: 'no',
      review: 'true',
    });
    await settle(fixture);

    const call = api.get.mock.calls.find(([path]) => path === 'api/fights');
    expect(call?.[1]).toMatchObject({
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-07T23:59:59Z',
      min_players: 20,
      max_kills: 300,
      participant: 'Kay',
      guild: 'Rivals',
      has_event: false,
      needs_review: true,
    });
    // A bound that is not a whole number is ignored, not sent.
    expect(call?.[1]).not.toHaveProperty('min_fame');
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.fb__more--open')).not.toBeNull();
    expect(root.querySelector('#battles-filter-participant')).not.toBeNull();
    // Search-free: date range (1) + six advanced facets.
    expect(root.querySelector('.fb__toggle')?.textContent).toContain('7');
    fixture.destroy();
  });

  it('sends only the date and size bounds on the personal tab', async () => {
    const { fixture, api } = render({
      tab: 'me',
      from: '2026-12-01',
      min_kills: '5',
      participant: 'Kay',
      event: 'yes',
    });
    await settle(fixture);

    const call = api.get.mock.calls.find(([path]) => path === 'api/battles/me');
    expect(call?.[1]).toMatchObject({ from: '2026-12-01T00:00:00Z', min_kills: 5 });
    expect(call?.[1]).not.toHaveProperty('participant');
    expect(call?.[1]).not.toHaveProperty('has_event');
    expect((fixture.nativeElement as HTMLElement).querySelector('#battles-filter-participant')).toBeNull();
    fixture.destroy();
  });

  it('shows the personal scope when the tab is set in the URL', async () => {
    const { fixture } = render({ tab: 'me' });
    await settle(fixture);

    const translations = TestBed.inject(TranslateService);
    const expectedPersonalScope = [
      ['en', 'Your personal battles'],
      ['es', 'Tus batallas personales'],
      ['fr', 'Vos batailles personnelles'],
      ['it', 'Le tue battaglie personali'],
      ['uk', 'Ваші особисті битви'],
    ] as const;
    for (const [language, label] of expectedPersonalScope) {
      translations.use(language);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain(label);
      expect(fixture.nativeElement.textContent).toContain(translations.t('battles.scope.selectHint'));
    }
    fixture.destroy();
  });

  it('keeps a plain list reload for members who cannot ask for a sync', async () => {
    const { fixture, api } = render({});
    await settle(fixture);

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="battles-sync"]')).toBeNull();
    expect(root.querySelector('[data-testid="battles-force-sync"]')).toBeNull();
    expect(root.textContent).toContain('Refresh now');
    expect(api.get).not.toHaveBeenCalledWith('api/battles/refresh');
    fixture.destroy();
  });

  it('shows the sync button to fight editors and hides the forced sync from non-admins', async () => {
    const { fixture, api } = render({}, ['fights.edit']);
    await settle(fixture);

    const root = fixture.nativeElement as HTMLElement;
    const sync = root.querySelector<HTMLButtonElement>('[data-testid="battles-sync"]');
    expect(sync).not.toBeNull();
    expect(root.querySelector('[data-testid="battles-force-sync"]')).toBeNull();

    sync?.click();
    await settle(fixture);
    expect(api.post).toHaveBeenCalledWith('api/battles/refresh');
    fixture.destroy();
  });

  it('lets admins force a sync after confirming', async () => {
    const { fixture, api, toasts } = render({}, ['fights.edit', 'admin.settings.manage']);
    await settle(fixture);

    const root = fixture.nativeElement as HTMLElement;
    const force = root.querySelector<HTMLButtonElement>('[data-testid="battles-force-sync"]');
    expect(force).not.toBeNull();
    expect(root.querySelector('app-dialog')).toBeNull();

    force?.click();
    fixture.detectChanges();
    expect(root.querySelector('app-dialog')).not.toBeNull();
    expect(api.post).not.toHaveBeenCalled();

    root.querySelector<HTMLButtonElement>('[data-testid="battles-force-confirm"]')?.click();
    await settle(fixture);
    expect(api.post).toHaveBeenCalledWith('api/battles/refresh?force=true');
    expect(root.querySelector('app-dialog')).toBeNull();
    expect(toasts.info).toHaveBeenCalled();
    fixture.destroy();
  });
});
