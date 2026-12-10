import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { NEVER, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AlbionAbilitiesService } from '../../shared/services/albion-abilities.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { CompBuildDetailPage } from './comp-build-detail';

// Loadout editing moved to the Build editor page (see build-editor.spec.ts); the detail page
// only reads the build.
interface PageInternals {
  loadFailed: () => boolean;
  notFound: () => boolean;
  load: (id: number, silent?: boolean) => Promise<void>;
}

function setup(api: Record<string, unknown>) {
  TestBed.configureTestingModule({
    imports: [CompBuildDetailPage],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: api },
      { provide: AuthService, useValue: { hasPermission: () => true, profile: () => ({ user_id: 1 }) } },
      { provide: ToastService, useValue: { error: vi.fn(), success: vi.fn() } },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { paramMap: convertToParamMap({ buildId: '1' }) }, paramMap: NEVER },
      },
      { provide: Router, useValue: { navigate: vi.fn() } },
      { provide: AlbionCatalogService, useValue: { load: () => Promise.resolve([]) } },
      { provide: AlbionAbilitiesService, useValue: { load: () => Promise.resolve({}) } },
      TranslateService,
    ],
  });
  const fixture = TestBed.createComponent(CompBuildDetailPage);
  return { fixture, page: fixture.componentInstance as unknown as PageInternals };
}

describe('CompBuildDetailPage loading', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('tells a missing build apart from a failed request', async () => {
    const missing = setup({
      get: vi.fn().mockReturnValue(throwError(() => new ApiError(404, 'not found'))),
    });
    await missing.page.load(1);
    expect(missing.page.notFound()).toBe(true);
    expect(missing.page.loadFailed()).toBe(false);

    TestBed.resetTestingModule();
    const failed = setup({
      get: vi.fn().mockReturnValue(throwError(() => new ApiError(500, 'server'))),
    });
    await failed.page.load(1);
    expect(failed.page.notFound()).toBe(false);
    expect(failed.page.loadFailed()).toBe(true);
  });
});
