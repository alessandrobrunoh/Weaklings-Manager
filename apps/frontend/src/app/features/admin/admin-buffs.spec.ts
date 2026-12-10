import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BuffAssignmentView, BuffDefinitionView } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { Select } from '../../shared/components/select/select';
import { AdminBuffs } from './admin-buffs';

const definitions: BuffDefinitionView[] = [
  {
    id: 1,
    key: null,
    name: 'Bag runner',
    kind: 'buff',
    target: 'split_weight',
    value_percent: '5',
    max_percent: '10',
    stacking: 'unique',
    default_duration_days: 14,
    officer_assignable: true,
    system: false,
    active_count: 1,
  },
  {
    id: 2,
    key: 'callers_cut',
    name: "Caller's Cut",
    kind: 'buff',
    target: 'split_weight',
    value_percent: '3',
    stacking: 'unique',
    officer_assignable: false,
    system: true,
    active_count: 0,
  },
];

const assignments: BuffAssignmentView[] = [
  {
    id: 10,
    user_id: 7,
    username: 'Alice',
    definition_id: 1,
    name: 'Bag runner',
    kind: 'buff',
    target: 'split_weight',
    value_percent: '5',
    starts_at: '2026-11-01T00:00:00Z',
    expires_at: '2026-12-15T00:00:00Z',
    source: 'manual',
    reason: 'Carried bags',
    assigned_by: 'Officer',
    created_at: '2026-11-01T00:00:00Z',
    active: true,
  },
];

/** jsdom has no modal dialog API; the shared dialog only needs open/close to toggle. */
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

/** The protected surface the tests drive directly, where the real control is a remote picker. */
interface AdminBuffsHarness {
  onAssignMember(id: string): void;
}

