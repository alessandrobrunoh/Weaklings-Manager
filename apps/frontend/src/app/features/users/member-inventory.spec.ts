import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { MemberInventory } from './member-inventory';

function stubDialogApi(): void {
  if (typeof HTMLDialogElement === 'undefined') return;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

function item(overrides: Record<string, unknown>) {
  return {
    id: 1,
    user_id: 42,
    display_name: 'Brunoh',
    kind: 'item',
    title: 'Cape',
    description: null,
    item_identifier: null,
    quantity: 1,
    silver_amount: null,
    status: 'available',
    source: 'admin',
    note: null,
    season_id: null,
    created_at: '2026-12-01T10:00:00Z',
    requested_at: null,
    delivered_at: null,
    delivered_by_name: null,
    ...overrides,
  };
}

function buttonWithText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((button) => button.textContent?.includes(text));
}

describe('MemberInventory', () => {
  let fixture: ComponentFixture<MemberInventory>;
  let api: {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  let toasts: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    stubDialogApi();
    api = {
      // The backend lists requested items first.
      get: vi.fn(() =>
        of([
          item({
            id: 2,
            title: 'Mount',
            status: 'requested',
            requested_at: '2026-12-02T10:00:00Z',
          }),
          item({ id: 1, title: 'Cape' }),
          item({ id: 3, title: 'Old title', kind: 'title', status: 'delivered' }),
        ]),
      ),
      post: vi.fn(() => of([item({ id: 9, title: 'Bag' })])),
      patch: vi.fn((_url: string, body: { status?: string }) =>
        of(item({ id: 2, title: 'Mount', status: body.status ?? 'requested' })),
      ),
      delete: vi.fn(() => of(null)),
    };
    toasts = { success: vi.fn(), error: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [MemberInventory],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiService, useValue: api },
        { provide: ToastService, useValue: toasts },
        {
          provide: TranslateService,
          useValue: { t: (key: string) => key, language: () => 'en', locale: () => 'en-US' },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(MemberInventory);
    fixture.componentRef.setInput('userId', 42);
    fixture.componentRef.setInput('displayName', 'Brunoh');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => TestBed.resetTestingModule());

  it("loads only this member's items and keeps the requested ones first, hiding delivered ones", () => {
    expect(api.get).toHaveBeenCalledWith('api/progression/inventory/items', {
      user_id: 42,
      status: undefined,
    });
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Mount');
    expect(rows[1].textContent).toContain('Cape');
  });

  it('marks an item delivered', async () => {
    const compiled = fixture.nativeElement as HTMLElement;
    buttonWithText(
      compiled.querySelector('tbody tr') as HTMLElement,
      'admin.inventory.deliver',
    )?.click();
    await fixture.whenStable();
    expect(api.patch).toHaveBeenCalledWith('api/progression/inventory/items/2', {
      status: 'delivered',
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.inventory.delivered');
  });

  it('adds an item to this member without a member picker', async () => {
    const compiled = fixture.nativeElement as HTMLElement;
    buttonWithText(compiled, 'admin.inventory.add')?.click();
    fixture.detectChanges();
    const form = compiled.querySelector<HTMLFormElement>('#member-inventory-form');
    expect(form).not.toBeNull();
    expect(form?.querySelector('app-searchable-select')).toBeNull();
    const title = form?.querySelector<HTMLInputElement>('input[required]') as HTMLInputElement;
    title.value = 'Bag';
    title.dispatchEvent(new Event('input'));
    form?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(api.post).toHaveBeenCalledWith(
      'api/progression/inventory/items',
      expect.objectContaining({ title: 'Bag', kind: 'item', user_ids: [42] }),
    );
    expect(toasts.success).toHaveBeenCalledWith('admin.inventory.addedTo');
  });

  it('deletes an item after a danger confirmation', async () => {
    const component = fixture.componentInstance;
    component['onRowAction'](component['items']()[1], 'delete');
    fixture.detectChanges();
    const dialog = (fixture.nativeElement as HTMLElement).querySelector('app-dialog');
    expect(dialog?.textContent).toContain('admin.inventory.deleteBody');
    buttonWithText(dialog as HTMLElement, 'admin.inventory.deleteConfirm')?.click();
    await fixture.whenStable();
    expect(api.delete).toHaveBeenCalledWith('api/progression/inventory/items/1');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')).toHaveLength(1);
  });
});
