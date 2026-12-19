import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { type Observable, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { LogisticsView, OrganigramView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AdminOrganigram } from './admin-organigram';

function unit(
  id: number,
  name: string,
  position: number,
  members: LogisticsView['members'] = [],
): LogisticsView {
  return { id, name, description: null, icon: null, position, members };
}

function view(overrides: Partial<OrganigramView> = {}): OrganigramView {
  return {
    roles: [
      {
        role_id: 'gm',
        role_name: 'Guild Master',
        priority: 100,
        members: [{ user_id: 1, username: 'boss', display_name: 'BossAlbion', blocked: false }],
      },
      { role_id: 'officer', role_name: 'Officer', priority: 50, members: [] },
    ],
    logistics: [
      unit(11, 'Hideout Logistics', 0, [
        {
          user_id: 2,
          username: 'keeper',
          display_name: 'Keeper',
          active: true,
          blocked: false,
          is_lead: false,
          duty: null,
          role_id: 'officer',
          role_name: 'Officer',
        },
      ]),
      unit(12, 'Crafting Logistics', 1),
    ],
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

async function render(initial: OrganigramView) {
  stubDialogApi();
  let current = initial;
  const api = {
    get: vi.fn(() => of(current)),
    post: vi.fn((path: string, _body: unknown): Observable<unknown> => {
      if (path === 'api/admin/organigram/verify') {
        return of({ organigram: current, checked: 3, departed: ['Gone'] });
      }
      current = view({
        logistics: [...current.logistics, unit(13, 'Economy Logistics', current.logistics.length)],
      });
      return of(current);
    }),
    put: vi.fn((_path: string, body: { ids: number[] }) => {
      const byId = new Map(current.logistics.map((candidate) => [candidate.id, candidate]));
      current = view({
        logistics: body.ids.map((id, position) => ({ ...byId.get(id)!, position })),
      });
      return of(current);
    }),
    patch: vi.fn(() => of(current)),
    delete: vi.fn((_path: string) => {
      current = view({
        logistics: current.logistics.map((candidate) => ({ ...candidate, members: [] })),
      });
      return of(current);
    }),
  };
  const toasts = { success: vi.fn(), error: vi.fn() };
  await TestBed.configureTestingModule({
    imports: [AdminOrganigram],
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
  const fixture = TestBed.createComponent(AdminOrganigram);
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, api, toasts };
}

function button(el: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(el.querySelectorAll('button')).find(
    (candidate) => candidate.getAttribute('aria-label') === label,
  );
}

describe('AdminOrganigram', () => {
  it('shows the staff roles with their holders and the logistics units in order', async () => {
    const { el, api } = await render(view());
    expect(api.get).toHaveBeenCalledWith('api/admin/organigram');
    expect(el.textContent).toContain('Guild Master');
    expect(el.textContent).toContain('BossAlbion');
    expect(el.textContent).toContain('admin.organigram.roleEmpty');
    const names = Array.from(el.querySelectorAll('article h3')).map((h) => h.textContent?.trim());
    expect(names).toEqual(['Hideout Logistics', 'Crafting Logistics']);
    expect(el.textContent).toContain('Keeper');
    // The first unit cannot move up; the last cannot move down.
    expect(button(el, 'admin.organigram.moveUp {"name":"Hideout Logistics"}')?.disabled).toBe(true);
    expect(button(el, 'admin.organigram.moveDown {"name":"Crafting Logistics"}')?.disabled).toBe(
      true,
    );
  });

  it('moves a unit down by storing the swapped order', async () => {
    const { fixture, el, api, toasts } = await render(view());
    button(el, 'admin.organigram.moveDown {"name":"Hideout Logistics"}')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.put).toHaveBeenCalledWith('api/admin/organigram/logistics/order', { ids: [12, 11] });
    expect(toasts.success).toHaveBeenCalledWith('admin.organigram.reordered');
    const names = Array.from(el.querySelectorAll('article h3')).map((h) => h.textContent?.trim());
    expect(names).toEqual(['Crafting Logistics', 'Hideout Logistics']);
  });

  it('removes a member from a unit', async () => {
    const { fixture, el, api, toasts } = await render(view());
    button(
      el,
      'admin.organigram.removeMember {"name":"Keeper","unit":"Hideout Logistics"}',
    )?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.delete).toHaveBeenCalledWith('api/admin/organigram/logistics/11/members/2');
    expect(toasts.success).toHaveBeenCalledWith('admin.organigram.memberRemoved');
    expect(el.textContent).toContain('admin.organigram.noMembers');
  });

  it('creates a unit at the end through the dialog', async () => {
    const { fixture, el, api, toasts } = await render(view());
    Array.from(el.querySelectorAll('button'))
      .find((candidate) => candidate.textContent?.includes('admin.organigram.create'))
      ?.click();
    fixture.detectChanges();
    const input = document.querySelector<HTMLInputElement>('#organigram-unit-form input');
    expect(input).not.toBeNull();
    input?.dispatchEvent(new Event('input'));
    if (input) {
      input.value = 'Economy Logistics';
      input.dispatchEvent(new Event('input'));
    }
    document
      .querySelector<HTMLFormElement>('#organigram-unit-form')
      ?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    // The name suggests the coins icon until another one is picked.
    expect(api.post).toHaveBeenCalledWith('api/admin/organigram/logistics', {
      name: 'Economy Logistics',
      description: '',
      icon: 'coins',
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.organigram.created');
    const names = Array.from(el.querySelectorAll('article h3')).map((h) => h.textContent?.trim());
    expect(names).toEqual(['Hideout Logistics', 'Crafting Logistics', 'Economy Logistics']);
  });

  it('makes a member the lead of a unit, keeping their role', async () => {
    const { fixture, el, api, toasts } = await render(view());
    const lead = button(el, 'admin.organigram.toggleLead {"name":"Keeper"}');
    expect(lead?.getAttribute('aria-pressed')).toBe('false');
    lead?.click();
    await fixture.whenStable();
    expect(api.patch).toHaveBeenCalledWith('api/admin/organigram/logistics/11/members/2', {
      role_id: 'officer',
      is_lead: true,
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.organigram.leadSet');
  });

  it('saves what a member handles when the field is left', async () => {
    const { fixture, el, api, toasts } = await render(view());
    const input = el.querySelector<HTMLInputElement>(
      'input[aria-label="admin.organigram.dutyOf {\\"name\\":\\"Keeper\\"}"]',
    );
    expect(input).not.toBeNull();
    if (!input) return;
    // Unchanged: nothing is sent.
    input.dispatchEvent(new Event('change'));
    expect(api.patch).not.toHaveBeenCalled();
    input.value = '  Hideout energy ';
    input.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(api.patch).toHaveBeenCalledWith('api/admin/organigram/logistics/11/members/2', {
      role_id: 'officer',
      duty: 'Hideout energy',
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.organigram.dutySaved');
  });

  it('removes a stale staff role after a confirmation', async () => {
    const { fixture, el, api } = await render(view());
    button(el, 'admin.organigram.removeRole {"name":"BossAlbion","role":"Guild Master"}')?.click();
    fixture.detectChanges();
    expect(api.delete).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-remove-role"]')?.click();
    await fixture.whenStable();
    expect(api.delete).toHaveBeenCalledWith('api/users/1/roles/gm');
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('checks the organigram on Discord and names who left', async () => {
    const { fixture, el, api } = await render(view());
    el.querySelector<HTMLButtonElement>('[data-testid="verify"]')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledWith('api/admin/organigram/verify', {});
    const banner = el.querySelector('[data-testid="verify-result"]');
    expect(banner?.textContent).toContain('admin.organigram.verifyDeparted');
    expect(banner?.textContent).toContain('Gone');
  });
});
