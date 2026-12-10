import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BuildSummary, CompDetail, CompSummary } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { CompCreatePage } from './comp-create';

function build(id: number, name: string, role: BuildSummary['role'] = 'dps'): BuildSummary {
  return {
    id,
    name,
    description: null,
    role,
    category_id: 1,
    version: 1,
    category_name: 'ZvZ',
    created_by_id: 1,
    created_by_username: 'officer',
    updated_at: '2026-09-01T00:00:00Z',
    item_count: 1,
    main_item_count: 1,
    archived_at: null,
    weapon_key: null,
    weapon_name: null,
  };
}

const tank = build(1, 'Great Hammer', 'tank');
const healer = build(2, 'Hallowfall', 'healer');

function summary(id: number, name: string, overrides: Partial<CompSummary> = {}): CompSummary {
  return {
    id,
    name,
    description: null,
    category_id: 1,
    version: 1,
    category_name: 'Kite',
    created_by_id: 1,
    created_by_username: 'officer',
    created_at: '2026-09-01T00:00:00Z',
    build_count: 1,
    total_quantity: 10,
    parent_id: null,
    archived_at: null,
    ...overrides,
  };
}

const existing: CompDetail = {
  ...summary(7, 'Main ZvZ'),
  description: 'Old notes',
  builds: [{ build_id: 1, build: tank, quantity: 10 }],
};

type Fixture = ReturnType<typeof TestBed.createComponent<CompCreatePage>>;

interface PageApi {
  add: (build: BuildSummary) => void;
  changeQuantity: (buildId: number, quantity: number) => void;
  errorList: () => { field: string }[];
}

function page(fixture: Fixture): PageApi {
  return fixture.componentInstance as unknown as PageApi;
}

