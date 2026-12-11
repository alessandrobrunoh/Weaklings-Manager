import type { ApplicationCommandOptionChoiceData } from 'discord.js';
import {
  ApiError,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  oneOf,
  perm,
  type AutocompleteCtx,
  type BaseCtx,
} from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { intelScout } from '../intel/index.js';
import { battleDetail, listBattles, scoutBattle } from './api.js';
import {
  LIST_FILTERS,
  OUTCOME_ICON,
  battleListView,
  battleReportView,
  outcomeOf,
  scoutMissingView,
  scoutResultView,
  type ListFilter,
  type ReportBattle,
} from './view.js';

/** Who may read battles (`GET api/battles`). */
const VIEW = perm('fights.view');
/** Who may scout a battle into Intel: the permission the backend scout route checks. */
const SCOUT = perm('intel.create');
/** Discord shows at most 25 autocomplete choices. */
const CHOICES = 25;

/** Scouting needs the intel module switched on and visible, plus the permission. */
async function canScout(ctx: BaseCtx): Promise<boolean> {
  const intel = ctx.caps.module('intel');
  if (!intel?.enabled || intel.accessible === false) return false;
  return ctx.can(SCOUT);
}

async function scout(ctx: BaseCtx, battleId: number): Promise<UiMessage> {
  try {
    return scoutResultView(ctx.ui, battleId, await scoutBattle(ctx.api, battleId), { openId: intelScout.encode({}) });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return scoutMissingView(ctx.ui, battleId, battleScout.encode({ battle: battleId }));
    }
    throw error;
  }
}

async function report(ctx: BaseCtx, battleId: number): Promise<UiMessage> {
  const [detail, scoutAllowed] = await Promise.all([battleDetail(ctx.api, battleId), canScout(ctx)]);
  return battleReportView(ctx.ui, {
    battle: detail,
    players: detail.players,
    event: detail.linked_event ?? null,
    scoutId: scoutAllowed ? battleScout.encode({ battle: battleId }) : null,
  });
}

async function listPage(ctx: BaseCtx, page: number, filter: ListFilter): Promise<UiMessage> {
  const result = await listBattles(ctx.api, Math.max(1, page), filter === 'all' ? undefined : filter);
  return battleListView(ctx.ui, {
    battles: result.items,
    page: result.page,
    pages: result.pages,
    filter,
    pageId: (p) => battleList.encode({ filter, page: p }),
    filterId: battleFilter.encode({}),
    openId: (id) => battleOpen.encode({ battle: id }),
  });
}

/** `🏆 #1234567 · 2026-12-02 · 64 players`: autocomplete choices are plain text, no timestamps. */
async function battleChoices(ctx: AutocompleteCtx): Promise<ApplicationCommandOptionChoiceData[]> {
  const typed = String(ctx.focused.value ?? '').trim();
  try {
    const result = await listBattles(ctx.api, 1, undefined, { search: typed || undefined, limit: CHOICES });
    return result.items.slice(0, CHOICES).map((battle) => ({
      name: ctx.t('battles.pick.choice', {
        icon: OUTCOME_ICON[outcomeOf(battle)],
        id: battle.battle_id,
        date: battle.start_time.slice(0, 10),
        players: battle.total_players,
      }),
      value: battle.battle_id,
    }));
  } catch {
    return [];
  }
}

// ── Components ──────────────────────────────────────────────────────────────

/** Page buttons of the list; the list is private, so the page replaces it in place. */
export const battleList = defineComponent({
  id: 'battle:list',
  module: 'battles',
  kind: 'button',
  params: { filter: oneOf(LIST_FILTERS), page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { filter, page }) => listPage(ctx, page, filter),
});

/** Page buttons of lists posted before the filter existed: the unfiltered page. */
export const battlePage = defineComponent({
  id: 'battle:page',
  module: 'battles',
  kind: 'button',
  params: { page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { page }) => listPage(ctx, page, 'all'),
});

/** The list's outcome filter: page 1 of the filtered list, in place. */
export const battleFilter = defineComponent({
  id: 'battle:filter',
  module: 'battles',
  kind: 'select',
  params: {},
  access: VIEW,
  ackMode: 'update',
  run: async (ctx) => {
    const picked = ctx.values[0] as ListFilter;
    return listPage(ctx, 1, LIST_FILTERS.includes(picked) ? picked : 'all');
  },
});

/** "Open" beside a battle of the list: its report, privately. */
export const battleOpen = defineComponent({
  id: 'battle:open',
  module: 'battles',
  kind: 'button',
  params: { battle: int() },
  access: VIEW,
  ackMode: 'reply',
  run: async (ctx, { battle }) => report(ctx, battle),
});

/**
 * "Scout" under a report, and "Try again" when the battle was not stored yet. On the public
 * report everyone sees it; the permission is checked against whoever clicks, and the result is
 * private.
 */
export const battleScout = defineComponent({
  id: 'battle:scout',
  module: 'intel',
  kind: 'button',
  params: { battle: int() },
  access: SCOUT,
  ackMode: 'reply',
  run: async (ctx, { battle }) => scout(ctx, battle),
});

// ── Command ─────────────────────────────────────────────────────────────────

/** `/battle [id]`: the list without an id, the report with one (autocomplete offers recent battles). */
export const battleCommand = defineCommand({
  name: 'battle',
  module: 'battles',
  description: 'battles.command.description',
  access: VIEW,
  options: (b) =>
    b.addIntegerOption((o) => describe(o.setName('id').setAutocomplete(true), 'battles.command.options.id')),
  autocomplete: battleChoices,
  run: async (ctx) => {
    const id = ctx.options!.getInteger('id');
    return id !== null && id > 0 ? report(ctx, id) : listPage(ctx, 1, 'all');
  },
});

export const battlesModule = defineModule({
  key: 'battles',
  commands: [battleCommand],
  components: [battleList, battlePage, battleFilter, battleOpen, battleScout],
});

/**
 * The report the poller posts for a new battle, in the server's language (`ui` is built by the
 * caller). "Scout" is always there: whoever clicks is checked then.
 */
export function battleAnnouncement(ui: Kit, battle: ReportBattle): UiMessage {
  return battleReportView(ui, { battle, scoutId: battleScout.encode({ battle: battle.battle_id }) });
}
