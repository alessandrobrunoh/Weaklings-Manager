import { provideZonelessChangeDetection, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CreateSplitRequest } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { SplitCreatePage } from './split-create';

const islands = [
  { id: 1, name: 'HQ', city: 'lymhurst', kind: 'city', tabs: [{ id: 2, name: 'Loot', sort_order: 0 }] },
  { id: 3, name: 'Den', city: null, kind: 'hideout', zone: 'Deepwood', tabs: [{ id: 4, name: 'Chest', sort_order: 0, occupied: true }] },
];

const summary = {
  pending_count: 0,
  completed_count: 0,
  total_net_distributed: 0,
  total_estimated_volume: 0,
  total_participants: 0,
  default_split_fee: '15',
  default_market_tax: '6',
  city_split_fee: '10',
  hideout_split_fee: '5',
};

/** What the server would answer: the caller (123) has Caller's Cut +1%, net 1,000,000. */
function previewFor(body: CreateSplitRequest) {
  const net = 1_000_000;
  const effective = body.participants.map((p) => (p.user_id === 123 ? p.weight * 1.01 : p.weight));
  const total = effective.reduce((sum, weight) => sum + weight, 0);
  const base = body.participants.reduce((sum, p) => sum + p.weight, 0);
  return {
    fee: '15',
    market_tax: '6',
    net_value: String(net),
    fees_editable: false,
    participants: body.participants.map((p, index) => {
      const share = Math.round((net * effective[index]) / total * 100) / 100;
      return {
        user_id: p.user_id,
        weight: String(p.weight),
        effective_weight: String(effective[index]),
        buffs: p.user_id === 123 ? [{ name: "Caller's Cut", percent: '1', source: 'rule' }] : [],
        share_amount: String(share),
        buff_delta: String(Math.round((share - (net * p.weight) / base) * 100) / 100),
      };
    }),
  };
}

type Page = {
  participants: {
    set: (value: Array<{ raw_name: string; user_id: number; username: string; weight: number }>) => void;
    (): Array<{ user_id: number }>;
  };
  onSubmit: (event: SubmitEvent) => Promise<void>;
};

async function render(permissions: readonly string[]): Promise<{
  fixture: ComponentFixture<SplitCreatePage>;
  api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
  navigate: ReturnType<typeof vi.fn>;
}> {
  const granted = new Set(permissions);
  const api = {
    get: vi.fn((url: string) => {
      if (url.includes('summary')) return of(summary);
      if (url.includes('islands')) return of(islands);
      return of({ items: [], total_items: 0, total_pages: 0, current_page: 1, limit: 50 });
    }),
    post: vi.fn((url: string, body: CreateSplitRequest) => {
      if (url === 'api/splits/preview') return of(previewFor(body));
      if (url === 'api/splits') return of({ id: 42 });
      return of({});
    }),
  };
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [SplitCreatePage],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: ApiService, useValue: api },
      {
        provide: AuthService,
        useValue: {
          profile: signal({ user_id: 123, username: 'Galvdon', tenant_kind: 'guild' }),
          hasPermission: (key: string) => granted.has(key),
        },
      },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } },
      TranslateService,
    ],
  }).compileComponents();
  TestBed.inject(TranslateService).use('en');
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true) as unknown as ReturnType<
    typeof vi.fn
  >;
  const fixture = TestBed.createComponent(SplitCreatePage);
  await settle(fixture);
  return { fixture, api, navigate };
}