async function settle(fixture: Fixture, rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

function typeName(root: HTMLElement, value: string): void {
  const input = root.querySelector<HTMLInputElement>('#comp-name')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

function submit(root: HTMLElement): void {
  root.querySelector<HTMLFormElement>('#comp-create-form')!.dispatchEvent(
    new Event('submit', { cancelable: true }),
  );
}

describe('CompCreatePage', () => {
  const apiGet = vi.fn();
  const apiPost = vi.fn();
  const apiPatch = vi.fn();
  const apiDelete = vi.fn();
  const toasts = { error: vi.fn(), success: vi.fn() };
  let params: Record<string, string>;
  let query: Record<string, string>;
  let permissions: string[];

  async function setup(): Promise<Fixture> {
    await TestBed.configureTestingModule({
      imports: [CompCreatePage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: { get: apiGet, post: apiPost, patch: apiPatch, delete: apiDelete } },
        {
          provide: AuthService,
          useValue: {
            hasPermission: (perm: string) => permissions.includes(perm),
            profile: () => ({ user_id: 1, tenant_kind: 'guild' }),
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap(params), queryParamMap: convertToParamMap(query) },
          },
        },
        { provide: ToastService, useValue: toasts },
      ],
    }).compileComponents();
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(CompCreatePage);
    await settle(fixture);
    return fixture;
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    params = {};
    query = {};
    permissions = ['comps.comps.create', 'comps.comps.edit'];
    for (const mock of [apiGet, apiPost, apiPatch, apiDelete, toasts.error, toasts.success]) {
      mock.mockReset();
    }
    apiGet.mockImplementation((path: string) => {
      if (path === 'api/comps/comp-categories') {
        return of([
          { id: 1, name: 'Kite' },
          { id: 2, name: 'Brawl' },
        ]);
      }
      if (path === 'api/comps') {
        return of({ items: [summary(7, 'Main ZvZ')], total_items: 1, total_pages: 1, current_page: 1, limit: 500 });
      }
      if (path === 'api/comps/7') return of(existing);
      return of({ items: [], total_items: 0, total_pages: 1, current_page: 1, limit: 200 });
    });
    apiPost.mockImplementation(() => of({ ...existing, id: 42, builds: [{ build_id: 2, build: healer, quantity: 1 }] }));
    apiPatch.mockReturnValue(of(existing));
    apiDelete.mockReturnValue(of(null));
  });

  it('lays out four numbered steps with card pickers and no native radios or selects', async () => {
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelectorAll('.cc-step__num')).toHaveLength(4);
    expect(root.querySelector('select')).toBeNull();
    expect(root.querySelector('input[type="radio"]')).toBeNull();
    const styleCards = root.querySelectorAll('#comp-style [role="radio"]');
    expect(Array.from(styleCards).map((card) => card.textContent?.trim())).toEqual(['Kite', 'Brawl']);
  });

  it('shows an error summary and posts nothing when name and style are missing', async () => {
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    submit(root);
    await settle(fixture);

    expect(apiPost).not.toHaveBeenCalled();
    expect(root.querySelector('#comp-error-summary')).not.toBeNull();
    expect(page(fixture).errorList().map((error) => error.field)).toEqual(['category', 'name']);
  });

  it('creates the composition with the style, builds and notes picked on the page', async () => {
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    root.querySelectorAll<HTMLButtonElement>('#comp-style [role="radio"]')[1]!.click();
    page(fixture).add(healer);
    page(fixture).add(healer);
    typeName(root, '  Brawl Mass ');
    const notes = root.querySelector<HTMLTextAreaElement>('#comp-description')!;
    notes.value = 'Bring purge';
    notes.dispatchEvent(new Event('input'));
    await settle(fixture);

    submit(root);
    await settle(fixture);

    expect(apiPost).toHaveBeenCalledWith('api/comps', {
      name: 'Brawl Mass',
      category_id: 2,
      builds: [{ build_id: 2, quantity: 2 }],
      description: 'Bring purge',
    });
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/comps', 42], {});
  });

  it('opens an empty new composition straight in the seat editor', async () => {
    apiPost.mockReturnValue(of({ ...existing, id: 43, builds: [] }));
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('#comp-style [role="radio"]')!.click();
    typeName(root, 'Fresh comp');
    submit(root);
    await settle(fixture);

    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/comps', 43], { queryParams: { edit: 1 } });
  });

  it('creates a variant on top of the parent from ?parent=, requiring at least one added build', async () => {
    query = { parent: '7' };
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.textContent).toContain('New variant of Main ZvZ');
    typeName(root, 'Main ZvZ big');
    submit(root);
    await settle(fixture);
    expect(page(fixture).errorList().map((error) => error.field)).toEqual(['builds']);
    expect(apiPost).not.toHaveBeenCalled();

    page(fixture).add(healer);
    submit(root);
    await settle(fixture);

    expect(apiPost).toHaveBeenCalledWith('api/comps', {
      name: 'Main ZvZ big',
      category_id: 1,
      builds: [{ build_id: 2, quantity: 1 }],
      parent_id: 7,
    });
  });

  it('edits details and seats with the same calls the composition page uses', async () => {
    params = { compId: '7' };
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector<HTMLInputElement>('#comp-name')!.value).toBe('Main ZvZ');
    typeName(root, 'Main ZvZ v2');
    page(fixture).changeQuantity(1, 12);
    page(fixture).add(healer);
    await settle(fixture);

    submit(root);
    await settle(fixture);

    expect(apiPatch).toHaveBeenCalledWith('api/comps/7', { name: 'Main ZvZ v2' });
    expect(apiPost).toHaveBeenCalledWith('api/comps/7/builds', { build_id: 2, quantity: 1 });
    expect(apiPatch).toHaveBeenCalledWith('api/comps/7/builds/1', { quantity: 12 });
    expect(apiDelete).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/comps', 7]);
  });

  it('refuses to edit a composition someone else authored without manage permission', async () => {
    params = { compId: '7' };
    apiGet.mockImplementation((path: string) => {
      if (path === 'api/comps/7') return of({ ...existing, created_by_id: 99 });
      if (path === 'api/comps/comp-categories') return of([]);
      return of({ items: [] });
    });
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('#comp-create-form')).toBeNull();
    expect(root.textContent).toContain('You don’t have permission to change this composition.');
  });
});
