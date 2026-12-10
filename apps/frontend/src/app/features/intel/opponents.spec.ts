import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EnemyGuildSummary, EnemyPlayerSummary, PaginatedData } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { EnemiesService } from '../../core/services/enemies.service';
import { IntelService } from '../../core/services/intel.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import { IntelPeriodState } from './intel-period';
import { Opponents } from './opponents';

function paginated<T>(
  items: T[],
  totalItems = items.length,
  totalPages = 1,
  currentPage = 1,
): PaginatedData<T> {
  return { items, total_items: totalItems, total_pages: totalPages, current_page: currentPage, limit: 25 };
}

const guild: EnemyGuildSummary = {
  id: 7,
  guild_key: 'id:123',
  name: 'Weaklings Nemesis',
  current_alliance_name: 'Doom Alliance',
  first_seen_at: '2026-01-01T00:00:00Z',
  last_seen_at: '2026-06-01T00:00:00Z',
  is_watchlisted: true,
  battles_fought: 12,
  our_kills: 40,
  their_kills: 20,
};

const player: EnemyPlayerSummary = {
  id: 3,
  player_key: 'id:999',
  name: 'Nemesis Prime',
  current_enemy_guild_id: 7,
  current_enemy_guild_name: 'Weaklings Nemesis',
  role: 'tank',
  main_hand_item_id: 'T8_2H_HAMMER',
  item_power: 1400,
  first_seen_at: '2026-01-01T00:00:00Z',
  last_seen_at: '2026-06-01T00:00:00Z',
  battles_fought: 5,
  our_kills: 10,
  their_kills: 4,
};

async function settle(fixture: ComponentFixture<Opponents>): Promise<void> {
  for (let i = 0; i < 10; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

/** Waits past the guild filter's search debounce. */
function pastDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 300));
}

type Page = {
  onTabChange: (tab: string) => void;
  onPlayersPageChange: (event: { page: number; pageSize: number; search: string; sort: null }) => void;
  onGuildFilterSearch: (text: string) => void;
  onGuildFilterChange: (value: string) => void;
  retryGuildFilterOptions: () => void;
  guildFilterChoices: () => { id: string; label: string }[];
};

async function configure(allowed: boolean, rivals: ReturnType<typeof vi.fn>, listGuilds: ReturnType<typeof vi.fn>, listPlayers: ReturnType<typeof vi.fn>) {
  await TestBed.configureTestingModule({
    imports: [Opponents],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      TranslateService,
      IntelPeriodState,
      { provide: EnemiesService, useValue: { listGuilds, listPlayers } },
      { provide: AuthService, useValue: { hasPermission: () => allowed } },
      {
        provide: IntelService,
        useValue: {
          rivals,
          listScouts: vi.fn().mockReturnValue(of(paginated([]))),
          matchups: vi.fn().mockReturnValue(of({ rows: [], coverage: { total_battles: 0, battles_with_comp: 0 } })),
          report: vi.fn().mockReturnValue(NEVER),
        },
      },
      { provide: ToastService, useValue: { error: vi.fn(), success: vi.fn() } },
    ],
  }).compileComponents();
  TestBed.inject(TranslateService).use('en');
}

