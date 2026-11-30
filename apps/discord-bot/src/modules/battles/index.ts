import type { SlashCommandSubcommandBuilder } from 'discord.js';
import type { CopyKey } from '../../copy/index.js';
import {
  ApiError,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  perm,
  type BaseCtx,
} from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { battleDetail, listBattles, scoutBattle } from './api.js';
import {
  battleListView,
  battleReportView,
  scoutMissingView,
  scoutResultView,
  type ReportBattle,
} from './view.js';

/** Who may read battles (`GET api/battles`). */
const VIEW = perm('fights.view');
/**
 * Who may scout a battle into Intel, as the backend catalogue states it. The scout route itself
 * checks `intel.create`; a refusal there still arrives as the denied notice.
 */
const SCOUT = perm('intel.manage');

/** Scouting needs the intel module switched on and visible, plus the permission. */
async function canScout(ctx: BaseCtx): Promise<boolean> {
  const intel = ctx.caps.module('intel');
  if (!intel?.enabled || intel.accessible === false) return false;
  return ctx.can(SCOUT);
}

async function scout(ctx: BaseCtx, battleId: number): Promise<UiMessage> {
  try {
    return scoutResultView(ctx.ui, battleId, await scoutBattle(ctx.api, battleId));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return scoutMissingView(ctx.ui, battleId);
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

async function listPage(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const result = await listBattles(ctx.api, Math.max(1, page));
  return battleListView(ctx.ui, {
    battles: result.items,
    page: result.page,
    pages: result.pages,
    pageId: (p) => battlePage.encode({ page: p }),
    openId: (id) => battleOpen.encode({ battle: id }),
  });
}

// ── Components ──────────────────────────────────────────────────────────────

/** Page buttons of `/battle list`; the list is private, so the page replaces it in place. */
export const battlePage = defineComponent({
  id: 'battle:page',
  module: 'battles',
  kind: 'button',
  params: { page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { page }) => listPage(ctx, page),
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
 * "Scout in Intel" under a report. On the public report everyone sees it; the permission is
 * checked against whoever clicks, and the result is private.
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

// ── Commands ────────────────────────────────────────────────────────────────

/** The required `id:` option of `/battle view` and `/battle scout`. */
const idOption = (key: CopyKey) => (b: SlashCommandSubcommandBuilder) =>
  b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), key));

export const battleCommand = defineCommand({
  name: 'battle',
  module: 'battles',
  description: 'battles.command.description',
  subcommands: {
    list: {
      description: 'battles.list.description',
      access: VIEW,
      options: (b) => b.addIntegerOption((o) => describe(o.setName('page').setMinValue(1), 'battles.list.options.page')),
      run: async (ctx) => listPage(ctx, ctx.options!.getInteger('page') ?? 1),
    },
    view: {
      description: 'battles.view.description',
      access: VIEW,
      options: idOption('battles.view.options.id'),
      run: async (ctx) => report(ctx, ctx.options!.getInteger('id', true)),
    },
    scout: {
      description: 'battles.scout.description',
      access: SCOUT,
      options: idOption('battles.scout.options.id'),
      run: async (ctx) => scout(ctx, ctx.options!.getInteger('id', true)),
    },
  },
});

export const battlesModule = defineModule({
  key: 'battles',
  commands: [battleCommand],
  components: [battlePage, battleOpen, battleScout],
});

/**
 * The report the poller posts for a new battle, in the server's language (`ui` is built by the
 * caller). "Scout in Intel" is always there: whoever clicks is checked then.
 */
export function battleAnnouncement(ui: Kit, battle: ReportBattle): UiMessage {
  return battleReportView(ui, { battle, scoutId: battleScout.encode({ battle: battle.battle_id }) });
}
