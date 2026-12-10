import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import { PlatformHub } from './platform-hub';

describe('PlatformHub', () => {
  let fixture: ComponentFixture<PlatformHub>;
  let api: { get: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    api = {
      get: vi.fn((path: string) => {
        if (path === 'api/platform/tenants') {
          return of([{ id: '1' }, { id: '2' }]);
        }
        if (path === 'api/platform/admins') {
          return of([{ discord_id: '9' }]);
        }
        return of([]);
      }),
    };

    await TestBed.configureTestingModule({
      imports: [PlatformHub],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: api },
        { provide: TranslateService, useValue: { t: (key: string) => key } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PlatformHub);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('shows the platform counts as stat cards', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const group = compiled.querySelector('.pf-stats[role="group"]');
    expect(group?.getAttribute('aria-label')).toBe('platform.hub.summary');
    const stat = (id: string) => compiled.querySelector(`[data-stat="${id}"]`)?.textContent ?? '';
    expect(compiled.querySelectorAll('[data-stat]')).toHaveLength(4);
    expect(stat('tenants')).toContain('nav.platform.tenants');
    expect(stat('tenants')).toContain('2');
    // The stub tenants have no status, so none counts as active or suspended.
    expect(stat('active')).toContain('0');
    expect(stat('suspended')).toContain('0');
    expect(stat('admins')).toContain('nav.platform.admins');
    expect(stat('admins')).toContain('1');
  });

  it('groups the entries under Tenants, Access and Configuration', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const headings = Array.from(compiled.querySelectorAll('[data-hub-group] h2')).map((h) =>
      h.textContent?.trim(),
    );
    expect(headings).toEqual([
      'platform.hub.groupTenants',
      'platform.hub.groupAccess',
      'platform.hub.groupConfig',
    ]);
    expect(compiled.querySelectorAll('[data-hub-group] ul > li')).toHaveLength(4);
  });

  it('keeps the seasonal decorations panel outside the navigation groups', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const panel = compiled.querySelector('app-platform-christmas');
    expect(panel).toBeTruthy();
    expect(panel?.closest('[data-hub-group]')).toBeNull();
    expect(panel?.querySelector('h2')?.textContent).toContain('platform.christmas.title');
  });

  it('links each entry to its existing route, with a description', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('a[href="/platform/tenants"]')).toBeTruthy();
    expect(compiled.querySelector('a[href="/platform/admins"]')).toBeTruthy();
    expect(compiled.querySelector('a[href="/platform/ranks"]')).toBeTruthy();
    // Feature flags are per tenant, so their entry opens the tenant list.
    const tenantLinks = compiled.querySelectorAll('a[href="/platform/tenants"]');
    expect(tenantLinks).toHaveLength(2);
    expect(compiled.querySelector('a[href="/platform/ranks"]')?.textContent).toContain(
      'platform.hub.ranksHint',
    );
  });
});