describe('Opponents list page', () => {
  let fixture: ComponentFixture<Opponents>;
  let listGuilds: ReturnType<typeof vi.fn>;
  let listPlayers: ReturnType<typeof vi.fn>;
  let rivals: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    listGuilds = vi.fn().mockReturnValue(of(paginated([guild])));
    listPlayers = vi.fn().mockReturnValue(of(paginated([player])));
    rivals = vi.fn().mockReturnValue(NEVER);
    await configure(true, rivals, listGuilds, listPlayers);
  });

  afterEach(() => {
    fixture?.destroy();
  });

  function page(): Page {
    return fixture.componentInstance as unknown as Page;
  }

  it('opens on the rivals view and loads no dossier until asked', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    expect(rivals).toHaveBeenCalledWith({ period: '30d' });
    expect(listGuilds).not.toHaveBeenCalled();
    expect(listPlayers).not.toHaveBeenCalled();
  });

  it('shows a loading state before the guild list resolves', async () => {
    listGuilds.mockReturnValue(NEVER);
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    page().onTabChange('guilds');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading…');
  });

  it('renders the populated guild table', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    page().onTabChange('guilds');
    await settle(fixture);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Weaklings Nemesis');
    expect(text).toContain('Doom Alliance');
    expect(text).toContain('Watchlisted');
    expect(listGuilds).toHaveBeenCalledTimes(1);

    page().onTabChange('rivals');
    page().onTabChange('guilds');
    await settle(fixture);
    expect(listGuilds).toHaveBeenCalledTimes(1);
  });

  it('lazily loads the player table only when the Players tab is opened', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    expect(listPlayers).not.toHaveBeenCalled();

    page().onTabChange('players');
    await settle(fixture);

    expect(listPlayers).toHaveBeenCalled();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Nemesis Prime');
  });

  it('uses the searchable guild picker, not a native select, and resets pagination on change', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    page().onTabChange('players');
    await settle(fixture);

    expect(fixture.nativeElement.querySelector('select')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-searchable-select')).not.toBeNull();
    expect(page().guildFilterChoices()).toEqual([
      expect.objectContaining({ id: '7', label: 'Weaklings Nemesis' }),
    ]);

    page().onPlayersPageChange({ page: 4, pageSize: 25, search: '', sort: null });
    page().onGuildFilterChange('7');
    await settle(fixture);

    expect(listPlayers).toHaveBeenLastCalledWith(expect.objectContaining({ guild_id: 7, page: 1 }));
  });

  it('ignores invalid guild filter values rather than sending malformed ids', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    page().onTabChange('players');
    await settle(fixture);

    page().onGuildFilterChange('7');
    await settle(fixture);
    page().onGuildFilterChange('not-a-guild');
    await settle(fixture);

    expect(listPlayers).toHaveBeenLastCalledWith(expect.objectContaining({ guild_id: undefined }));
  });

  it('searches guild options on the server and keeps the chosen guild listed', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    page().onTabChange('players');
    await settle(fixture);

    page().onGuildFilterChange('7');
    await settle(fixture);

    listGuilds.mockImplementation((params: { search?: string }) =>
      params.search === 'Twenty'
        ? of(paginated([{ ...guild, id: 26, name: 'Guild Twenty Six' }]))
        : of(paginated([guild])),
    );
    page().onGuildFilterSearch('Twen');
    page().onGuildFilterSearch(' Twenty ');
    await pastDebounce();
    await settle(fixture);

    const searches = listGuilds.mock.calls.filter(([params]) => params.search !== undefined);
    expect(searches).toEqual([[expect.objectContaining({ page: 1, limit: 25, search: 'Twenty' })]]);
    expect(page().guildFilterChoices().map((choice) => choice.label)).toEqual([
      'Weaklings Nemesis',
      'Guild Twenty Six',
    ]);

    page().onGuildFilterChange('26');
    await settle(fixture);
    expect(listPlayers).toHaveBeenLastCalledWith(expect.objectContaining({ guild_id: 26, page: 1 }));
  });

  it('shows a guild-options error and retries the failed request', async () => {
    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);
    listGuilds.mockReturnValueOnce(throwError(() => new Error('offline')));

    page().onTabChange('players');
    await settle(fixture);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong.');

    page().retryGuildFilterOptions();
    await settle(fixture);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(page().guildFilterChoices().map((choice) => choice.label)).toEqual(['Weaklings Nemesis']);
  });

  it('shows members the rivals and scout views and never loads the officer dossiers', async () => {
    TestBed.resetTestingModule();
    await configure(false, rivals, listGuilds, listPlayers);

    fixture = TestBed.createComponent(Opponents);
    await settle(fixture);

    // The first tab strip is the view switcher; the rivals panel brings its own period strip.
    const strip = fixture.nativeElement.querySelector('app-tabs') as HTMLElement;
    const tabs = Array.from(strip.querySelectorAll('[role="tab"]')).map(
      (tab) => (tab as HTMLElement).textContent?.trim(),
    );
    expect(tabs).toEqual(['Rivals', 'Scouted comps', 'Matchups']);
    page().onTabChange('guilds');
    await settle(fixture);
    expect(listGuilds).not.toHaveBeenCalled();
  });
});
