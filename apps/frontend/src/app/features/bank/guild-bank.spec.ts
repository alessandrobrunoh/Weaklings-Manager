import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PaginatedData, TransactionStatus, TransactionView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { GuildBank } from './guild-bank';

function tx(
  id: number,
  userId: number,
  name: string,
  amount: number,
  status: TransactionStatus,
  extra: Partial<TransactionView> = {},
): TransactionView {
  return {
    id,
    from_user_id: null,
    from_label: 'Guild Bank',
    to_user_id: userId,
    to_username: name,
    to_label: name,
    to_guild_bank: false,
    amount,
    status,
    type: 'split_credit',
    split_id: id,
    created_at: '2026-12-01T10:00:00Z',
    requested_at: null,
    withdrawn_at: null,
    ...extra,
  };
}

function page(items: TransactionView[]): PaginatedData<TransactionView> {
  return { items, total_items: items.length, total_pages: 1, current_page: 1, limit: 1000 };
}

const recentPayout = new Date(Date.now() - 2 * 86_400_000).toISOString();

const rows: Record<string, TransactionView[]> = {
  requested: [
    tx(1, 7, 'Galvdon', 300_000, 'requested', { requested_at: '2026-12-08T21:14:00Z' }),
    tx(2, 7, 'Galvdon', 200_000, 'requested', { requested_at: '2026-12-08T21:14:00Z' }),
  ],
  pending: [tx(3, 7, 'Galvdon', 2_193_624, 'pending'), tx(4, 9, 'Kraviz', 8_410_220, 'pending')],
  rejected: [],
  withdrawn: [
    tx(5, 9, 'Kraviz', 1_000_000, 'withdrawn', {
      from_user_id: 3,
      from_label: 'Dyre',
      withdrawn_at: recentPayout,
    }),
  ],
};

function stubDialogApi(): void {
  if (typeof HTMLDialogElement === 'undefined') {
    return;
  }
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

describe('GuildBank', () => {
  let fixture: ComponentFixture<GuildBank>;
  let apiGet: ReturnType<typeof vi.fn>;
  let apiPost: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    stubDialogApi();
    apiGet = vi.fn((path: string, params?: Record<string, unknown>) => {
      if (path === 'api/bank/transactions') {
        return of(page(rows[String(params?.['status'])] ?? []));
      }
      return of(page([]));
    });
    apiPost = vi.fn().mockReturnValue(of([]));

    await TestBed.configureTestingModule({
      imports: [GuildBank],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        TranslateService,
        { provide: ApiService, useValue: { get: apiGet, post: apiPost } },
        {
          provide: AuthService,
          useValue: {
            profile: vi.fn().mockReturnValue({ tenant_kind: 'guild' }),
            hasPermission: vi.fn((key: string) => key === 'bank.withdraw.accept'),
          },
        },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
      ],
    }).compileComponents();

    TestBed.inject(TranslateService).use('en');
    fixture = TestBed.createComponent(GuildBank);
    fixture.detectChanges();
    await fixture.whenStable();
    // The load chains several awaited requests; let them all settle before asserting.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('reads the global ledger by status', () => {
    for (const status of ['requested', 'pending', 'rejected', 'withdrawn']) {
      expect(apiGet).toHaveBeenCalledWith(
        'api/bank/transactions',
        expect.objectContaining({ global: true, status }),
      );
    }
  });

  it('groups a member’s requests into one card and ranks who is owed the most', () => {
    const cards = fixture.nativeElement.querySelectorAll('.gb-request');
    expect(cards.length).toBe(1);
    expect(cards[0].textContent).toContain('Galvdon wants 500,000 silver');
    expect(cards[0].textContent).toContain('Has 2,193,624');

    const names = [...fixture.nativeElement.querySelectorAll('.gb-owed__name')].map((el) =>
      (el as HTMLElement).textContent?.trim(),
    );
    expect(names).toEqual(['Kraviz', 'Galvdon']);
    expect(fixture.nativeElement.querySelector('.gb-owed__meta')?.textContent).toContain('Last paid');

    const sent = fixture.nativeElement.querySelector('.gb-sent__row') as HTMLElement;
    expect(sent.textContent).toContain('Kraviz');
    expect(sent.textContent).toContain('by Dyre');
  });

  it('marks a request as sent after confirmation', async () => {
    const markSent = [...fixture.nativeElement.querySelectorAll('.gb-request button')].find((button) =>
      (button as HTMLElement).textContent?.includes('Mark as sent'),
    ) as HTMLButtonElement;
    markSent.click();
    fixture.detectChanges();

    const confirm = [...fixture.nativeElement.querySelectorAll('app-dialog button')].find((button) =>
      (button as HTMLElement).textContent?.includes('Mark as sent'),
    ) as HTMLButtonElement;
    confirm.click();
    await fixture.whenStable();

    expect(apiPost).toHaveBeenCalledWith('api/bank/transactions/withdraw/accept', {
      transaction_ids: [1, 2],
      guild_tenant_id: undefined,
    });
  });

  it('filters the owed list by name', () => {
    const input = fixture.nativeElement.querySelector('.gb-search input') as HTMLInputElement;
    input.value = 'krav';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const names = fixture.nativeElement.querySelectorAll('.gb-owed__name');
    expect(names.length).toBe(1);
    expect(names[0].textContent).toContain('Kraviz');
  });
});
