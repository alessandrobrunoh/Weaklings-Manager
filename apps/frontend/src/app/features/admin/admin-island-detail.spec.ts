import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SplitIsland } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Select } from '../../shared/components/select/select';
import { AdminIslandDetail } from './admin-island-detail';

/** Picks a value in the `app-select` marked `data-field`, through its output. */
function pick(fixture: ComponentFixture<AdminIslandDetail>, field: string, value: string): void {
  const select = fixture.debugElement.query(By.css(`app-select[data-field="${field}"]`)).componentInstance as Select;
  select.valueChange.emit(value);
}

const mockIsland: SplitIsland = {
  id: 42,
  name: 'Guild Island Prime',
  city: 'lymhurst',
  tabs: [
    { id: 101, name: 'Loot Chest 1', sort_order: 0 },
    { id: 102, name: 'Silver Stash', sort_order: 1 },
  ],
};

function stubDialogApi(): void {
  if (typeof HTMLDialogElement === 'undefined') {
    return;
  }
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    Object.defineProperty(this, 'open', { configurable: true, get: () => true });
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    Object.defineProperty(this, 'open', { configurable: true, get: () => false });
    this.dispatchEvent(new Event('close'));
  };
}

async function configureDetail(
  island: SplitIsland,
  tenantKind: 'guild' | 'alliance' = 'guild',
): Promise<{
  fixture: ComponentFixture<AdminIslandDetail>;
  api: {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  toasts: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  router: Router;
}> {
  stubDialogApi();

  const api = {
    get: vi.fn().mockReturnValue(of([island])),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  };

  const toasts = {
    success: vi.fn(),
    error: vi.fn(),
  };

  await TestBed.configureTestingModule({
    imports: [AdminIslandDetail],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: ApiService, useValue: api },
      { provide: ToastService, useValue: toasts },
      {
        provide: TranslateService,
        useValue: {
          t: (key: string) => key,
        },
      },
      {
        provide: AuthService,
        useValue: { profile: () => ({ tenant_kind: tenantKind }) },
      },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(convertToParamMap({ islandId: String(island.id) })),
          snapshot: {
            paramMap: convertToParamMap({ islandId: String(island.id) }),
          },
        },
      },
    ],
  }).compileComponents();

  const router = TestBed.inject(Router);
  vi.spyOn(router, 'navigate').mockResolvedValue(true);

  const fixture = TestBed.createComponent(AdminIslandDetail);
  await fixture.whenStable();
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, api, toasts, router };
}

