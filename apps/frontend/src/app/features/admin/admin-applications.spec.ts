import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type {
  DiscordRoleView,
  GuildSettingsView,
  PermissionMatrix,
  RolePermissionsView,
} from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AdminApplications } from './admin-applications';

const discordRoles: DiscordRoleView[] = [
  { id: 'role-staff', name: 'Staff', position: 2, managed: false },
  { id: 'role-member', name: 'Member', position: 1, managed: false },
];

const settings = {
  discord_applications_manage_role_id: 'role-staff',
  discord_applications_open: true,
} as GuildSettingsView;

function siteRole(discordRoleId: string | null, permissions: string[]): RolePermissionsView {
  return {
    role_id: `site-${discordRoleId ?? 'none'}`,
    role_name: 'Officer',
    priority: 10,
    discord_role_id: discordRoleId,
    is_default: false,
    is_staff: true,
    grants_staff: false,
    permissions,
  };
}

async function render(matrix: PermissionMatrix | 'forbidden') {
  const api = {
    get: vi.fn((path: string) => {
      if (path === 'api/admin/settings') return of(settings);
      if (path === 'api/admin/discord/roles') return of(discordRoles);
      if (path === 'api/admin/discord/channels') return of([]);
      if (path === 'api/admin/permissions') {
        return matrix === 'forbidden' ? throwError(() => new Error('403')) : of(matrix);
      }
      return of(null);
    }),
    put: vi.fn(),
  };
  await TestBed.configureTestingModule({
    imports: [AdminApplications],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: ApiService, useValue: api },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: AuthService, useValue: { hasPermission: () => true } },
      { provide: TranslateService, useValue: { t: (key: string) => key } },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(AdminApplications);
  await fixture.whenStable();
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const matrixOf = (roles: RolePermissionsView[]): PermissionMatrix => ({
  roles,
  available_permissions: [],
  permission_catalog: [],
});

describe('AdminApplications manager role warning', () => {
  it('warns when the manager role is not linked to a site role with applications.manage', async () => {
    const el = await render(
      matrixOf([siteRole('role-staff', ['events.view']), siteRole(null, ['applications.manage'])]),
    );
    expect(el.querySelector('[data-testid="manage-role-unlinked"]')?.textContent).toContain(
      'admin.applications.manageRoleUnlinked',
    );
  });

  it('stays quiet when a site role on that Discord role grants applications.manage', async () => {
    const el = await render(matrixOf([siteRole('role-staff', ['applications.manage'])]));
    expect(el.querySelector('[data-testid="manage-role-unlinked"]')).toBeNull();
  });

  it('stays quiet when the reader cannot see the permission matrix', async () => {
    const el = await render('forbidden');
    expect(el.querySelector('[data-testid="manage-role-unlinked"]')).toBeNull();
  });
});