describe('AdminBuffs', () => {
  let fixture: ComponentFixture<AdminBuffs>;
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };
  let toasts: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  async function setup(permissions: string[], userId = 1): Promise<HTMLElement> {
    stubDialogApi();
    api = {
      get: vi.fn((path: string) => {
        if (path === 'api/progression/buffs/definitions') return of(definitions);
        if (path === 'api/progression/buffs/assignments') return of(assignments);
        return of({ items: [], total_items: 0, total_pages: 0, current_page: 1, limit: 25 });
      }),
      post: vi.fn().mockReturnValue(of({})),
      patch: vi.fn().mockReturnValue(of({})),
    };
    toasts = { success: vi.fn(), error: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [AdminBuffs],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiService, useValue: api },
        { provide: ToastService, useValue: toasts },
        {
          provide: AuthService,
          useValue: {
            hasPermission: (key: string) => permissions.includes(key),
            profile: () => ({ user_id: userId }),
          },
        },
        { provide: TranslateService, useValue: { t: (key: string) => key, locale: () => 'en', language: () => 'en' } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AdminBuffs);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function button(root: HTMLElement, label: string): HTMLButtonElement {
    const found = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    if (!found) throw new Error(`button ${label} not found`);
    return found as HTMLButtonElement;
  }

  /** Types into a text field, or picks a value of an `app-select` through its output. */
  function select(root: ParentNode, field: string, value: string): void {
    const element = root.querySelector(`[data-field="${field}"]`) as HTMLElement;
    if (element.tagName.toLowerCase() === 'app-select') {
      const picker = fixture.debugElement.query(By.css(`app-select[data-field="${field}"]`)).componentInstance as Select;
      picker.valueChange.emit(value);
      return;
    }
    (element as HTMLInputElement).value = value;
    element.dispatchEvent(new Event('input'));
  }

  function submit(id: string): void {
    const form = document.getElementById(id) as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  it('lists active assignments; an officer sees no catalog section', async () => {
    const root = await setup(['buffs.assign']);
    expect(api.get).toHaveBeenCalledWith('api/progression/buffs/definitions', { include_archived: true });
    expect(api.get).toHaveBeenCalledWith('api/progression/buffs/assignments', { active_only: true, user_id: undefined });
    expect(root.querySelector('h2')?.textContent).toContain('admin.buffs.activeNow');
    expect(root.textContent).toContain('Alice');
    expect(root.textContent).toContain('Carried bags');
    expect(root.textContent).not.toContain('admin.buffs.tab.definitions');
    // The first test pays the TestBed compile; give it room on a busy machine.
  }, 20_000);

  it('shows the effect as a multiplier tag, green for a buff', async () => {
    const root = await setup(['buffs.assign']);
    const tag = root.querySelector('.act-tag') as HTMLElement;
    expect(tag.textContent?.trim()).toBe('admin.buffs.effect.split_weight ×1.05');
    expect(tag.classList).toContain('act-tone-success');
  });

  it('assigns an officer-assignable buff within the limit, never a system one', async () => {
    const root = await setup(['buffs.assign']);
    button(root, 'admin.buffs.assign').click();
    await settle();

    const dialog = document.querySelector('dialog') as HTMLElement;
    (dialog.querySelector('[data-field="definition"] .app-select__trigger') as HTMLButtonElement).click();
    await settle();
    const definitionOptions = [...dialog.querySelectorAll('[data-field="definition"] [role="option"]')].map((o) => o.textContent);
    expect(definitionOptions.some((text) => text?.includes('Bag runner'))).toBe(true);
    expect(definitionOptions.some((text) => text?.includes("Caller's Cut"))).toBe(false);

    (fixture.componentInstance as unknown as AdminBuffsHarness).onAssignMember('7');
    select(dialog, 'definition', '1');
    await settle();
    expect((dialog.querySelector('[data-field="value"]') as HTMLInputElement).value).toBe('5');

    select(dialog, 'value', '12');
    select(dialog, 'reason', 'Scouted all week');
    submit('buff-assign-form');
    await settle();
    expect(api.post).not.toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledWith('admin.buffs.error.value');

    select(dialog, 'value', '8');
    submit('buff-assign-form');
    await settle();
    expect(api.post).toHaveBeenCalledWith('api/progression/buffs/assignments', {
      user_id: 7,
      definition_id: 1,
      value_percent: 8,
      reason: 'Scouted all week',
    });
    expect(toasts.success).toHaveBeenCalledWith('admin.buffs.assigned');
  });

  it('refuses to let the user pick themselves', async () => {
    const root = await setup(['buffs.assign'], 7);
    button(root, 'admin.buffs.assign').click();
    await settle();
    (fixture.componentInstance as unknown as AdminBuffsHarness).onAssignMember('7');
    await settle();
    const dialog = document.querySelector('dialog') as HTMLElement;
    expect(dialog.textContent).toContain('admin.buffs.error.self');
    const confirm = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
  });

  it('revokes with a reason', async () => {
    const root = await setup(['buffs.assign']);
    button(root, 'admin.buffs.revoke').click();
    await settle();
    const dialog = document.querySelector('dialog') as HTMLElement;
    select(dialog, 'revoke-reason', 'Left the guild');
    await settle();
    submit('buff-revoke-form');
    await settle();
    expect(api.post).toHaveBeenCalledWith('api/progression/buffs/assignments/10/revoke', { reason: 'Left the guild' });
  });

  it('lets buffs.manage create a debuff in the catalog', async () => {
    const root = await setup(['buffs.manage']);
    // The catalog is a second section below the assignments, not a tab.
    expect(root.querySelector('#buffs-catalog-title')?.textContent).toContain('admin.buffs.tab.definitions');
    expect(root.textContent).toContain("Caller's Cut");
    expect(root.textContent).toContain('admin.buffs.days');

    button(root, 'admin.buffs.definitions.create').click();
    await settle();
    const dialog = document.querySelector('dialog') as HTMLElement;
    select(dialog, 'def-name', 'Probation');
    select(dialog, 'def-kind', 'debuff');
    select(dialog, 'def-value', '5');
    select(dialog, 'def-duration', '30');
    submit('buff-definition-form');
    await settle();
    expect(api.post).toHaveBeenCalledWith(
      'api/progression/buffs/definitions',
      expect.objectContaining({ name: 'Probation', value_percent: -5, default_duration_days: 30, target: 'split_weight' }),
    );
  });
});
