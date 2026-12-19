import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { TranslateService } from '../../../core/services/translate.service';
import { DataTable, type DataTableColumn } from './data-table';

interface Row {
  readonly id: number;
  readonly name: string;
  readonly status: string;
}

const rows: readonly Row[] = [
  { id: 1, name: 'Alpha', status: 'open' },
  { id: 2, name: 'Bravo', status: 'closed' },
];

function columns(): readonly DataTableColumn<Row>[] {
  return [
    {
      key: 'name',
      label: 'common.name',
      searchable: true,
      accessor: (row) => row.name,
    },
    {
      key: 'status',
      label: 'common.status',
      accessor: (row) => row.status,
      filterOptions: [
        { value: 'open', label: 'Open' },
        { value: 'closed', label: 'Closed' },
      ],
    },
  ];
}

/** Opens the first column-filter `app-select` and picks the option with the given label. */
function pickFilterOption(fixture: ComponentFixture<unknown>, label: string): void {
  const root = fixture.nativeElement as HTMLElement;
  const trigger = root.querySelector('app-select [role="combobox"]') as HTMLButtonElement;
  trigger.click();
  fixture.detectChanges();
  const option = [...root.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  option?.click();
}

describe('DataTable', () => {
  let fixture: ComponentFixture<DataTable<Row>>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DataTable],
      providers: [provideZonelessChangeDetection(), provideRouter([]), TranslateService],
    }).compileComponents();

    fixture = TestBed.createComponent(DataTable<Row>);
    fixture.componentRef.setInput('columns', columns());
    fixture.componentRef.setInput('rows', rows);
    fixture.componentRef.setInput('trackBy', (row: Row) => row.id);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('filters client rows by the shared search input', async () => {
    const input = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;

    input.value = 'brav';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();

    const body = fixture.nativeElement.querySelector('tbody')?.textContent ?? '';
    expect(body).toContain('Bravo');
    expect(body).not.toContain('Alpha');
  });

  it('emits server queries after a debounced search', async () => {
    vi.useFakeTimers();
    fixture.componentRef.setInput('serverMode', true);
    fixture.componentRef.setInput('totalItems', rows.length);
    fixture.detectChanges();
    await fixture.whenStable();

    const changes: Array<{ search: string }> = [];
    fixture.componentInstance.pageChange.subscribe((change) => changes.push(change));
    const input = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;

    input.value = 'brav';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(300);

    expect(changes.at(-1)?.search).toBe('brav');
  });

  it('keeps active search when the host recreates equivalent columns', async () => {
    const input = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;
    input.value = 'alpha';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();

    fixture.componentRef.setInput('columns', columns());
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      (fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement).value,
    ).toBe('alpha');
  });

  it('filters client rows by the column dropdown', async () => {
    pickFilterOption(fixture, 'Closed');
    fixture.detectChanges();
    await fixture.whenStable();

    const body = fixture.nativeElement.querySelector('tbody')?.textContent ?? '';
    expect(body).toContain('Bravo');
    expect(body).not.toContain('Alpha');
  });

  it('exposes sortable column headers as buttons and updates the sort state', async () => {
    fixture.componentRef.setInput('columns', [
      { ...columns()[0], sortable: true },
      columns()[1],
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    const header = fixture.nativeElement.querySelector('th') as HTMLTableCellElement;
    const button = header.querySelector('button') as HTMLButtonElement;
    expect(button.type).toBe('button');
    expect(button.textContent).toContain('Name');
    button.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    button.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(header.getAttribute('aria-sort')).toBe('descending');
  });

  it('reads filter-bar facets from the URL, renders no control for them and restarts paging', async () => {
    const router = TestBed.inject(Router);
    fixture.componentRef.setInput('columns', [columns()[0], { ...columns()[1], filterOptions: undefined }]);
    fixture.componentRef.setInput('urlFilterKeys', ['status']);
    fixture.componentRef.setInput('hideSearch', true);
    fixture.componentRef.setInput('pageSize', 1);
    fixture.detectChanges();
    await fixture.whenStable();
    const changes: Array<{ page: number; columnFilters: Readonly<Record<string, string>> }> = [];
    fixture.componentInstance.pageChange.subscribe((change) => changes.push(change));

    await router.navigateByUrl('/?page=2');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(changes.at(-1)?.page).toBe(2);

    await router.navigateByUrl('/?status=closed');
    fixture.detectChanges();
    await fixture.whenStable();

    const root = fixture.nativeElement as HTMLElement;
    expect(changes.at(-1)).toEqual(expect.objectContaining({ page: 1, columnFilters: { status: 'closed' } }));
    expect(root.querySelector('tbody')?.textContent).toContain('Bravo');
    expect(root.querySelector('tbody')?.textContent).not.toContain('Alpha');
    expect(root.querySelector('app-select.data-table__filter')).toBeNull();
    // The filter bar owns clearing its facets; the table shows no second "clear filters".
    expect(root.textContent).not.toContain('Clear filters');
  });

  it('warns in dev mode when two URL-synced tables share a urlKey', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const second = TestBed.createComponent(DataTable<Row>);
    second.componentRef.setInput('columns', columns());
    second.componentRef.setInput('rows', rows);
    second.componentRef.setInput('trackBy', (row: Row) => row.id);
    second.detectChanges();
    await second.whenStable();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('share urlKey ""'));

    warn.mockClear();
    second.componentRef.setInput('urlKey', 'other');
    second.detectChanges();
    await second.whenStable();
    expect(warn).not.toHaveBeenCalled();
    second.destroy();
    warn.mockRestore();
  });

  describe('client sort without a comparator', () => {
    interface SortRow {
      readonly id: number;
      readonly name: string | null;
      readonly amount: number | null;
      readonly at: string;
    }
    const sortRows: readonly SortRow[] = [
      { id: 1, name: 'item 10', amount: 1200, at: '2026-03-01T10:00:00Z' },
      { id: 2, name: null, amount: null, at: '2025-12-31T23:00:00Z' },
      { id: 3, name: 'Item 9', amount: 50, at: '2026-01-15T08:30:00+02:00' },
      { id: 4, name: 'alpha', amount: 300, at: '2026-01-15T07:00:00Z' },
    ];
    const sortColumns: readonly DataTableColumn<SortRow>[] = [
      { key: 'name', label: 'common.name', sortable: true, accessor: (row) => row.name },
      { key: 'amount', label: 'common.status', sortable: true, accessor: (row) => row.amount },
      { key: 'at', label: 'common.date', sortable: true, accessor: (row) => row.at },
    ];

    async function sortBy(
      table: ComponentFixture<DataTable<SortRow>>,
      columnIndex: number,
      clicks: number,
    ): Promise<number[]> {
      const button = (table.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
        'th button',
      )[columnIndex];
      for (let i = 0; i < clicks; i++) {
        button.click();
        table.detectChanges();
        await table.whenStable();
      }
      return [...(table.nativeElement as HTMLElement).querySelectorAll('tbody tr')].map(
        (row) => sortRows.find((candidate) => row.textContent?.includes(candidate.at))?.id ?? -1,
      );
    }

    let table: ComponentFixture<DataTable<SortRow>>;
    beforeEach(async () => {
      table = TestBed.createComponent(DataTable<SortRow>);
      table.componentRef.setInput('columns', sortColumns);
      table.componentRef.setInput('rows', sortRows);
      table.componentRef.setInput('trackBy', (row: SortRow) => row.id);
      table.componentRef.setInput('syncUrl', false);
      table.detectChanges();
      await table.whenStable();
    });
    afterEach(() => table.destroy());

    it('sorts numbers numerically with empty values last in both directions', async () => {
      expect(await sortBy(table, 1, 1)).toEqual([3, 4, 1, 2]);
      expect(await sortBy(table, 1, 1)).toEqual([1, 4, 3, 2]);
    });

    it('sorts strings case-insensitively and numeric-aware, empty last', async () => {
      expect(await sortBy(table, 0, 1)).toEqual([4, 3, 1, 2]);
      expect(await sortBy(table, 0, 1)).toEqual([1, 3, 4, 2]);
    });

    it('sorts ISO dates chronologically across time zones', async () => {
      expect(await sortBy(table, 2, 1)).toEqual([2, 3, 4, 1]);
    });

    it('restores the source order when the sort is cleared', async () => {
      expect(await sortBy(table, 1, 3)).toEqual([1, 2, 3, 4]);
    });
  });

  it('emits rowClick when the row body is activated, not when a nested button is clicked', async () => {
    fixture.componentRef.setInput('rowClickable', true);
    fixture.detectChanges();
    await fixture.whenStable();

    const clicked: Row[] = [];
    fixture.componentInstance.rowClick.subscribe((row) => clicked.push(row));

    const firstRow = fixture.nativeElement.querySelector('tbody tr') as HTMLTableRowElement;
    firstRow.click();
    expect(clicked).toEqual([rows[0]]);

    clicked.length = 0;
    const nested = document.createElement('button');
    firstRow.appendChild(nested);
    nested.click();
    expect(clicked).toEqual([]);
  });

  it('writes column filters into the URL', async () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    pickFilterOption(fixture, 'Open');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        queryParams: expect.objectContaining({ status: 'open' }),
        queryParamsHandling: 'merge',
        replaceUrl: true,
      }),
    );
  });

  it('words the pagination footer through i18n and names the scroll region', () => {
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Showing 1 to 2 of 2');
    expect(text).toContain('10 per page');
    const region = fixture.nativeElement.querySelector('[role="region"]') as HTMLElement;
    expect(region.getAttribute('aria-label')).toBe('Table');
    // A single page needs no page buttons.
    expect(fixture.nativeElement.querySelector('.data-table__pages')).toBeNull();
  });

  it('labels cells for the stacked phone layout and right-aligns numeric columns', async () => {
    fixture.componentRef.setInput('mobileLayout', 'stack');
    fixture.componentRef.setInput('columns', [
      columns()[0],
      { ...columns()[1], align: 'right' as const },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.data-table--stack')).not.toBeNull();
    expect(root.querySelector('tbody td')?.getAttribute('data-label')).toBe('Name');
    expect(root.querySelector('th.data-table__cell--right')).not.toBeNull();
  });
});