async function settle(fixture: ComponentFixture<SplitCreatePage>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

/** Lets the debounced preview fire and answer. */
async function afterPreview(fixture: ComponentFixture<SplitCreatePage>): Promise<void> {
  await settle(fixture);
  await new Promise((resolve) => setTimeout(resolve, 450));
  await settle(fixture);
}

function type(fixture: ComponentFixture<SplitCreatePage>, selector: string, value: string): void {
  const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const submit = { preventDefault: () => undefined } as unknown as SubmitEvent;

describe('SplitCreatePage', () => {
  let current: ComponentFixture<SplitCreatePage> | null = null;
  afterEach(() => {
    current?.destroy();
    current = null;
  });

  it('lays out four numbered steps beside the summary, with custom controls only', async () => {
    const { fixture } = await render(['splits.create']);
    current = fixture;
    const root = fixture.nativeElement as HTMLElement;
    const steps = Array.from(root.querySelectorAll('.sc-step__title')).map((step) => step.textContent?.trim());
    expect(steps).toHaveLength(4);
    expect(root.querySelector('aside .btn--primary')?.textContent).toContain('Create split');
    expect(root.querySelector('select, input[type="checkbox"], input[type="radio"], input[type="file"], input[type="date"]')).toBeNull();
    // The signed-in member is on the roster from the start.
    expect((fixture.componentInstance as unknown as Page).participants().map((p) => p.user_id)).toEqual([123]);
  });

  it('shows the guild fees read-only and never sends them without splits.fees.edit', async () => {
    const { fixture, api, navigate } = await render(['splits.create']);
    current = fixture;
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('input#split-fee')).toBeNull();
    expect(root.querySelector('input#split-market-tax')).toBeNull();
    expect(root.querySelector('#split-fee')?.textContent).toContain('15%');
    expect(root.querySelector('#split-market-tax')?.textContent).toContain('6%');
    expect(root.textContent).toContain('guild settings');

    // A city tab takes the city fee, as the server will.
    (Array.from(root.querySelectorAll('.sc-card')).find((card) => card.textContent?.includes('HQ')) as HTMLButtonElement).click();
    await settle(fixture);
    (Array.from(root.querySelectorAll('#split-tab .sc-card')).find((card) => card.textContent?.includes('Loot')) as HTMLButtonElement).click();
    await settle(fixture);
    expect(root.querySelector('#split-fee')?.textContent).toContain('10%');

    type(fixture, '#split-title', 'Castle loot');
    type(fixture, '#split-estimated', '2000000');
    await settle(fixture);
    await (fixture.componentInstance as unknown as Page).onSubmit(submit);

    const call = api.post.mock.calls.find(([url]) => url === 'api/splits');
    expect(call).toBeDefined();
    const body = call![1] as CreateSplitRequest;
    expect('fee' in body).toBe(false);
    expect('market_tax' in body).toBe(false);
    expect(body).toEqual(
      expect.objectContaining({
        note: 'Castle loot',
        estimated_market_value: 2_000_000,
        island_tab_id: 2,
        participants: [{ user_id: 123, weight: 100 }],
      }),
    );
    expect(navigate).toHaveBeenCalledWith(['/splits', 42]);
  });

  it('lets a member with splits.fees.edit type the fees and sends them', async () => {
    const { fixture, api } = await render(['splits.create', 'splits.fees.edit']);
    current = fixture;
    const root = fixture.nativeElement as HTMLElement;
    const fee = root.querySelector('input#split-fee') as HTMLInputElement;
    expect(fee).toBeTruthy();
    expect(fee.value).toBe('15');
    type(fixture, '#split-fee', '12,5');
    type(fixture, '#split-market-tax', '4');
    type(fixture, '#split-title', 'Gank loot');
    await settle(fixture);
    await (fixture.componentInstance as unknown as Page).onSubmit(submit);
    expect(api.post).toHaveBeenCalledWith('api/splits', expect.objectContaining({ fee: 12.5, market_tax: 4 }));
  });

  it('flags an invalid typed fee in the error summary instead of posting', async () => {
    const { fixture, api } = await render(['splits.create', 'splits.fees.edit']);
    current = fixture;
    type(fixture, '#split-fee', '150');
    await settle(fixture);
    await (fixture.componentInstance as unknown as Page).onSubmit(submit);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const summaryText = root.querySelector('#split-error-summary')?.textContent ?? '';
    expect(summaryText).toContain('Fee must be between 0 and 100%.');
    expect(summaryText).toContain('This field is required.');
    expect((root.querySelector('#split-fee') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');
    expect(api.post.mock.calls.some(([url]) => url === 'api/splits')).toBe(false);
  });

  it('shows the server preview: exact shares, effective percentage and buff chips', async () => {
    const { fixture, api } = await render(['splits.create']);
    current = fixture;
    (fixture.componentInstance as unknown as Page).participants.set([
      { raw_name: 'Galvdon', user_id: 123, username: 'Galvdon', weight: 100 },
      { raw_name: 'Bob', user_id: 200, username: 'Bob', weight: 100 },
    ]);
    type(fixture, '#split-title', 'Named after the fact');
    await afterPreview(fixture);

    const call = api.post.mock.calls.find(([url]) => url === 'api/splits/preview');
    expect(call).toBeDefined();
    const body = call![1] as CreateSplitRequest;
    expect(body.note).toBeUndefined();
    expect('fee' in body).toBe(false);

    const rows = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.sc-person'));
    const caller = rows.find((row) => row.textContent?.includes('Galvdon')) as HTMLElement;
    const bob = rows.find((row) => row.textContent?.includes('Bob')) as HTMLElement;
    expect(caller.textContent).toContain("Caller's Cut");
    expect(caller.textContent).toContain('+1%');
    expect(caller.textContent).toContain('502,488');
    expect(caller.textContent).toContain('50.25%');
    expect(caller.textContent).toContain('+2,488');
    expect(bob.textContent).toContain('497,512');
    expect(bob.textContent).toContain('−2,488');
    expect((fixture.nativeElement as HTMLElement).querySelector('.sc-flow__net-value')?.textContent).toContain('1,000,000');
  });

  it('falls back to a local split without buffs while there is no preview', async () => {
    const { fixture, api } = await render(['splits.create']);
    current = fixture;
    api.post.mockImplementation(() => throwError(() => new Error('preview down')));
    (fixture.componentInstance as unknown as Page).participants.set([
      { raw_name: 'A', user_id: 1, username: 'A', weight: 100 },
      { raw_name: 'B', user_id: 2, username: 'B', weight: 100 },
      { raw_name: 'C', user_id: 3, username: 'C', weight: 100 },
    ]);
    // 100 silver after a 15% fee and 6% market tax: 100 × 0.94 × 0.85 = 79.90, shown in whole silver.
    type(fixture, '#split-estimated', '100');
    await settle(fixture);
    const shares = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.sc-person__share')).map(
      (share) => share.textContent?.trim(),
    );
    expect(shares).toEqual(['27', '27', '27']);
  });
});
