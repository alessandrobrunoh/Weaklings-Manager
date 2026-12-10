import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BuildItemSlot } from '../../core/models/api.models';
import { ApiError, ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { AlbionAbilitiesService } from '../../shared/services/albion-abilities.service';
import { AlbionCatalogService } from '../../shared/services/albion-catalog.service';
import { BuildEditorPage } from './build-editor';
import { type DraftOverrides, draftKey } from './build-draft';

interface PageInternals {
  build: { (): unknown; set(value: unknown): void };
  overrides: { (): DraftOverrides; set(value: DraftOverrides): void };
  dirty: () => number;
  saving: () => boolean;
  notFound: () => boolean;
  pendingLeave: () => boolean;
  save: () => Promise<void>;
  canLeave: () => boolean | Promise<boolean>;
  resolveLeave: (leave: boolean) => void;
  onBeforeUnload: (event: BeforeUnloadEvent) => void;
  load: () => Promise<void>;
}

const BOW: BuildItemSlot = {
  loadout: 'main',
  slot: 'weapon',
  openalbion_item_type: 'weapon',
  openalbion_item_id: 42,
  openalbion_item_name: 'Bow',
  openalbion_item_icon: 'https://render.albiononline.com/v1/item/T8_2H_BOW.png',
  openalbion_item_tier: 'T8',
  openalbion_item_quality: 4,
  openalbion_item_enchantment: 0,
  spells: { active: { '1': 'SPREAD' }, passive: {} },
};

const BUILD = { id: 1, role: 'dps', weapon_key: '2H_BOW', items: [BOW] };

async function setup(api: Record<string, unknown>) {
  const toasts = { error: vi.fn(), success: vi.fn() };
  const router = { navigate: vi.fn().mockResolvedValue(true) };
  TestBed.configureTestingModule({
    imports: [BuildEditorPage],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { get: vi.fn().mockReturnValue(of(BUILD)), ...api } },
      { provide: AuthService, useValue: { hasPermission: () => true, profile: () => ({ user_id: 1 }) } },
      { provide: ToastService, useValue: toasts },
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ buildId: '1' }) } } },
      { provide: Router, useValue: router },
      { provide: AlbionCatalogService, useValue: { load: () => Promise.resolve([]) } },
      { provide: AlbionAbilitiesService, useValue: { load: () => Promise.resolve({}) } },
      TranslateService,
    ],
  });
  const fixture = TestBed.createComponent(BuildEditorPage);
  const page = fixture.componentInstance as unknown as PageInternals;
  // The constructor starts a load; wait for it so it cannot reset a draft set by the test.
  await page.load();
  return { fixture, page, toasts, router };
}

function draft(entries: [ReturnType<typeof draftKey>, BuildItemSlot | null][]): DraftOverrides {
  return new Map(entries);
}

