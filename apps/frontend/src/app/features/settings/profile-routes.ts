import { inject } from '@angular/core';
import { type CanActivateFn, Router, type UrlTree } from '@angular/router';

/** URLs of the member's own area, linked from the profile menu and the profile tabs. */
export const PROFILE_URL = '/profile';
export const WHAT_I_PLAY_URL = '/profile/weapons';
export const SETTINGS_URL = '/settings';
export const INVENTORY_URL = '/inventory';

/**
 * Where an old `/profile?tab=…` link lands now that the profile is three pages. Ledgers and
 * battles are sections of the profile, reached by fragment. Unknown or missing tabs stay put.
 */
export function profileTabTarget(router: Router, tab: string | null): UrlTree | null {
  switch (tab) {
    case 'weapons':
      return router.parseUrl(WHAT_I_PLAY_URL);
    case 'settings':
    case 'preferences':
      return router.parseUrl(SETTINGS_URL);
    case 'ledgers':
      return router.createUrlTree([PROFILE_URL], { fragment: 'ledgers' });
    case 'battles':
      return router.createUrlTree([PROFILE_URL], { fragment: 'battles' });
    case 'overview':
      return router.parseUrl(PROFILE_URL);
    default:
      return null;
  }
}

/** Keeps `/profile?tab=weapons` (the event sign-up deep link) and the other old tabs working. */
export const profileTabRedirect: CanActivateFn = (route) => {
  const router = inject(Router);
  return profileTabTarget(router, route.queryParamMap.get('tab')) ?? true;
};
