import { Injectable, inject } from '@angular/core';

import { AuthService } from '../core/services/auth.service';
import { ADMIN_ACCESS_PERMISSIONS, filterNavSections, type NavSection } from './nav';

/**
 * Applies the session's permissions, platform role, enabled modules and tenant kind to a
 * nav data set. Reads `AuthService` signals, so it is safe (and reactive) inside `computed()`.
 */
@Injectable({ providedIn: 'root' })
export class NavAccess {
  private readonly auth = inject(AuthService);

  visible(sections: readonly NavSection[]): NavSection[] {
    const profile = this.auth.profile();
    return filterNavSections(
      sections,
      (permission) => this.auth.hasPermission(permission),
      profile?.is_platform_admin === true,
      (key) => profile?.features?.includes(key) === true,
      profile?.tenant_kind,
    );
  }

  /** Any admin-console permission: shows the Admin pill and gives /users the admin sidebar. */
  canUseAdminNav(): boolean {
    return ADMIN_ACCESS_PERMISSIONS.some((permission) => this.auth.hasPermission(permission));
  }
}