describe('BuildEditorPage saving', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('saves each changed slot with its abilities, then returns to the build page', async () => {
    const put = vi.fn().mockReturnValue(of(BUILD));
    const { page, toasts, router } = await setup({ put, delete: vi.fn() });
    page.overrides.set(draft([[draftKey('main', 'weapon'), { ...BOW, openalbion_item_id: 43 }]]));

    await page.save();

    expect(put).toHaveBeenCalledWith(
      'api/comps/builds/1/items/weapon?loadout=main',
      expect.objectContaining({
        openalbion_item_id: 43,
        openalbion_item_tier: 'T8',
        spells: { active: { '1': 'SPREAD' }, passive: {} },
      }),
    );
    expect(toasts.success).toHaveBeenCalledTimes(1);
    expect(router.navigate).toHaveBeenCalledWith(['/builds', 1]);
  });

  it('sends an empty spell selection rather than omitting it, so removed abilities are cleared', async () => {
    const put = vi.fn().mockReturnValue(of(BUILD));
    const { page } = await setup({ put, delete: vi.fn() });
    page.overrides.set(draft([[draftKey('main', 'weapon'), { ...BOW, spells: undefined }]]));

    await page.save();

    expect(put.mock.calls[0][1].spells).toEqual({ active: {}, passive: {} });
  });

  it('clears a slot with DELETE', async () => {
    const del = vi.fn().mockReturnValue(of(undefined));
    const head = { ...BOW, slot: 'head' as const, openalbion_item_id: 7, spells: { active: {}, passive: {} } };
    const { page } = await setup({
      put: vi.fn(),
      delete: del,
      get: vi.fn().mockReturnValue(of({ ...BUILD, items: [BOW, head] })),
    });
    page.overrides.set(draft([[draftKey('main', 'head'), null]]));

    await page.save();

    expect(del).toHaveBeenCalledWith('api/comps/builds/1/items/head?loadout=main');
  });

  it('stops at the first failure, reloads the build and stays on the editor', async () => {
    const put = vi.fn().mockReturnValueOnce(of(BUILD)).mockReturnValueOnce(throwError(() => new Error('boom')));
    const get = vi.fn().mockReturnValue(of(BUILD));
    const { page, toasts, router } = await setup({ put, get, delete: vi.fn() });
    get.mockClear();
    page.overrides.set(
      draft([
        [draftKey('main', 'weapon'), { ...BOW, openalbion_item_id: 43 }],
        [draftKey('main', 'head'), { ...BOW, slot: 'head' }],
        [draftKey('main', 'armor'), { ...BOW, slot: 'armor' }],
      ]),
    );

    await page.save();

    expect(put).toHaveBeenCalledTimes(2);
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.success).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledWith('api/comps/builds/1');
    expect(router.navigate).not.toHaveBeenCalled();
    expect(page.saving()).toBe(false);
  });

  it('refuses to send anything when the change would leave a non-mount build without a weapon', async () => {
    const put = vi.fn();
    const del = vi.fn();
    const { page, toasts } = await setup({ put, delete: del });
    page.overrides.set(draft([[draftKey('main', 'weapon'), null]]));

    await page.save();

    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it('does nothing when nothing changed', async () => {
    const put = vi.fn();
    const { page } = await setup({ put, delete: vi.fn() });

    await page.save();

    expect(put).not.toHaveBeenCalled();
  });
});

describe('BuildEditorPage leaving', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('lets the user leave at once when nothing changed', async () => {
    const { page } = await setup({});

    expect(page.canLeave()).toBe(true);
    expect(page.pendingLeave()).toBe(false);
  });

  it('asks before throwing away unsaved changes, and stays on Keep editing', async () => {
    const { page } = await setup({});
    page.overrides.set(draft([[draftKey('main', 'weapon'), { ...BOW, openalbion_item_id: 43 }]]));

    const answer = page.canLeave();
    expect(answer).toBeInstanceOf(Promise);
    expect(page.pendingLeave()).toBe(true);

    page.resolveLeave(false);
    await expect(answer).resolves.toBe(false);
    expect(page.pendingLeave()).toBe(false);
    expect(page.dirty()).toBe(1);
  });

  it('leaves once the discard is confirmed', async () => {
    const { page } = await setup({});
    page.overrides.set(draft([[draftKey('main', 'weapon'), { ...BOW, openalbion_item_id: 43 }]]));

    const answer = page.canLeave();
    page.resolveLeave(true);

    await expect(answer).resolves.toBe(true);
  });

  it('asks the browser to confirm closing the tab only while changes are unsaved', async () => {
    const { page } = await setup({});
    const event = () => ({ preventDefault: vi.fn() }) as unknown as BeforeUnloadEvent;

    const idle = event();
    page.onBeforeUnload(idle);
    expect(idle.preventDefault).not.toHaveBeenCalled();

    page.overrides.set(draft([[draftKey('main', 'weapon'), { ...BOW, openalbion_item_id: 43 }]]));
    const unsaved = event();
    page.onBeforeUnload(unsaved);
    expect(unsaved.preventDefault).toHaveBeenCalled();
  });
});

describe('BuildEditorPage loading', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('shows the not-found state for a missing build', async () => {
    const { page } = await setup({
      get: vi.fn().mockReturnValue(throwError(() => new ApiError(404, 'not found'))),
    });

    expect(page.notFound()).toBe(true);
    expect(page.build()).toBeNull();
  });
});
