import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../core/services/auth.service';
import { NotificationService } from '../../core/services/notification.service';
import { ThemeService } from '../../core/services/theme.service';
import { TranslateService } from '../../core/services/translate.service';
import { ProfileMenu } from './profile-menu';

describe('ProfileMenu', () => {
  let fixture: ComponentFixture<ProfileMenu>;
  let notifications: { reset: ReturnType<typeof vi.fn> };
  let auth: {
    myTenants: ReturnType<typeof vi.fn>;
    switchTenant: ReturnType<typeof vi.fn>;
    logout: ReturnType<typeof vi.fn>;
    profile: ReturnType<typeof signal>;
  };

  beforeEach(async () => {
    auth = {
      myTenants: vi.fn().mockResolvedValue([
        { id: '111', name: 'Weaklings', slug: 'w', icon_hash: null },
        { id: '222', name: 'Alts', slug: 'a', icon_hash: null },
      ]),
      switchTenant: vi.fn().mockResolvedValue({}),
      logout: vi.fn().mockResolvedValue(undefined),
      profile: signal({ id: '1', username: 'Tester', tenant_id: '111', is_platform_admin: false }),
    };
    notifications = { reset: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [ProfileMenu],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: AuthService, useValue: auth },
        { provide: NotificationService, useValue: notifications },
        { provide: ThemeService, useValue: { isDark: () => true, toggle: vi.fn() } },
        {
          provide: TranslateService,
          useValue: {
            t: (key: string) => key,
            language: () => 'en',
            use: vi.fn(),
            supportedLanguages: ['en', 'it'],
            languageLabels: { en: 'English', it: 'Italiano' },
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ProfileMenu);
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    await fixture.whenStable();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('button.profile-pill') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('lists the servers and switches tenant on click', async () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const options = compiled.querySelectorAll<HTMLButtonElement>('button.tenant-option');
    expect(options.length).toBe(2);
    expect(options[0].getAttribute('aria-checked')).toBe('true');
    options[1].click();
    await fixture.whenStable();
    expect(auth.switchTenant).toHaveBeenCalledWith('222');
    expect(notifications.reset).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith('/dashboard');
  });

  it('does not switch to the tenant that is already active', async () => {
    const options = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
      'button.tenant-option',
    );
    options[0].click();
    await fixture.whenStable();
    expect(auth.switchTenant).not.toHaveBeenCalled();
  });

  it('offers Add server and hides the platform console for non platform admins', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('a.profile-menu__add')?.getAttribute('href')).toBe('/add-server');
    expect(compiled.querySelector('a[href="/platform"]')).toBeNull();
  });

  it('links the profile pages from layout/nav.ts', () => {
    const hrefs = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLAnchorElement>('a.menu-item'),
    ).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/profile');
    expect(hrefs).toContain('/profile/weapons');
    expect(hrefs).toContain('/settings');
  });

  it('links the inventory only in guilds with the progression module', async () => {
    const hrefs = () =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLAnchorElement>('a.menu-item'),
      ).map((a) => a.getAttribute('href'));
    expect(hrefs()).not.toContain('/inventory');

    auth.profile.set({
      id: '1',
      username: 'Tester',
      tenant_id: '111',
      tenant_kind: 'guild',
      features: ['progression'],
      is_platform_admin: false,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(hrefs()).toContain('/inventory');

    auth.profile.set({
      id: '1',
      username: 'Tester',
      tenant_id: '111',
      tenant_kind: 'alliance',
      features: ['progression'],
      is_platform_admin: false,
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(hrefs()).not.toContain('/inventory');
  });
});