describe('AdminIslandDetail', () => {
  let fixture: ComponentFixture<AdminIslandDetail>;
  let api: {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  let toasts: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  let router: Router;

  beforeEach(async () => {
    ({ fixture, api, toasts, router } = await configureDetail(mockIsland, 'guild'));
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('loads and displays the island details', () => {
    expect(api.get).toHaveBeenCalledWith('api/splits/islands');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Guild Island Prime');
    expect(compiled.textContent).toContain('Loot Chest 1');
    expect(compiled.textContent).toContain('Silver Stash');
    expect(compiled.querySelector('app-entity-header h1')?.textContent).toContain('Guild Island Prime');
    expect(compiled.querySelector('app-summary-band')).not.toBeNull();
    expect(compiled.querySelector('#island-manage-title')?.textContent).toContain('admin.islands.detail.manage');
    expect(compiled.textContent).toContain('admin.islands.detail.manageOwn');
  });

  it('marks required island and tab names without marking sort order', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    const overview = compiled.querySelector('form') as HTMLFormElement;
    const name = overview.querySelector('input[type="text"]') as HTMLInputElement;
    expect(overview.textContent).toContain('validation.requiredLegend');
    expect(name.required).toBe(true);
    expect(name.labels?.[0]?.querySelector('[aria-hidden="true"]')?.textContent).toBe('*');
    name.value = '';
    expect(overview.checkValidity()).toBe(false);

    fixture.componentInstance['openEditTab'](mockIsland.tabs[0]);
    fixture.detectChanges();
    const edit = compiled.querySelector('#edit-tab-form') as HTMLFormElement;
    expect(edit.textContent).toContain('validation.requiredLegend');
    expect(edit.querySelectorAll('input[required]')).toHaveLength(1);
    expect(edit.querySelector('input[type="number"]')?.hasAttribute('required')).toBe(false);
    expect(edit.querySelectorAll('label [aria-hidden="true"]')).toHaveLength(1);
  });

  it('saves island name and city changes via PATCH', async () => {
    const updatedIsland: SplitIsland = {
      ...mockIsland,
      name: 'Renamed Island',
      city: 'caerleon',
    };
    api.patch.mockReturnValue(of(updatedIsland));

    const nameInput = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement;
    nameInput.value = 'Renamed Island';
    nameInput.dispatchEvent(new Event('input'));

    // The first picker is the location kind; the second one picks the city.
    pick(fixture, 'city', 'caerleon');

    fixture.detectChanges();
    await fixture.whenStable();

    await fixture.componentInstance['onSaveIsland'](new SubmitEvent('submit'));

    expect(api.patch).toHaveBeenCalledWith('api/splits/islands/42', {
      name: 'Renamed Island',
      kind: 'city',
      city: 'caerleon',
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.islands.updated');
  });

  it('turns the location into a hideout with a zone', async () => {
    api.patch.mockReturnValue(of({ ...mockIsland, kind: 'hideout', city: null, zone: 'Bleachskull' }));

    pick(fixture, 'kind', 'hideout');
    fixture.detectChanges();
    fixture.componentInstance['editZone'].set(' Bleachskull ');

    await fixture.componentInstance['onSaveIsland'](new SubmitEvent('submit'));

    expect(api.patch).toHaveBeenCalledWith('api/splits/islands/42', {
      name: mockIsland.name,
      kind: 'hideout',
      zone: 'Bleachskull',
    });
  });

  it('adds a new tab via POST', async () => {
    const updatedWithTab: SplitIsland = {
      ...mockIsland,
      tabs: [
        ...mockIsland.tabs,
        { id: 103, name: 'New Gear Chest', sort_order: 2 },
      ],
    };
    api.post.mockReturnValue(of(updatedWithTab));

    fixture.componentInstance['openAddTab']();
    fixture.detectChanges();
    await fixture.whenStable();

    fixture.componentInstance['newTabName'].set('New Gear Chest');
    await fixture.componentInstance['onAddTabSubmit'](new SubmitEvent('submit'));

    expect(api.post).toHaveBeenCalledWith('api/splits/islands/42/tabs', {
      name: 'New Gear Chest',
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.islands.tabAdded');
  });

  it('reorders tabs via PATCH', async () => {
    api.patch.mockReturnValue(of({}));

    // Move first tab down (index 0, direction +1)
    await fixture.componentInstance['moveTab'](0, 1);

    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenCalledWith('api/splits/islands/42/tabs/101', {
      sort_order: 1,
    });
    expect(api.patch).toHaveBeenCalledWith('api/splits/islands/42/tabs/102', {
      sort_order: 0,
    });
  });

  it('deletes a tab via DELETE', async () => {
    const remainingTabsIsland: SplitIsland = {
      ...mockIsland,
      tabs: [{ id: 101, name: 'Loot Chest 1', sort_order: 0 }],
    };
    api.delete.mockReturnValue(of(remainingTabsIsland));

    fixture.componentInstance['askDeleteTab'](mockIsland.tabs[1]);
    await fixture.componentInstance['confirmDeleteTab']();

    expect(api.delete).toHaveBeenCalledWith('api/splits/islands/42/tabs/102');
    expect(toasts.success).toHaveBeenCalledWith('admin.islands.detail.tabDeleted');
  });

  it('deletes the island and navigates back to /admin/islands', async () => {
    api.delete.mockReturnValue(of(undefined));

    fixture.componentInstance['deleteIslandOpen'].set(true);
    await fixture.componentInstance['confirmDeleteIsland']();

    expect(api.delete).toHaveBeenCalledWith('api/splits/islands/42');
    expect(toasts.success).toHaveBeenCalledWith('admin.islands.deleted');
    expect(router.navigate).toHaveBeenCalledWith(['/admin/islands']);
  });

  it('hides mutations and shows the source guild for an alliance tenant', async () => {
    fixture.destroy();
    TestBed.resetTestingModule();
    const sourced: SplitIsland = {
      ...mockIsland,
      source_guild_tenant_id: 'g-alpha',
      source_guild_name: 'Alpha',
    };
    const alliance = await configureDetail(sourced, 'alliance');
    fixture = alliance.fixture;
    api = alliance.api;
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.textContent).toContain('Guild Island Prime');
    expect(compiled.textContent).toContain('Alpha');
    expect(compiled.textContent).toContain('admin.islands.readonlyHint');
    expect(compiled.textContent).toContain('admin.islands.detail.manageSource');
    expect(compiled.textContent).toContain('Loot Chest 1');
    expect(compiled.textContent).not.toContain('admin.islands.save');
    expect(compiled.textContent).not.toContain('admin.islands.addTab');
    expect(compiled.textContent).not.toContain('common.edit');
    expect(compiled.textContent).not.toContain('common.delete');
    expect(compiled.querySelector('form')).toBeNull();

    await fixture.componentInstance['onSaveIsland'](new SubmitEvent('submit'));
    await fixture.componentInstance['onAddTabSubmit'](new SubmitEvent('submit'));
    await fixture.componentInstance['confirmDeleteIsland']();
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('falls back when source guild fields are missing on an alliance island', async () => {
    fixture.destroy();
    TestBed.resetTestingModule();
    const alliance = await configureDetail(mockIsland, 'alliance');
    fixture = alliance.fixture;
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('admin.islands.unknownGuild');
  });
});
